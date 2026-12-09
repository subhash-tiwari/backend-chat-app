# Chat Backend with PostgreSQL and Firebase

A production-oriented modular monolith backend service for 1-to-1 and group chat, built with Node.js, TypeScript (strict mode), Express 5, PostgreSQL (Sequelize ORM), and Firebase Cloud Firestore (`firebase-admin`).

---

## Project Overview

This service separates relational identity/authorization data from high-volume messaging timelines using a dual-datastore architecture:

- **PostgreSQL** stores users, chats (`direct` and `group`), and chat memberships (`chat_members` including `admin`/`member` roles). Every protected operation authenticates the user and verifies PostgreSQL membership/permissions before accessing Firestore.
- **Firebase Cloud Firestore** stores messages, per-message read receipts, and per-user monotonic last-seen cursors under `chats/{chatId}/...`.

---

## Main Features

- **Authentication & Profile (`src/modules/auth/`):**
  - User registration with `bcrypt` hashing (cost `12`), trimmed names, lowercase email normalization, and PostgreSQL unique-constraint race handling.
  - Login with timing-safe dummy hash comparison on unknown emails and `HS256` JWT issuance (`sub` = user UUID).
  - Current user profile (`GET /api/v1/auth/me`) backed by a fresh PostgreSQL lookup on every request.
- **Direct & Group Chats (`src/modules/chat/`):**
  - Idempotent 1-to-1 chat creation using deterministic sorted `direct_key` (`uuidA_uuidB`) with transaction rollback and concurrent `UniqueConstraintError` recovery (`201` created vs `200` existing).
  - User chat listing (`GET /api/v1/user/:userId/chats`) ordered by latest chat/membership activity without N+1 queries.
  - Transactional group chat creation (`POST /api/v1/chat/group/create`) requiring at least 2 distinct other users, assigning `admin` to the creator and `member` to others.
  - Group admin member management (`POST /api/v1/chat/:chatId/members`, `DELETE /api/v1/chat/:chatId/members/:userId`) with direct-chat rejection and last-admin/admin removal protection.
- **Firestore Messaging (`src/modules/message/`):**
  - Sending messages (`POST /api/v1/chat/:chatId/message/send`) with server timestamps and JWT-derived `senderId`.
  - Cursor-paginated message history (`GET /api/v1/chat/:chatId/messages`) querying `createdAt DESC, __name__ DESC` with `limit + 1` lookahead and returning each page in chronological ascending order.
  - Sender-only message editing (`PATCH`) and idempotent soft deletion (`DELETE`, masking `text` as `null` and setting `isDeleted: true` while preserving the Firestore document).
  - Idempotent read receipts (`POST .../read` at `readReceipts/{messageId}_{userId}`) and transactional monotonic last-seen tracking (`POST .../lastseen` at `lastSeen/{userId}`).
- **Security, Docs & Operations:**
  - `helmet`, origin-allowlist `cors` (`credentials: true`, wildcard `*` rejected), `morgan` metadata-only logging, `express-rate-limit` (global + stricter auth limit), Zod env/request validation, and sanitized production error responses.
  - Interactive Swagger UI at `/api-docs` and OpenAPI 3.0.3 spec at `/api-docs.json`.
  - Multi-stage Docker build (`docker/Dockerfile`) + `docker-compose.yml` with `SIGINT`/`SIGTERM` graceful shutdown.

---

## Technology Stack

| Layer | Technology |
|---|---|
| Runtime & Language | Node.js (v20+ / tested on v24), TypeScript `5.9.x` (`strict: true`) |
| Web Framework | Express.js v5 (`express ^5.3.0`) |
| Relational Database | PostgreSQL (Docker: `postgres:16-alpine`), Sequelize v6 (`pg`, `pg-hstore`, `sequelize-cli`) |
| Document Store | Google Cloud Firestore via `firebase-admin ^14.6.0` |
| Auth & Security | `jsonwebtoken` (`HS256`), `bcrypt`, `helmet`, `cors`, `express-rate-limit` |
| Validation & Config | `zod ^4.6.7`, `dotenv` |
| Logging | `morgan` (`dev` in dev, `combined` in production, skipped in tests) |
| API Docs | `swagger-jsdoc`, `swagger-ui-express` (OpenAPI 3.0.3) |
| Testing | Jest v30, `ts-jest`, Supertest v7 |

