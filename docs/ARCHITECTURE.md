# System Architecture

This document describes the runtime architecture, request lifecycle, dual-datastore design, authentication/authorization model, and failure-handling behavior based on the actual codebase in `src/`.

---

## 1. Architectural Style

The application is a **feature-based modular monolith** with three domain modules (`auth`, `chat`, `message`), a PostgreSQL persistence layer (`src/database/`), and a Firebase Firestore integration layer (`src/integrations/firestore/`).

### Layer Responsibilities

1. **Application Entry (`src/app.ts`, `src/server.ts`):**
   - `src/app.ts` configures global middleware order, `/health`, `/api-docs` + `/api-docs.json`, module routers, `notFoundHandler`, and `errorHandler`.
   - `src/server.ts` validates environment config (on import of `env`), tests PostgreSQL connectivity via `sequelize.authenticate()`, initializes Sequelize associations once via `initDatabase()`, binds the HTTP listener, and handles `SIGINT`/`SIGTERM` graceful shutdown with a 10-second (`10_000ms`) forced timeout.
2. **Routes (`src/modules/*/*.routes.ts`):** Define HTTP paths, route-level rate limiters (on auth routes), `authenticate` middleware, and controller bindings.
3. **Validation (`src/modules/*/*.validation.ts`):** Parse `req.params`, `req.query`, and `req.body` using Zod schemas and throw operational `400` `ApiError.badRequest('Validation failed', { errors })` on failure.
4. **Controllers (`src/modules/*/*.controller.ts`):** Verify `req.user`, invoke validation helpers, call a single service function, format JSON envelopes (`{ success: true, data: ... }`), and forward errors via `next(error)`.
5. **Services (`src/modules/*/*.service.ts`):** Enforce business rules, PostgreSQL transactions, chat membership/admin checks, and Firestore calls. Services never access Express `req`/`res` objects.
6. **Data & Integration Layers:**
   - `src/database/`: Sequelize v6 models (`User`, `Chat`, `ChatMember`), `associations.ts`, and `sequelize` connection pool (`max: 10, min: 0, acquire: 30000, idle: 10000`).
   - `src/integrations/firestore/`: Collection/document path builders, typed Firestore document interfaces, and collection/doc accessors backed by lazy singleton `getFirestoreClient()` in `src/config/firebase.ts`.

---

## 2. Why PostgreSQL and Why Firestore?

| Concern | PostgreSQL (Sequelize) | Firebase Firestore |
|---|---|---|
| **Stored Entities** | `users`, `chats`, `chat_members` | `chats/{chatId}/messages`, `readReceipts`, `lastSeen` |
| **Primary Strengths Used** | ACID transactions (`createOrGetDirectChat`, `createGroupChat`, `removeGroupMember`), row locks (`SELECT ... FOR UPDATE`), foreign-key `CASCADE`, unique constraints (`users_email_unique`, `chats_direct_key_unique`, `chat_members_chat_id_user_id_unique`) | Server-generated document IDs & server timestamps (`FieldValue.serverTimestamp()`), ordered subcollection timelines, `startAfter` cursor pagination, atomic read/write transactions for read receipts and monotonic `lastSeen` |
| **Role in Security** | Authoritative source for user existence, chat existence, chat membership, and group `admin` role | Never queried directly by clients; backend enforces PostgreSQL membership before any Firestore access |

---

## 3. Component & Datastore Diagram

