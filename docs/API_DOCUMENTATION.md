# API Documentation

Complete reference for every endpoint implemented in `src/app.ts`, `src/modules/auth/`, `src/modules/chat/`, and `src/modules/message/`.

- **Base URL (Docker Compose):** `http://localhost:4000`
- **Base URL (Local dev default):** `http://localhost:3000`
- **Interactive Swagger UI:** `/api-docs` (`/api-docs.json` for OpenAPI 3.0.3 JSON)

---

## Endpoint Classification & Inventory

### System & Documentation Endpoints
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/health` | Public | Process liveness check |
| `GET` | `/api-docs` | Public | Interactive Swagger UI |
| `GET` | `/api-docs.json` | Public | OpenAPI 3.0.3 JSON specification |

### Supporting Authentication Endpoints
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/auth/register` | Public (auth rate-limited) | Register user in PostgreSQL |
| `POST` | `/api/v1/auth/login` | Public (auth rate-limited) | Authenticate & issue HS256 JWT |
| `GET` | `/api/v1/auth/me` | Bearer JWT | Return current authenticated user |

### Core Assignment Endpoints (Direct Chat, Messaging, Read Receipts, Last Seen)
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/chat/create` | Bearer JWT | Create (`201`) or get (`200`) 1-to-1 direct chat |
| `GET` | `/api/v1/user/:userId/chats` | Bearer JWT (owner) | List authenticated user's chats |
| `POST` | `/api/v1/chat/:chatId/message/send` | Bearer JWT (member) | Send message to Firestore |
| `GET` | `/api/v1/chat/:chatId/messages` | Bearer JWT (member) | Cursor-paginated messages (chronological page) |
| `POST` | `/api/v1/chat/:chatId/message/:messageId/read` | Bearer JWT (member) | Idempotent read receipt |
| `POST` | `/api/v1/chat/:chatId/lastseen` | Bearer JWT (member) | Monotonic last-seen pointer update |

### Additional / Bonus Endpoints (Group Chats & Message Edit/Soft Delete)
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/chat/group/create` | Bearer JWT | Create group chat (`admin` creator + `member`s) |
| `POST` | `/api/v1/chat/:chatId/members` | Bearer JWT (group admin) | Add member to group chat |
| `DELETE` | `/api/v1/chat/:chatId/members/:userId` | Bearer JWT (group admin) | Remove non-admin member from group chat |
| `PATCH` | `/api/v1/chat/:chatId/message/:messageId` | Bearer JWT (sender) | Edit non-deleted message |
| `DELETE` | `/api/v1/chat/:chatId/message/:messageId` | Bearer JWT (sender) | Idempotent soft delete (`text: null`) |

---

## Global Conventions & Error Format

- **Success Envelope:** `{ "success": true, "data": { ... } }`
- **Error Envelope:** `{ "success": false, "error": { "code": "...", "message": "...", "details": { ... } } }` (`details` included only for sanitized operational `4xx` errors such as Zod `Validation failed`).
- **Production Error Masking:** In `NODE_ENV=production`, all `5xx` and non-operational errors return `500` `{ "success": false, "error": { "code": "INTERNAL_SERVER_ERROR", "message": "Internal server error" } }`.
- **Rate Limiting:**
  - All routes: `RATE_LIMIT_MAX` requests per `RATE_LIMIT_WINDOW_MS` (default `100` / 15 min) -> `429 TOO_MANY_REQUESTS`.
  - `/api/v1/auth/register` & `/api/v1/auth/login`: stricter limit of `20` requests per window (outside `NODE_ENV=test`) -> `429 TOO_MANY_REQUESTS`.
- **JSON Body Limit:** Bounded by `JSON_BODY_LIMIT` (default `100kb`) -> `413 PAYLOAD_TOO_LARGE` if exceeded, `400 INVALID_JSON` on malformed JSON.

---

## 1. System Endpoints

