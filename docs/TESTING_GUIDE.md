# Testing Guide

This guide covers automated testing (`Jest` + `Supertest`) and end-to-end manual API verification (via Postman or `curl`) on a freshly cloned repository.

---

## 1. Automated Tests (Jest + Supertest)

### How Automated Tests Are Isolated
- **PostgreSQL:** Test suites run against your configured local database (`DB_HOST`, `DB_NAME`, etc. in `.env`) with `NODE_ENV=test`. Each suite creates uniquely prefixed test emails (`@example.com`) and cleans up its own rows in `afterAll` / `beforeEach` hooks without dropping unrelated data.
- **Firestore:** Suites for messages, read receipts, last seen, and edit/delete mock `src/integrations/firestore` / Firestore SDK behavior in memory so **no automated tests write to your real Firebase project**.

### Prerequisites for Running `npm test`
1. Local PostgreSQL is running and accessible using the values in `.env` (`DB_HOST=localhost`).
2. Migrations have been applied to the database:

```bash
npm run db:migrate
```

### Run All Verification Commands

```bash
npm run typecheck
npm run build
npm test
```

Run with coverage metrics:

```bash
npm test -- --coverage
```

### Existing Test Suites (`tests/`)

| File | Coverage Scope |
|---|---|
| [tests/auth.test.ts](tests/auth.test.ts) | Registration validation, bcrypt hashing, duplicate/concurrent email conflicts, login timing/generic errors, HS256 JWT validation, expired/wrong-alg/deleted-user tokens, `/me`, `/health`, `404` |
| [tests/chat.test.ts](tests/chat.test.ts) | Direct chat creation (`201`/`200`), reverse-order & concurrent duplicate safety, transaction rollback, self-chat (`400`), missing recipient (`404`), user chat list & `403` isolation |
| [tests/groupChat.test.ts](tests/groupChat.test.ts) | Group creation (`admin` + `member`), validation (`>= 2` members, no duplicates, no self), missing users (`404`), rollback, admin-only add/remove, direct chat `400`, admin removal protection |
| [tests/message.test.ts](tests/message.test.ts) | Message send, `senderId` anti-spoofing, text validation, membership auth (`403`/`404`), Firestore errors (`500`), cursor pagination, chronological ascending order, timestamp tie-breaking, invalid cursor/limit |
| [tests/readReceiptLastSeen.test.ts](tests/readReceiptLastSeen.test.ts) | Idempotent read receipts (`201` then `200`, `readAt` preservation), monotonic `lastSeen`, backwards movement rejection (`updated: false`), UTF-8 ordinal document ID tie-breaking (uppercase vs lowercase), concurrent `lastSeen` transactions |
| [tests/messageEditDelete.test.ts](tests/messageEditDelete.test.ts) | Sender-only edit (`PATCH`), `updatedAt` change with `senderId`/`createdAt` preserved, `409` on deleted edit, idempotent soft delete (`DELETE`), text masking (`text: null`, `isDeleted: true`) in responses and pagination |
| [tests/middlewareAndSwagger.test.ts](tests/middlewareAndSwagger.test.ts) | Helmet headers, CORS allowlist/403, `INVALID_JSON` (`400`), `PAYLOAD_TOO_LARGE` (`413`), rate limit (`429`), production error sanitization & circular-ref redaction, env validation, lazy Firebase config, `/api-docs.json`, `/api-docs/` |

---

## 2. End-to-End Manual Testing Preparation (Docker or Local)

### Startup (Docker on port `4000`)

1. Copy `.env.example` to `.env`, set a strong 32+ char `JWT_SECRET`, set `CORS_ORIGIN=http://localhost:4000`, and place `firebase-service-account.json` in the project root (see [docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md)).
2. Start services and run migrations:

```bash
docker compose up -d
docker compose exec app npm run db:migrate
```

3. Verify readiness:

```bash
curl -i http://localhost:4000/health
```

