# PostgreSQL Database Schema

PostgreSQL is the relational source of truth for users, chats, and chat memberships. Schema changes are managed exclusively through numbered Sequelize CLI migrations in `src/database/migrations/` (`sequelize.sync()` is never used).

---

## 1. Entity Relationship Diagram

```mermaid
erDiagram
    users ||--o{ chat_members : "has memberships"
    chats ||--o{ chat_members : "has participants"

    users {
        uuid id PK "default gen_random_uuid()"
        varchar name "NOT NULL"
        varchar email UK "NOT NULL, users_email_unique"
        varchar password_hash "NOT NULL"
        timestamptz created_at "NOT NULL, CURRENT_TIMESTAMP"
        timestamptz updated_at "NOT NULL, CURRENT_TIMESTAMP"
    }

    chats {
        uuid id PK "default gen_random_uuid()"
        enum_chats_type type "NOT NULL ('direct' | 'group')"
        varchar direct_key UK "NULLABLE, chats_direct_key_unique"
        timestamptz created_at "NOT NULL, CURRENT_TIMESTAMP"
        timestamptz updated_at "NOT NULL, CURRENT_TIMESTAMP"
    }

    chat_members {
        uuid id PK "default gen_random_uuid()"
        uuid chat_id FK "NOT NULL -> chats.id CASCADE"
        uuid user_id FK "NOT NULL -> users.id CASCADE"
        enum_chat_members_role role "NOT NULL ('admin' | 'member'), default 'member'"
        timestamptz joined_at "NOT NULL, CURRENT_TIMESTAMP"
    }
```

---

## 2. Table Definitions

### A. `users`
Source: [src/database/models/user.model.ts](src/database/models/user.model.ts), [20261209000100-create-users.js](src/database/migrations/20261209000100-create-users.js)

| Column | PostgreSQL / Sequelize Type | Nullable | Default | Constraints / Notes |
|---|---|---|---|---|
| `id` | `UUID` | `NO` | `gen_random_uuid()` (DB) / `UUIDV4` (Model) | Primary key |
| `name` | `VARCHAR` (`STRING`) | `NO` | — | Trimmed in Zod (`2..100` chars) |
| `email` | `VARCHAR` (`STRING`) | `NO` | — | Unique constraint `users_email_unique`; lowercased in Zod |
| `password_hash` | `VARCHAR` (`STRING`) | `NO` | — | `bcrypt` hash (12 rounds); never returned in responses |
| `created_at` | `TIMESTAMPTZ` (`DATE`) | `NO` | `CURRENT_TIMESTAMP` | Sequelize `createdAt` |
| `updated_at` | `TIMESTAMPTZ` (`DATE`) | `NO` | `CURRENT_TIMESTAMP` | Sequelize `updatedAt` |

**Constraints & Indexes:**
- `PRIMARY KEY (id)`
- `UNIQUE (email)` — constraint `users_email_unique`

---

### B. `chats`
Source: [src/database/models/chat.model.ts](src/database/models/chat.model.ts), [20261209000200-create-chats.js](src/database/migrations/20261209000200-create-chats.js)

| Column | PostgreSQL / Sequelize Type | Nullable | Default | Constraints / Notes |
|---|---|---|---|---|
| `id` | `UUID` | `NO` | `gen_random_uuid()` (DB) / `UUIDV4` (Model) | Primary key |
| `type` | `enum_chats_type` (`ENUM('direct', 'group')`) | `NO` | — | Distinguishes 1-to-1 vs group chats |
| `direct_key` | `VARCHAR` (`STRING`) | `YES` | `NULL` | Deterministic `<lowUuid>_<highUuid>` for `direct` chats; `NULL` for `group` chats |
| `created_at` | `TIMESTAMPTZ` (`DATE`) | `NO` | `CURRENT_TIMESTAMP` | Sequelize `createdAt` |
| `updated_at` | `TIMESTAMPTZ` (`DATE`) | `NO` | `CURRENT_TIMESTAMP` | Sequelize `updatedAt` |

**Constraints & Indexes:**
- `PRIMARY KEY (id)`
- `UNIQUE (direct_key)` — constraint `chats_direct_key_unique` (PostgreSQL treats `NULL` values as distinct, allowing unlimited `group` chats with `direct_key = NULL` while enforcing strict uniqueness on 1-to-1 pairs).