### `GET /health`
- **Purpose:** Verify the Express API process is running (does not query PostgreSQL or Firestore).
- **Authentication:** None.
- **Successful Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "status": "ok",
    "environment": "production",
    "uptime": 42.198,
    "timestamp": "2026-12-09T07:00:00.000Z"
  }
}
```
- **PostgreSQL / Firestore Operations:** None.

---

## 2. Authentication Endpoints

### `POST /api/v1/auth/register` *(Supporting Auth API)*
- **Purpose:** Create a new user account with a `bcrypt`-hashed password.
- **Authentication:** None (auth rate-limited).
- **Required Headers:** `Content-Type: application/json`
- **Request Body:**
```json
{
  "name": "Alice Tester",
  "email": "Alice.Testing@example.com",
  "password": "StrongPassword123"
}
```
- **Validation Rules (`src/modules/auth/auth.validation.ts`):**
  - `name` (required string): trimmed, `2..100` characters.
  - `email` (required string): trimmed, lowercased, valid email format, max `255` characters.
  - `password` (required string): `8..128` characters (not trimmed).
- **Successful Response (`201 Created`):**
```json
{
  "success": true,
  "data": {
    "user": {
      "id": "f3a517d0-eec0-4851-92bf-28e0a715bfde",
      "name": "Alice Tester",
      "email": "alice.testing@example.com",
      "createdAt": "2026-12-08T23:05:37.120Z",
      "updatedAt": "2026-12-08T23:05:37.120Z"
    }
  }
}
```
- **Errors:**
  - `400 BAD_REQUEST`: Zod validation failed.
  - `409 CONFLICT`: `{ "success": false, "error": { "code": "CONFLICT", "message": "Email is already registered" } }`.
  - `429 TOO_MANY_REQUESTS`: Auth rate limit exceeded.
  - `500 INTERNAL_SERVER_ERROR`: Unexpected persistence error.
- **PostgreSQL Operations:** `User.findOne({ where: { email } })`, `User.create({ name, email, passwordHash })` with `UniqueConstraintError` race handling.
- **Firestore Operations:** None.
- **Notes:** `passwordHash` is computed with `bcrypt` cost `12` and is never returned.

---

### `POST /api/v1/auth/login` *(Supporting Auth API)*
- **Purpose:** Verify user credentials and return a signed `HS256` JWT access token.
- **Authentication:** None (auth rate-limited).
- **Required Headers:** `Content-Type: application/json`
- **Request Body:**
```json
{
  "email": "alice.testing@example.com",
  "password": "StrongPassword123"
}
```
- **Validation Rules:**
  - `email` (required string): trimmed, lowercased, valid email, max `255` characters.
  - `password` (required string): `1..128` characters.
- **Successful Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "accessToken": "<jwt-token>",
    "tokenType": "Bearer",
    "expiresIn": "1d",
    "user": {
      "id": "f3a517d0-eec0-4851-92bf-28e0a715bfde",
      "name": "Alice Tester",
      "email": "alice.testing@example.com",
      "createdAt": "2026-12-08T23:05:37.120Z",
      "updatedAt": "2026-12-08T23:05:37.120Z"
    }
  }
}
```
- **Errors:**
  - `400 BAD_REQUEST`: Zod validation failed.
  - `401 UNAUTHORIZED`: Generic `"Invalid email or password"` for both wrong password and unknown email.
  - `429 TOO_MANY_REQUESTS`: Auth rate limit exceeded.
- **PostgreSQL Operations:** `User.findOne({ where: { email } })`.
- **Firestore Operations:** None.
- **Notes:** Performs dummy `bcrypt.compare` on missing emails to reduce timing side-channels. Signs JWT with `sub: user.id`, empty payload `{}`, `algorithm: 'HS256'`.

---