---

## Architecture Overview

Every HTTP request passes through global security, logging, rate-limiting, and body-parsing middleware before reaching feature routes (`auth`, `chat`, `message`), centralized 404 handling, and `errorHandler`.

- **PostgreSQL** (`src/database/`): Authoritative store for `users`, `chats`, and `chat_members`.
- **Firestore** (`src/integrations/firestore/`): Message timelines, read receipts, and last-seen state under `chats/{chatId}/...`.
- **Lazy Firebase Initialization** (`src/config/firebase.ts`): Express and PostgreSQL can boot without Firebase credentials; Firebase initializes once on first Firestore access.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full lifecycle, diagrams, and consistency model.

---

## Folder Structure

```text
backend-chat-app/
├── docker/
│   └── Dockerfile                         # Multi-stage non-root production Node.js image
├── docs/
│   ├── API_DOCUMENTATION.md               # Complete REST API reference & examples
│   ├── ARCHITECTURE.md                    # System architecture, request lifecycle & diagrams
│   ├── DATABASE_SCHEMA.md                 # PostgreSQL schema, constraints, indexes & ER diagram
│   ├── FIREBASE_SETUP.md                  # Step-by-step Firebase/Firestore reviewer guide
│   ├── FIRESTORE_SCHEMA.md                # Firestore paths, document shapes, pagination & indexes
│   └── TESTING_GUIDE.md                   # Manual Postman/cURL sequence & automated test guide
├── postman/
│   ├── Chat-Backend.postman_collection.json
│   └── Chat-Backend.postman_environment.json
├── src/
│   ├── app.ts                             # Express app, security middleware, health, Swagger, routes
│   ├── server.ts                          # PostgreSQL auth, association init, HTTP listener, graceful shutdown
│   ├── config/
│   │   ├── database.ts                    # Sequelize PostgreSQL connection pool
│   │   ├── env.ts                         # Zod-validated immutable environment configuration
│   │   ├── firebase.ts                    # Lazy singleton Firebase Admin SDK & Firestore client
│   │   └── swagger.ts                     # OpenAPI 3.0.3 specification & reusable schemas
│   ├── database/
│   │   ├── associations.ts                # User <-> ChatMember <-> Chat associations
│   │   ├── config.js                      # Sequelize CLI configuration
│   │   ├── index.ts                       # initDatabase() and model exports
│   │   ├── migrations/                    # 4 numbered reversible migrations
│   │   ├── models/                        # User, Chat, and ChatMember Sequelize models
│   │   └── seeders/                       # Sequelize CLI seeders directory (currently empty)
│   ├── integrations/
│   │   └── firestore/                     # Path builders, collection/doc helpers, document types
│   ├── middlewares/                       # authenticate, errorHandler, notFoundHandler, rateLimiter, requestLogger
│   ├── modules/
│   │   ├── auth/                          # Register, login, /me
│   │   ├── chat/                          # Direct chat, group chat, member add/remove, chat list
│   │   └── message/                       # Send, paginate, edit, soft delete, read receipts, last seen
│   ├── types/
│   │   └── express.d.ts                   # Express Request.user augmentation
│   └── utils/
│       ├── ApiError.ts                    # Operational & internal error class
│       └── jwt.ts                         # HS256 JWT sign & verify helpers
├── tests/                                 # 7 Jest + Supertest test suites (76 tests)
├── .dockerignore
├── .env.example                           # Safe placeholder environment variables
├── .gitignore                             # Excludes .env, Firebase JSON keys, node_modules, dist, coverage
├── .sequelizerc                           # Sequelize CLI path config
├── docker-compose.yml                     # postgres:16-alpine + app services
├── jest.config.js
├── package.json
└── tsconfig.json                          # Strict TypeScript compiler config
```