```mermaid
flowchart LR
    Client["Client (Postman / Swagger UI / API Consumer)"]

    subgraph ExpressApp["Express 5 Application (src/app.ts)"]
        direction TB
        MW["Middleware Pipeline\nhelmet -> morgan -> cors -> apiRateLimiter -> express.json"]
        AuthM["authenticate Middleware\nHS256 JWT + User.findByPk"]
        Routes["Feature Routers\n/api/v1/auth | /api/v1 | /api/v1/chat"]
        Err["notFoundHandler -> errorHandler"]
    end

    subgraph Modules["Modular Monolith Services"]
        AuthSvc["auth.service.ts"]
        ChatSvc["chat.service.ts"]
        MsgSvc["message.service.ts"]
    end

    subgraph DataLayer["Dual-Datastore Layer"]
        PG[("PostgreSQL (Sequelize v6)\nusers, chats, chat_members")]
        FS[("Cloud Firestore (firebase-admin)\nchats/{chatId}/messages\nchats/{chatId}/readReceipts\nchats/{chatId}/lastSeen")]
    end

    Client --> MW
    MW --> Routes
    Routes --> AuthM
    AuthM --> AuthSvc
    AuthM --> ChatSvc
    AuthM --> MsgSvc
    Routes --> AuthSvc
    AuthSvc --> PG
    ChatSvc --> PG
    MsgSvc --> PG
    MsgSvc --> FS
    Routes -.-> Err
    AuthM -.-> Err
```

---

## 4. Complete Request Lifecycle

`Client` -> `Middleware` -> `Route` -> `authenticate` -> `Controller` -> `Zod Validation` -> `Service` -> `PostgreSQL / Firestore` -> `JSON Response (or errorHandler)`

### Middleware Execution Order (`src/app.ts`)

1. `app.disable('x-powered-by')`
2. `helmet()` — sets security HTTP headers.
3. `requestLogger` (`morgan`) — logs request metadata (`dev` / `combined`, disabled when `NODE_ENV=test`); never logs bodies or `Authorization` headers.
4. `cors(corsOptions)` — enforces allowlist from `CORS_ORIGIN` (`credentials: true`, wildcard `*` rejected at boot). Requests without an `Origin` header (such as curl/Postman/server-to-server) are permitted. Disallowed browser origins receive `403 CORS_FORBIDDEN`.
5. `apiRateLimiter` — global limiter (`RATE_LIMIT_MAX` per `RATE_LIMIT_WINDOW_MS`, default `100` per 15 min) before body parsing.
6. `express.json({ limit: env.jsonBodyLimit })` & `express.urlencoded({ extended: true, limit: env.jsonBodyLimit })` — bounded body parsing (default `100kb`).
7. `/health`, `/api-docs.json`, `/api-docs` routes.
8. Feature routers:
   - `/api/v1/auth` (register & login additionally attach `authRateLimiter`: `20` req/window outside `test` env).
   - `/api/v1` (`chatRouter`).
   - `/api/v1/chat` (`messageRouter`).
9. `notFoundHandler` (`404 NOT_FOUND`) and `errorHandler` (last).

---

## 5. Authentication & Authorization Flow

### JWT Authentication (`src/utils/jwt.ts`, `src/middlewares/authenticate.ts`)

1. On `POST /api/v1/auth/login`, `auth.service.ts` looks up the user by lowercased email and verifies the password via `bcrypt.compare`. When the email does not exist, it runs `bcrypt.compare` against a cached dummy hash to prevent timing-based user enumeration.
2. `signAccessToken(user.id)` signs a token with `HS256`, empty payload `{}`, `subject: user.id`, and `expiresIn: env.jwt.expiresIn`.
3. On protected routes, `authenticate` extracts the `Bearer <token>` header, verifies signature + expiration with `algorithms: ['HS256']`, validates `decoded.sub` is a UUID, and queries PostgreSQL (`User.findByPk(sub)`) so deleted users cannot continue using old tokens.
4. The authenticated profile is attached to `req.user`. Controllers and services always use `req.user.id` and never trust `userId` or `senderId` from request bodies.

### Chat Membership & Role Authorization

- **User Chat Listing (`GET /api/v1/user/:userId/chats`):** Controller verifies `params.userId` matches `req.user.id` (case-insensitive UUID match), returning `403` otherwise.
- **Group Admin Operations (`POST .../members`, `DELETE .../members/:userId`):** Service checks in PostgreSQL that the chat exists (`404`), `chat.type === 'group'` (`400`), the caller is a member (`403`), and `requesterMembership.role === 'admin'` (`403`). Removing admins is blocked (`400`, with a `FOR UPDATE` row lock checking admin count).
- **Message / Read Receipt / Last Seen Operations:** `assertChatMember(chatId, authenticatedUserId)` queries PostgreSQL (`Chat` + `chatMembers` filtered by `userId`). It throws `404` if the chat does not exist and `403` if the caller is not a member — **before** initializing or querying Firestore.