### `GET /api/v1/auth/me` *(Supporting Auth API)*
- **Purpose:** Return the authenticated user's profile.
- **Authentication:** Required (`Authorization: Bearer <accessToken>`).
- **Successful Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "user": {
      "id": "f3a517d0-eec0-4851-92bf-28e0a715bfde",
      "name": "Alice Tester",
      "email": "alice.testing@example.com",
      "createdAt": "2026-12-08T23:05:37.120Z",
      "updatedAt": "2026-12-08T23:05:37.120Z"
    }
  }
}
```
- **Errors:** `401 UNAUTHORIZED` (missing/malformed/expired/wrong-alg token or user deleted from DB).
- **PostgreSQL Operations:** Performed in `authenticate` middleware (`User.findByPk(sub)`).
- **Firestore Operations:** None.

---

## 3. Direct Chat & Chat List Endpoints *(Core Assignment APIs)*

### `POST /api/v1/chat/create` *(Core)*
- **Purpose:** Create a new 1-to-1 direct chat or return the existing direct chat between the caller and `recipientId`.
- **Authentication:** Required (Bearer JWT).
- **Required Headers:** `Authorization: Bearer <token>`, `Content-Type: application/json`
- **Request Body:**
```json
{
  "recipientId": "16c946e9-fdd2-4112-aa7e-6a5082c2a041"
}
```
- **Validation Rules (`src/modules/chat/chat.validation.ts`):**
  - `recipientId` (required string): trimmed valid UUID.
- **Authorization Rules:** Sender ID is strictly `req.user.id`. Self-chat (`recipientId === req.user.id`, case-insensitive) is rejected with `400`.
- **Successful Response (`201 Created` when newly created, `200 OK` when already existing):**
```json
{
  "success": true,
  "data": {
    "chat": {
      "id": "f1423b92-5b5e-42a5-8712-64528c499f2e",
      "type": "direct",
      "createdAt": "2026-12-08T23:10:55.795Z",
      "members": [
        {
          "id": "16c946e9-fdd2-4112-aa7e-6a5082c2a041",
          "name": "Bob Tester",
          "email": "bob.testing@example.com"
        },
        {
          "id": "f3a517d0-eec0-4851-92bf-28e0a715bfde",
          "name": "Alice Tester",
          "email": "alice.testing@example.com"
        }
      ]
    },
    "created": true
  }
}
```
- **Errors:**
  - `400 BAD_REQUEST`: Missing/invalid UUID or `"Cannot create a direct chat with yourself"`.
  - `401 UNAUTHORIZED`: Missing/invalid JWT.
  - `404 NOT_FOUND`: `"Recipient user not found"`.
  - `500 INTERNAL_SERVER_ERROR`: Unexpected DB failure.
- **PostgreSQL Operations:** Verifies recipient exists (`User.findByPk`), computes `direct_key = [userA.toLowerCase(), userB.toLowerCase()].sort().join('_')`, checks `Chat.findOne({ where: { directKey, type: 'direct' } })`, otherwise creates `Chat` + 2 `ChatMember` rows in `sequelize.transaction()`. Handles `chats_direct_key_unique` race by fetching the winning chat (`200`, `created: false`).
- **Firestore Operations:** None.
- **Notes:** `direct_key` and `password_hash` are never returned.

---

### `GET /api/v1/user/:userId/chats` *(Core)*
- **Purpose:** Retrieve all direct and group chats where the authenticated user is a member.
- **Authentication:** Required (Bearer JWT).
- **Path Parameters:**
  - `userId` (required UUID): Must match `req.user.id` (case-insensitive).
- **Authorization Rules:** If `params.userId !== req.user.id`, returns `403 FORBIDDEN`.
- **Successful Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "chats": [
      {
        "id": "f1423b92-5b5e-42a5-8712-64528c499f2e",
        "type": "direct",
        "createdAt": "2026-12-08T23:10:55.795Z",
        "members": [
          {
            "id": "16c946e9-fdd2-4112-aa7e-6a5082c2a041",
            "name": "Bob Tester",
            "email": "bob.testing@example.com"
          },
          {
            "id": "f3a517d0-eec0-4851-92bf-28e0a715bfde",
            "name": "Alice Tester",
            "email": "alice.testing@example.com"
          }
        ]
      }
    ]
  }
}
```
- **Errors:**
  - `400 BAD_REQUEST`: Invalid `userId` UUID.
  - `401 UNAUTHORIZED`: Missing/invalid JWT.
  - `403 FORBIDDEN`: Attempt to view another user's chats.
- **PostgreSQL Operations:** Two-step query (no N+1): (1) `ChatMember.findAll` joined with `chat`, ordered by `chat.updatedAt DESC, joinedAt DESC`; (2) `Chat.findAll({ where: { id: { [Op.in]: orderedChatIds } } })` joined with `members` (`through: { attributes: ['role'] }`).
- **Firestore Operations:** None.
- **Notes:** Group chats include `role` (`admin` or `member`) on each participant; direct chats omit `role`. Returns `{ "chats": [] }` if user has no memberships.

---