---

## PostgreSQL & Firestore Responsibilities

| Datastore | Data Owned | Why |
|---|---|---|
| **PostgreSQL** (`users`, `chats`, `chat_members`) | User identities & password hashes, direct/group chat records, `direct_key` uniqueness, membership & admin roles | ACID transactions, foreign-key integrity, unique constraints against concurrent direct-chat/membership races, fast relational authorization checks |
| **Firebase Firestore** (`chats/{chatId}/messages`, `readReceipts`, `lastSeen`) | Message bodies & server timestamps, soft-delete markers, per-user read receipts, monotonic last-seen cursors | Scalable subcollection timelines per chat, cursor pagination (`startAfter`), deterministic document IDs, atomic Firestore transactions |

---

## Prerequisites

### Local Development (Without Docker)
- **Node.js** v20+ (built/tested with Node.js v24) and **npm**
- **PostgreSQL** 14+ running locally with a database (e.g. `chat_app_db`) and user (e.g. `chat_app_user`)
- **Firebase Project** with Cloud Firestore enabled and a Service Account JSON key (see [docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md))

### Docker Compose
- **Docker Engine** (v24+ recommended) and **Docker Compose** (v2+)

---

## Local Installation & Setup

### 1. Install Dependencies

```bash
npm install
```

### 2. Environment Variable Setup

Copy `.env.example` to `.env` and populate your local values (never commit `.env` or credential files):

```bash
cp .env.example .env
```

Key environment variables validated on startup in [src/config/env.ts](src/config/env.ts):

| Variable | Required | Default / Validation | Notes |
|---|---|---|---|
| `NODE_ENV` | No | `development` | `development \| test \| production` |
| `PORT` | No | `3000` | HTTP port (`1..65535`; Compose uses `4000`) |
| `DB_HOST` | Yes | — | `localhost` locally; Compose overrides to `postgres` |
| `DB_PORT` | Yes | — | `5432` (`1..65535`; Compose overrides to `5432`) |
| `DB_NAME` | Yes | — | e.g. `chat_app_db` |
| `DB_USER` | Yes | — | e.g. `chat_app_user` |
| `DB_PASSWORD` | Yes | — | Local database password |
| `JWT_SECRET` | Yes | — | Min 32 non-whitespace chars; placeholder rejected in `production` |
| `JWT_EXPIRES_IN` | No | `1d` | Positive duration (`15m`, `1h`, `1d`, or seconds) |
| `CORS_ORIGIN` | In prod | `http://localhost:3000` | Comma-separated `http(s)` origins; `*` is forbidden |
| `RATE_LIMIT_WINDOW_MS` | No | `900000` | Rate limit window in ms (15 min) |
| `RATE_LIMIT_MAX` | No | `100` | General API requests per window (auth `/register` & `/login` allow `20`) |
| `JSON_BODY_LIMIT` | No | `100kb` | Express JSON/urlencoded body size limit |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | Optional | — | Path to Firebase service-account JSON file |
| `FIREBASE_PROJECT_ID` / `FIREBASE_CLIENT_EMAIL` / `FIREBASE_PRIVATE_KEY` | Optional | — | Alternative to JSON file; all 3 must be set together or all omitted |

### 3. PostgreSQL Database Setup

Create the database and non-superuser role if they do not exist yet:

```sql
CREATE USER chat_app_user WITH PASSWORD 'your_local_password';
CREATE DATABASE chat_app_db OWNER chat_app_user;
```

*(Note: Migrations use `gen_random_uuid()`, which is built into PostgreSQL 13+.)*