### Postman Setup

Import both files from `postman/`:
- [postman/Chat-Backend.postman_collection.json](postman/Chat-Backend.postman_collection.json)
- [postman/Chat-Backend.postman_environment.json](postman/Chat-Backend.postman_environment.json)

Select the **Chat Backend Local** environment (`baseUrl = http://localhost:4000` by default; change to `http://localhost:3000` for non-Docker local runs).

---

## 3. Recommended End-to-End API Testing Order

Follow this sequence so dependent IDs and JWT tokens populate naturally (the Postman collection's test scripts save variables automatically):

### Step 1 — System & Docs
1. `GET /health` -> Expect `200 OK` (`data.status = "ok"`).
2. `GET /api-docs.json` -> Expect `200 OK` OpenAPI JSON.
3. Open `http://localhost:4000/api-docs` in a browser -> Expect Swagger UI.

### Step 2 — Register Three Test Users & Login
Group chats require the creator plus at least **2** other distinct users (3 users total):

1. `POST /api/v1/auth/register` — **Alice** (`alice@example.com`, password `StrongPassword123`) -> Expect `201`. Save `aliceId`.
2. `POST /api/v1/auth/register` — **Bob** (`bob@example.com`, password `StrongPassword123`) -> Expect `201`. Save `bobId`.
3. `POST /api/v1/auth/register` — **Charlie** (`charlie@example.com`, password `StrongPassword123`) -> Expect `201`. Save `charlieId`.
4. `POST /api/v1/auth/login` (Alice) -> Expect `200`, `data.accessToken` saved as `aliceToken`.
5. `POST /api/v1/auth/login` (Bob) -> Expect `200`, `data.accessToken` saved as `bobToken`.
6. `GET /api/v1/auth/me` with `Bearer {{aliceToken}}` -> Expect `200` with Alice's profile (and no `passwordHash`).

### Step 3 — Direct Chat Flow
1. `POST /api/v1/chat/create` as **Alice** with `{ "recipientId": "{{bobId}}" }` -> Expect `201`, `data.created: true`. Save `directChatId`.
2. Repeat `POST /api/v1/chat/create` as **Bob** with `{ "recipientId": "{{aliceId}}" }` -> Expect `200`, `data.created: false`, and the **same** `chat.id`.
3. `GET /api/v1/user/{{aliceId}}/chats` as **Alice** -> Expect `200` with `directChatId` in `data.chats`.

### Step 4 — Message Send, Pagination, Edit & Delete
1. **Send messages:** Call `POST /api/v1/chat/{{directChatId}}/message/send` 3–5 times (alternating Alice and Bob tokens) with `{ "text": "Message 1" }`, etc. Save `messageId1` and `latestMessageId`. Expect `201` each time.
2. **Paginate Page 1:** `GET /api/v1/chat/{{directChatId}}/messages?limit=2` as **Alice** -> Expect `200`, `2` messages in chronological ascending order, `pagination.hasMore: true`, and `pagination.nextCursor` set. Save `nextCursor`.
3. **Paginate Page 2:** `GET /api/v1/chat/{{directChatId}}/messages?limit=2&cursor={{nextCursor}}` -> Expect `200` with the next older page in chronological ascending order.
4. **Edit message:** `PATCH /api/v1/chat/{{directChatId}}/message/{{messageId1}}` using the **sender's** token with `{ "text": "Edited message 1" }` -> Expect `200`, `updatedAt` non-null, `senderId` & `createdAt` unchanged.
5. **Soft-delete message:** `DELETE /api/v1/chat/{{directChatId}}/message/{{messageId1}}` using the **sender's** token -> Expect `200`, `data.deleted: true`, `data.message.text: null`, `data.message.isDeleted: true`, `deletedAt` non-null.
6. **Repeat soft-delete:** Call `DELETE` again -> Expect `200` with the same `deletedAt`.
7. **Verify masked history:** `GET /api/v1/chat/{{directChatId}}/messages?limit=20` -> Confirm the soft-deleted message now shows `text: null` and `isDeleted: true`.

### Step 5 — Read Receipts & Last Seen
1. `POST /api/v1/chat/{{directChatId}}/message/{{latestMessageId}}/read` as **Bob** -> Expect `201`, `data.created: true`, `id: "{{latestMessageId}}_{{bobId}}"`.
2. Repeat the same `POST .../read` request as **Bob** -> Expect `200`, `data.created: false`, and the exact same `readAt` timestamp.
3. `POST /api/v1/chat/{{directChatId}}/lastseen` as **Bob** with `{ "lastSeenMessageId": "{{latestMessageId}}" }` -> Expect `200`, `data.updated: true`.
4. Attempt moving backwards: `POST /api/v1/chat/{{directChatId}}/lastseen` as **Bob** with `{ "lastSeenMessageId": "{{messageId1}}" }` -> Expect `200`, `data.updated: false`, and `lastSeenMessageId` remains `{{latestMessageId}}`.

### Step 6 — Group Chat & Admin Member Management
1. `POST /api/v1/chat/group/create` as **Alice** with `{ "memberIds": ["{{bobId}}", "{{charlieId}}"] }` -> Expect `201`. Alice has `role: "admin"`; Bob and Charlie have `role: "member"`. Save `groupChatId`.
2. Send a message in the group: `POST /api/v1/chat/{{groupChatId}}/message/send` as **Bob** -> Expect `201`.
3. `DELETE /api/v1/chat/{{groupChatId}}/members/{{charlieId}}` as **Alice** (admin) -> Expect `200`, `removedUserId: "{{charlieId}}"`.
4. `POST /api/v1/chat/{{groupChatId}}/members` as **Alice** (admin) with `{ "userId": "{{charlieId}}" }` -> Expect `201`.

---

## 4. Negative & Authorization Test Cases to Verify

| Scenario | Request | Expected Response |
|---|---|---|
| Missing Bearer token | `GET /api/v1/auth/me` (no `Authorization`) | `401 UNAUTHORIZED` |
| Invalid login password | `POST /api/v1/auth/login` with wrong password | `401 UNAUTHORIZED` (`"Invalid email or password"`) |
| Self direct chat | `POST /api/v1/chat/create` with `{ "recipientId": "{{aliceId}}" }` | `400 BAD_REQUEST` |
| View another user's chats | `GET /api/v1/user/{{bobId}}/chats` using `aliceToken` | `403 FORBIDDEN` |
| Non-member message access | `GET /api/v1/chat/{{directChatId}}/messages` using `charlieToken` | `403 FORBIDDEN` |
| Sender spoofing ignored | `POST .../message/send` with `{ "text": "hi", "senderId": "{{bobId}}" }` as Alice | `201` with `senderId === aliceId` |
| Non-sender edits/deletes message | `PATCH` / `DELETE` Alice's message using `bobToken` | `403 FORBIDDEN` |
| Edit soft-deleted message | `PATCH` on a soft-deleted `messageId` by sender | `409 CONFLICT` |
| Non-admin adds/removes group member | `POST /api/v1/chat/{{groupChatId}}/members` using `bobToken` | `403 FORBIDDEN` |
| Group ops on a direct chat | `POST /api/v1/chat/{{directChatId}}/members` | `400 BAD_REQUEST` |
| Remove group admin | `DELETE /api/v1/chat/{{groupChatId}}/members/{{aliceId}}` as Alice | `400 BAD_REQUEST` |
| Invalid pagination cursor | `GET .../messages?cursor=nonexistent_doc_id` | `400 BAD_REQUEST` |
| Unknown route | `GET /api/v1/nonexistent` | `404 NOT_FOUND` |
| Malformed JSON body | `POST /api/v1/auth/login` with `{bad json` (`Content-Type: application/json`) | `400 INVALID_JSON` |