## 4. Group Chat & Member Management Endpoints *(Additional / Extension APIs)*

### `POST /api/v1/chat/group/create` *(Extension)*
- **Purpose:** Create a group chat with the authenticated caller as `admin` and at least 2 other distinct existing users as `member`s.
- **Authentication:** Required (Bearer JWT).
- **Required Headers:** `Authorization: Bearer <token>`, `Content-Type: application/json`
- **Request Body:**
```json
{
  "memberIds": [
    "16c946e9-fdd2-4112-aa7e-6a5082c2a041",
    "7c9e6679-7425-40de-944b-e07fc1f90ae7"
  ]
}
```
- **Validation Rules:**
  - `memberIds` (required array of UUIDs): `2..100` items, each trimmed valid UUID, no duplicate IDs (case-insensitive).
- **Authorization Rules:** Caller (`req.user.id`) must **not** appear in `memberIds` (`400 BAD_REQUEST`). Creator is automatically inserted with `role: 'admin'`.
- **Successful Response (`201 Created`):**
```json
{
  "success": true,
  "data": {
    "chat": {
      "id": "a9d0b1c2-3e4f-4567-89ab-0123456789ef",
      "type": "group",
      "createdAt": "2026-12-09T07:30:00.000Z",
      "members": [
        {
          "id": "16c946e9-fdd2-4112-aa7e-6a5082c2a041",
          "name": "Bob Tester",
          "email": "bob.testing@example.com",
          "role": "member"
        },
        {
          "id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
          "name": "Charlie Tester",
          "email": "charlie.testing@example.com",
          "role": "member"
        },
        {
          "id": "f3a517d0-eec0-4851-92bf-28e0a715bfde",
          "name": "Alice Tester",
          "email": "alice.testing@example.com",
          "role": "admin"
        }
      ]
    }
  }
}
```
- **Errors:** `400 BAD_REQUEST` (invalid array, `< 2` IDs, duplicates, creator included), `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"One or more requested users were not found"`), `500 INTERNAL_SERVER_ERROR`.
- **PostgreSQL Operations:** `User.findAll` verifies all requested IDs exist; `sequelize.transaction` executes `Chat.create({ type: 'group', directKey: null })` and `ChatMember.bulkCreate(...)`.
- **Firestore Operations:** None.

---

### `POST /api/v1/chat/:chatId/members` *(Extension)*
- **Purpose:** Allow a group `admin` to add an existing user as a `member` to a group chat.
- **Authentication:** Required (Bearer JWT).
- **Path Parameters:** `chatId` (required UUID).
- **Request Body:**
```json
{
  "userId": "7c9e6679-7425-40de-944b-e07fc1f90ae7"
}
```
- **Validation Rules:** `chatId` and `userId` must be valid trimmed UUIDs.
- **Authorization Rules:** Requester must be a member of `chatId` with `role === 'admin'`; chat must have `type === 'group'`.
- **Successful Response (`201 Created`):**
```json
{
  "success": true,
  "data": {
    "chat": {
      "id": "a9d0b1c2-3e4f-4567-89ab-0123456789ef",
      "type": "group",
      "createdAt": "2026-12-09T07:30:00.000Z",
      "members": [
        {
          "id": "16c946e9-fdd2-4112-aa7e-6a5082c2a041",
          "name": "Bob Tester",
          "email": "bob.testing@example.com",
          "role": "member"
        },
        {
          "id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
          "name": "Charlie Tester",
          "email": "charlie.testing@example.com",
          "role": "member"
        },
        {
          "id": "f3a517d0-eec0-4851-92bf-28e0a715bfde",
          "name": "Alice Tester",
          "email": "alice.testing@example.com",
          "role": "admin"
        }
      ]
    },
    "member": {
      "id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
      "name": "Charlie Tester",
      "email": "charlie.testing@example.com",
      "role": "member"
    }
  }
}
```
- **Errors:**
  - `400 BAD_REQUEST`: Invalid UUIDs or direct chat (`"Member management is only allowed on group chats"`).
  - `401 UNAUTHORIZED`
  - `403 FORBIDDEN`: Non-member or non-admin (`"Only group admins can add members"`).
  - `404 NOT_FOUND`: Chat not found or target user not found.
  - `409 CONFLICT`: `"User is already a member of this group"` (including concurrent unique-constraint catches).