---

## 6. Sequence Diagram: Send Message (`POST /api/v1/chat/:chatId/message/send`)

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant Auth as authenticate Middleware
    participant Ctrl as message.controller.ts
    participant Svc as message.service.ts
    participant PG as PostgreSQL (Sequelize)
    participant FS as Cloud Firestore

    C->>Auth: POST /api/v1/chat/:chatId/message/send (Bearer JWT, { text })
    Auth->>Auth: verifyAccessToken() (HS256, UUID sub)
    Auth->>PG: User.findByPk(sub)
    PG-->>Auth: SafeUser
    Auth->>Ctrl: req.user set -> sendMessage()
    Ctrl->>Ctrl: validateChatIdParam(params) & validateSendMessageInput(body)
    Ctrl->>Svc: sendMessage(req.user.id, chatId, text)
    Svc->>PG: Chat.findByPk(chatId) include chatMembers(userId = req.user.id)
    alt Chat missing
        PG-->>Svc: null
        Svc-->>C: 404 NOT_FOUND ("Chat not found")
    else User not a member
        PG-->>Svc: chat with empty chatMembers
        Svc-->>C: 403 FORBIDDEN ("You are not a member of this chat")
    else Valid member
        PG-->>Svc: chat + membership
        Svc->>FS: messagesCollection.doc().set({ senderId: req.user.id, text, createdAt: serverTimestamp, updatedAt: null, deletedAt: null })
        FS-->>Svc: writeResult
        Svc->>FS: docRef.get() (read stored server timestamp)
        FS-->>Svc: DocumentSnapshot
        Svc-->>Ctrl: SafeMessage
        Ctrl-->>C: 201 Created { success: true, data: { message } }
    end
```

---

## 7. Data Consistency & Failure Handling

- **PostgreSQL-First Transactions:**
  - Direct chat creation runs `Chat.create` + `ChatMember.bulkCreate` inside `sequelize.transaction()`. Concurrent requests hitting `chats_direct_key_unique` catch `UniqueConstraintError`, let the failed transaction roll back, and query `findDirectChatByKey(directKey)` outside the failed transaction to return `{ chat, created: false }` with HTTP `200`.
  - Group chat creation inserts the `Chat` and all `ChatMember` rows atomically in one transaction.
  - Group member addition handles `chat_members_chat_id_user_id_unique` races cleanly by returning `409 CONFLICT`.
- **No Cross-DB Distributed Transactions:** PostgreSQL (`chats`) and Firestore (`chats/{chatId}/messages`) do not share a 2PC transaction. PostgreSQL is always written and checked first; Firestore subcollections under `chats/{chatId}/...` are only written after PostgreSQL confirms the chat and membership exist.
- **Lazy Firebase Initialization:** Startup (`src/server.ts`) only authenticates PostgreSQL. If Firebase credentials are missing or invalid, `getFirestoreClient()` throws `FirebaseConfigurationError` when a message/receipt/last-seen route is invoked, leaving no partially initialized Firebase app (`deleteApp` cleanup) and returning a safe `500` in production.
- **Production Error Sanitization (`src/middlewares/errorHandler.ts`):**
  - Non-operational errors (`isOperational: false`) and `5xx` errors mask `message`, `details`, and stack traces in production (`{ code: 'INTERNAL_SERVER_ERROR', message: 'Internal server error' }`).
  - Logs in `production` emit only `{ code, errorName, isOperational }` without stack traces or raw SQL/SDK error messages.
  - Operational `4xx` details recursively redact sensitive keys (`password`, `password_hash`, `token`, `access_token`, `refresh_token`, `api-key`, `private_key`, etc.) into null-prototype objects (`Object.create(null)`), safely handling circular references.