### 4. Sequelize Migrations & Seeders

Apply all migrations:

```bash
npm run db:migrate
```

Check migration status:

```bash
npm run db:migrate:status
```

Roll back the most recent migration:

```bash
npm run db:migrate:undo
```

`src/database/seeders/` is configured in `.sequelizerc`; no default seed files are shipped in this repository.

### 5. Firebase Setup

Follow [docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md) to create a Firebase project, enable Firestore, generate a service account JSON (`firebase-service-account.json` in the project root), and configure `.env`.

### 6. Start the Application Locally

Development mode (hot reload with `tsx watch`):

```bash
npm run dev
```

Production build check & run:

```bash
npm run typecheck
npm run build
npm start
```

---

## Docker Setup

`docker-compose.yml` starts two services on an isolated network:
- **`postgres`** (`postgres:16-alpine`): bound to `127.0.0.1:5433:5432` with persistent volume `postgres_data` and `pg_isready` healthcheck.
- **`app`** (`docker/Dockerfile`): multi-stage TypeScript build running as non-root user `node` in `NODE_ENV=production` on port `4000`, with `DB_HOST=postgres` and `DB_PORT=5432`.

> **Important before running `docker compose up -d`:**
> 1. Ensure `JWT_SECRET` in `.env` is **not** the placeholder from `.env.example`.
> 2. Ensure `CORS_ORIGIN` in `.env` includes `http://localhost:4000` if testing Swagger UI interactively against Docker port `4000`.
> 3. `docker-compose.yml` mounts `./firebase-service-account.json:/app/firebase-service-account.json:ro`. Place your `firebase-service-account.json` file in the project root before starting Docker (otherwise Docker will create an empty directory at that path), or comment out `volumes:` and provide `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` in `.env`.

Build and start containers:

```bash
docker compose build
docker compose up -d
docker compose ps
```

Run PostgreSQL migrations inside the Compose network (migrations do **not** run automatically on startup):

```bash
docker compose exec app npm run db:migrate
docker compose exec app npm run db:migrate:status
```

View logs or stop containers (preserving `postgres_data`):

```bash
docker compose logs -f app
docker compose down
```

---

## Swagger / OpenAPI Documentation

Once the server is running:
- **Docker Compose (`PORT=4000`):**
  - Swagger UI: `http://localhost:4000/api-docs`
  - OpenAPI 3.0.3 JSON: `http://localhost:4000/api-docs.json`
- **Local (`PORT=3000`):**
  - Swagger UI: `http://localhost:3000/api-docs`
  - OpenAPI 3.0.3 JSON: `http://localhost:3000/api-docs.json`

---

## Testing Instructions

Ensure local PostgreSQL (`DB_HOST=localhost`) is running and migrated, then run:

```bash
npm run typecheck
npm run build
npm test
```

Run tests with coverage reporting:

```bash
npm test -- --coverage
```

Automated tests isolate PostgreSQL rows by unique test-email prefixes and use in-memory Firestore mocks so production Firestore is never written during tests. See [docs/TESTING_GUIDE.md](docs/TESTING_GUIDE.md) for manual Postman/cURL flows and detailed automated suite notes.

---

## Detailed Documentation

- **API Reference:** [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md)
- **PostgreSQL Schema & ER Diagram:** [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md)
- **Firestore Collections & Pagination:** [docs/FIRESTORE_SCHEMA.md](docs/FIRESTORE_SCHEMA.md)
- **System Architecture & Flows:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- **Firebase & Service Account Setup:** [docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md)
- **Testing & Reviewer Guide:** [docs/TESTING_GUIDE.md](docs/TESTING_GUIDE.md)
- **Postman Collection:** [postman/Chat-Backend.postman_collection.json](postman/Chat-Backend.postman_collection.json)
- **Postman Environment:** [postman/Chat-Backend.postman_environment.json](postman/Chat-Backend.postman_environment.json)