- **PostgreSQL Operations:** `Chat.findByPk`, `ChatMember.findOne` (requester & duplicate checks), `User.findByPk`, `ChatMember.create`, `findChatById`.
- **Firestore Operations:** None.

---

### `DELETE /api/v1/chat/:chatId/members/:userId` *(Extension)*
- **Purpose:** Allow a group `admin` to remove a `member` from a group chat.
- **Authentication:** Required (Bearer JWT).
- **Path Parameters:** `chatId` (required UUID), `userId` (required UUID).
- **Authorization Rules:**
  - Requester must be a member with `role === 'admin'` on a `group` chat.
  - Admins cannot be removed (both last-admin check with `LOCK.UPDATE` and `"Group admin cannot be removed"` enforce this).
- **Successful Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "chatId": "a9d0b1c2-3e4f-4567-89ab-0123456789ef",
    "removedUserId": "7c9e6679-7425-40de-944b-e07fc1f90ae7"
  }
}
```
- **Errors:** `400 BAD_REQUEST` (invalid UUIDs, direct chat, attempt to remove last/any admin), `401 UNAUTHORIZED`, `403 FORBIDDEN` (not a member / not admin), `404 NOT_FOUND` (chat missing or target user not a member).
- **PostgreSQL Operations:** Runs inside `sequelize.transaction`: verifies chat, requester `admin` role, target membership, `FOR UPDATE` admin check if target is `admin`, and `targetMembership.destroy({ transaction })`.
- **Firestore Operations:** None.

---

## 5. Messaging Endpoints

### `POST /api/v1/chat/:chatId/message/send` *(Core)*
- **Purpose:** Send a message to a chat and persist it in Firestore.
- **Authentication:** Required (Bearer JWT).
- **Path Parameters:** `chatId` (required UUID).
- **Request Body:**
```json
{
  "text": "Hello! This is a test message."
}
```
- **Validation Rules (`src/modules/message/message.validation.ts`):**
  - `chatId`: trimmed UUID.
  - `text` (required string): trimmed, `1..5000` characters.
- **Authorization Rules:** `assertChatMember(chatId, req.user.id)` verifies chat exists (`404`) and caller is a member (`403`). `senderId` is always `req.user.id`; any client-supplied `senderId` in `req.body` is ignored.
- **Successful Response (`201 Created`):**
```json
{
  "success": true,
  "data": {
    "message": {
      "id": "tMSjpMotANkzu6SlVxVE",
      "chatId": "f1423b92-5b5e-42a5-8712-64528c499f2e",
      "senderId": "16c946e9-fdd2-4112-aa7e-6a5082c2a041",
      "text": "Hello! This is a test message.",
      "isDeleted": false,
      "createdAt": "2026-12-09T06:53:34.625Z",
      "updatedAt": null,
      "deletedAt": null
    }
  }
}
```
- **Errors:** `400 BAD_REQUEST`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `500 INTERNAL_SERVER_ERROR` (Firestore/Firebase failure, masked in production).
- **PostgreSQL Operations:** `Chat.findByPk(chatId)` joined with `chatMembers` where `userId = req.user.id`.
- **Firestore Operations:** Auto-ID `messagesCollection.doc().set({ senderId, text, createdAt: FieldValue.serverTimestamp(), updatedAt: null, deletedAt: null })`, followed by `docRef.get()` to return the persisted server timestamp.

---

### `GET /api/v1/chat/:chatId/messages` *(Core)*
- **Purpose:** Fetch a cursor-paginated page of messages in chronological ascending order within the page.
- **Authentication:** Required (Bearer JWT).
- **Path Parameters:** `chatId` (required UUID).
- **Query Parameters:**
  - `limit` (optional integer, default `20`, range `1..100`).
  - `cursor` (optional string, trimmed, `1..128` chars, must not contain `/`): Firestore message document ID from previous `pagination.nextCursor`.
- **Authorization Rules:** `assertChatMember(chatId, req.user.id)` (`404` if missing chat, `403` if non-member).
- **Successful Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "messages": [
      {
        "id": "tMSjpMotANkzu6SlVxVE",
        "chatId": "f1423b92-5b5e-42a5-8712-64528c499f2e",
        "senderId": "16c946e9-fdd2-4112-aa7e-6a5082c2a041",
        "text": "Hello! This is a test message.",
        "isDeleted": false,
        "createdAt": "2026-12-09T06:53:34.625Z",
        "updatedAt": null,
        "deletedAt": null
      }
    ],
    "pagination": {
      "limit": 20,
      "nextCursor": null,
      "hasMore": false
    }
  }
}
```
- **Errors:** `400 BAD_REQUEST` (invalid `chatId`, `limit`, or non-existent/invalid `cursor`), `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `500 INTERNAL_SERVER_ERROR`.
- **PostgreSQL Operations:** `assertChatMember`.
- **Firestore Operations:**
  - Optional `getMessageDoc(chatId, cursor).get()` -> throws `400 'Invalid pagination cursor'` if missing or lacking `createdAt`.
  - Queries `chats/{chatId}/messages` ordered by `createdAt DESC`, `FieldPath.documentId() DESC`, optionally `startAfter(cursorSnapshot)`, `.limit(limit + 1)`.
  - Sets `hasMore = docs.length > limit`, slices to `limit`, uses the oldest returned doc's `id` as `nextCursor` when `hasMore` is `true` (else `null`), and reverses the slice to return chronological ascending order (`oldest -> newest` in that page). Soft-deleted messages serialize with `text: null` and `isDeleted: true`.

---

### `PATCH /api/v1/chat/:chatId/message/:messageId` *(Extension)*
- **Purpose:** Allow the original sender to edit a non-deleted message's text.
- **Authentication:** Required (Bearer JWT).
- **Path Parameters:** `chatId` (UUID), `messageId` (`1..128` chars, no `/`).
- **Request Body:**
```json
{
  "text": "Updated message text"
}
```
- **Validation Rules:** `text` trimmed `1..5000` characters.
- **Authorization Rules:** Caller must be a PostgreSQL member of `chatId` (`403`/`404`) AND `data.senderId === req.user.id` (`403 'You can only edit your own messages'`).
- **Successful Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "message": {
      "id": "tMSjpMotANkzu6SlVxVE",
      "chatId": "f1423b92-5b5e-42a5-8712-64528c499f2e",
      "senderId": "16c946e9-fdd2-4112-aa7e-6a5082c2a041",
      "text": "Updated message text",
      "isDeleted": false,
      "createdAt": "2026-12-09T06:53:34.625Z",
      "updatedAt": "2026-12-09T07:10:05.100Z",
      "deletedAt": null
    }
  }
}
```
- **Errors:** `400 BAD_REQUEST`, `401 UNAUTHORIZED`, `403 FORBIDDEN` (not member or not sender), `404 NOT_FOUND` (chat or message missing), `409 CONFLICT` (`"Deleted messages cannot be edited"`), `500 INTERNAL_SERVER_ERROR`.
- **PostgreSQL Operations:** `assertChatMember`.
- **Firestore Operations:** Inside `db.runTransaction()`, reads `chats/{chatId}/messages/{messageId}`, verifies ownership and `deletedAt == null`, updates `{ text, updatedAt: FieldValue.serverTimestamp() }`, then reads back the updated snapshot. `senderId` and `createdAt` remain unchanged.