---

### C. `chat_members`
Source: [src/database/models/chatMember.model.ts](src/database/models/chatMember.model.ts), [20261209000300-create-chat-members.js](src/database/migrations/20261209000300-create-chat-members.js), [20261209000400-add-role-to-chat-members.js](src/database/migrations/20261209000400-add-role-to-chat-members.js)

| Column | PostgreSQL / Sequelize Type | Nullable | Default | Constraints / Notes |
|---|---|---|---|---|
| `id` | `UUID` | `NO` | `gen_random_uuid()` (DB) / `UUIDV4` (Model) | Primary key |
| `chat_id` | `UUID` | `NO` | — | FK -> `chats(id)` (`ON UPDATE CASCADE`, `ON DELETE CASCADE`) |
| `user_id` | `UUID` | `NO` | — | FK -> `users(id)` (`ON UPDATE CASCADE`, `ON DELETE CASCADE`) |
| `role` | `enum_chat_members_role` (`ENUM('admin', 'member')`) | `NO` | `'member'` | Added by migration `000400`; `'admin'` for group creator, `'member'` for direct & non-admin group participants |
| `joined_at` | `TIMESTAMPTZ` (`DATE`) | `NO` | `CURRENT_TIMESTAMP` (`DataTypes.NOW`) | Sequelize `timestamps: false` (no `created_at`/`updated_at`) |

**Constraints & Indexes:**
- `PRIMARY KEY (id)`
- `UNIQUE (chat_id, user_id)` — constraint `chat_members_chat_id_user_id_unique` (prevents duplicate memberships)
- `INDEX (chat_id)` — `chat_members_chat_id_idx`
- `INDEX (user_id)` — `chat_members_user_id_idx` (speeds up `GET /api/v1/user/:userId/chats`)
- `INDEX (chat_id, role)` — `chat_members_chat_id_role_idx` (speeds up admin count/role checks)

---

## 3. Sequelize Associations

Registered idempotently once via `registerAssociations()` in [src/database/associations.ts](src/database/associations.ts):

| Source Model | Association | Target Model | Foreign Key / Through | Alias (`as`) | Delete Behavior |
|---|---|---|---|---|---|
| `User` | `hasMany` | `ChatMember` | `userId` | `chatMembers` | `CASCADE` |
| `ChatMember` | `belongsTo` | `User` | `userId` | `user` | — |
| `Chat` | `hasMany` | `ChatMember` | `chatId` | `chatMembers` | `CASCADE` |
| `ChatMember` | `belongsTo` | `Chat` | `chatId` | `chat` | — |
| `User` | `belongsToMany` | `Chat` | through `ChatMember` (`userId` -> `chatId`) | `chats` | — |
| `Chat` | `belongsToMany` | `User` | through `ChatMember` (`chatId` -> `userId`) | `members` | — |

---

## 4. Migrations & Seeders

Configured via [.sequelizerc](.sequelizerc) and [src/database/config.js](src/database/config.js):

1. `20261209000100-create-users.js` — creates `users` + `users_email_unique`.
2. `20261209000200-create-chats.js` — creates `chats`, `enum_chats_type`, + `chats_direct_key_unique`; `down` drops table and `DROP TYPE IF EXISTS "enum_chats_type"`.
3. `20261209000300-create-chat-members.js` — creates `chat_members` + FKs + `chat_members_chat_id_user_id_unique` + `chat_id` & `user_id` indexes.
4. `20261209000400-add-role-to-chat-members.js` — adds `role` ENUM (`'admin'`, `'member'`, default `'member'`) + `chat_members_chat_id_role_idx`; `down` removes index, column, and `enum_chat_members_role`.

### Commands

```bash
# Local
npm run db:migrate
npm run db:migrate:status
npm run db:migrate:undo

# Docker Compose
docker compose exec app npm run db:migrate
docker compose exec app npm run db:migrate:status
docker compose exec app npm run db:migrate:undo
```

- **Seeders:** `src/database/seeders/` is configured for Sequelize CLI (`npm exec sequelize-cli db:seed:all`), though no default seeders exist in the repository.