---

### `DELETE /api/v1/chat/:chatId/message/:messageId` *(Extension)*
- **Purpose:** Allow the original sender to idempotently soft-delete a message.
- **Authentication:** Required (Bearer JWT).
- **Path Parameters:** `chatId` (UUID), `messageId` (`1..128` chars, no `/`).
- **Authorization Rules:** Caller must be a PostgreSQL chat member and `data.senderId === req.user.id` (`403`).
- **Successful Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "message": {
      "id": "tMSjpMotANkzu6SlVxVE",
      "chatId": "f1423b92-5b5e-42a5-8712-64528c499f2e",
      "senderId": "16c946e9-fdd2-4112-aa7e-6a5082c2a041",
      "text": null,
      "isDeleted": true,
      "createdAt": "2026-12-09T06:53:34.625Z",
      "updatedAt": "2026-12-09T07:10:05.100Z",
      "deletedAt": "2026-12-09T07:12:00.250Z"
    },
    "deleted": true
  }
}
```
- **Errors:** `400 BAD_REQUEST`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `500 INTERNAL_SERVER_ERROR`.
- **PostgreSQL Operations:** `assertChatMember`.
- **Firestore Operations:** Inside `db.runTransaction()`, reads `chats/{chatId}/messages/{messageId}`; if `deletedAt` is already set, returns without overwriting so original `deletedAt` is preserved; otherwise runs `tx.update(messageRef, { deletedAt: FieldValue.serverTimestamp() })`. Document stays in Firestore; response masks `text` as `null`.

---

## 6. Read Receipts & Last Seen Endpoints *(Core Assignment APIs)*

### `POST /api/v1/chat/:chatId/message/:messageId/read` *(Core)*
- **Purpose:** Record an idempotent read receipt for the authenticated user on a message in the chat.
- **Authentication:** Required (Bearer JWT).
- **Path Parameters:** `chatId` (UUID), `messageId` (`1..128` chars, no `/`).
- **Request Body:** None required.
- **Authorization Rules:** `assertChatMember` verifies membership (`403`/`404`). Receipt `userId` is always `req.user.id`.
- **Successful Response (`201 Created` first time, `200 OK` on repeated calls):**
```json
{
  "success": true,
  "data": {
    "readReceipt": {
      "id": "tMSjpMotANkzu6SlVxVE_f3a517d0-eec0-4851-92bf-28e0a715bfde",
      "chatId": "f1423b92-5b5e-42a5-8712-64528c499f2e",
      "messageId": "tMSjpMotANkzu6SlVxVE",
      "userId": "f3a517d0-eec0-4851-92bf-28e0a715bfde",
      "readAt": "2026-12-09T07:14:05.412Z"
    },
    "created": true
  }
}
```
- **Errors:** `400 BAD_REQUEST`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND` (chat or message missing in `chats/{chatId}/messages`), `500 INTERNAL_SERVER_ERROR`.
- **PostgreSQL Operations:** `assertChatMember`.
- **Firestore Operations:** Inside `db.runTransaction()`, reads `chats/{chatId}/messages/{messageId}` (`404` if missing) and `chats/{chatId}/readReceipts/{messageId}_{userId}`. If receipt already exists, returns `created: false` without modifying `readAt`; otherwise `tx.create(...)` with `readAt: FieldValue.serverTimestamp()`.

---

### `POST /api/v1/chat/:chatId/lastseen` *(Core)*
- **Purpose:** Update the authenticated user's last-seen pointer in a chat without allowing it to move backwards to an older message.
- **Authentication:** Required (Bearer JWT).
- **Path Parameters:** `chatId` (required UUID).
- **Request Body:**
```json
{
  "lastSeenMessageId": "tMSjpMotANkzu6SlVxVE"
}
```
- **Validation Rules:** `lastSeenMessageId` (required string): trimmed, `1..128` characters, no `/`.
- **Authorization Rules:** `assertChatMember` verifies membership; document ID is strictly `req.user.id`.
- **Successful Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "lastSeen": {
      "chatId": "f1423b92-5b5e-42a5-8712-64528c499f2e",
      "userId": "f3a517d0-eec0-4851-92bf-28e0a715bfde",
      "lastSeenMessageId": "tMSjpMotANkzu6SlVxVE",
      "updatedAt": "2026-12-09T07:18:10.120Z"
    },
    "updated": true
  }
}
```
*(When the requested message is older than the currently stored `lastSeenMessageId`, returns `200 OK` with `"updated": false` and the preserved `lastSeen` state.)*
- **Errors:** `400 BAD_REQUEST` (invalid `chatId` or `lastSeenMessageId`), `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND` (chat or target message missing), `500 INTERNAL_SERVER_ERROR`.
- **PostgreSQL Operations:** `assertChatMember`.
- **Firestore Operations:** Inside `db.runTransaction()`, verifies `chats/{chatId}/messages/{lastSeenMessageId}` exists with `createdAt`, reads `chats/{chatId}/lastSeen/{userId}`, compares target vs current message using `(createdAt.seconds, createdAt.nanoseconds, Buffer.compare UTF-8 documentId)` if a different current message exists, and only writes `{ lastSeenMessageId, updatedAt: FieldValue.serverTimestamp() }` when not older.

