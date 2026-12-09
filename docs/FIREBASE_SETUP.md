# Firebase & Cloud Firestore Setup Guide

This guide explains how a reviewer can configure a new Firebase project, enable Cloud Firestore, generate Service Account credentials, and run the backend securely.

> **Security Rule:** Never commit service account JSON files, private keys, or `.env` files to Git or copy them into Docker images. Both `.gitignore` and `.dockerignore` exclude them automatically.

---

## 1. Create a Firebase Project

1. Go to the [Firebase Console](https://console.firebase.google.com/) and sign in with your Google account.
2. Click **Create a project** (or **Add project**).
3. Enter a project name (e.g. `chat-backend-review`) and follow the prompts (Google Analytics is optional and not required).

---

## 2. Enable Cloud Firestore

1. In your Firebase project left sidebar, open **Build** -> **Firestore Database**.
2. Click **Create database**.
3. Keep the `(default)` database ID (the backend uses `getFirestore(app)`, which targets the `(default)` Firestore database).
4. Select a Cloud Firestore location closest to you.
5. Choose **Start in production mode** (recommended — the backend accesses Firestore exclusively via the Firebase Admin SDK using a Service Account, which authenticates with IAM privileges and bypasses client-side Security Rules).

---

## 3. Create a Service Account Key

1. Click the gear icon next to **Project Overview** -> **Project settings**.
2. Open the **Service accounts** tab.
3. Ensure **Firebase Admin SDK** (`Node.js`) is selected and click **Generate new private key**.
4. Confirm **Generate key** to download the JSON credentials file.

---

## 4. Configure Credentials Safely

The backend supports **two** credential methods in [src/config/env.ts](src/config/env.ts) and [src/config/firebase.ts](src/config/firebase.ts). When `FIREBASE_SERVICE_ACCOUNT_PATH` is set, it takes precedence over individual variables.

### Option 1: Service Account JSON File (Recommended for Local & Docker Mount)

1. Save the downloaded JSON file in the project root as `firebase-service-account.json`.
2. Ensure its file permissions allow reading by Node (and by the non-root `node` user in Docker, e.g., `chmod 644 firebase-service-account.json`).
3. Set in `.env`:

```env
FIREBASE_SERVICE_ACCOUNT_PATH=./firebase-service-account.json
```

If you also have placeholder values for `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` in `.env`, leave them commented out or keep `FIREBASE_SERVICE_ACCOUNT_PATH` set (since Option 1 is checked first).

#### Docker Compose Runtime Mount

`docker-compose.yml` mounts the host file read-only at runtime without baking it into the image:

```yaml
    volumes:
      - ./firebase-service-account.json:/app/firebase-service-account.json:ro
```

> **Note:** Make sure `./firebase-service-account.json` exists as a regular file on the host **before** running `docker compose up -d`. If the file does not exist on the host, Docker will create an empty directory in its place.

### Option 2: Individual Environment Variables (Recommended for CI/Cloud Secrets)

Instead of a JSON file, extract `project_id`, `client_email`, and `private_key` from the downloaded JSON and set all three in `.env` (leave `FIREBASE_SERVICE_ACCOUNT_PATH` unset):

```env
FIREBASE_PROJECT_ID=your-actual-project-id
FIREBASE_CLIENT_EMAIL=firebase-adminsdk-xxxxx@your-actual-project-id.iam.gserviceaccount.com
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nYOUR_KEY_LINES\n-----END PRIVATE KEY-----\n"
```

Validation rules enforced by `env.ts` and `firebase.ts`:
- All three (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`) must either **all be present** or **all be omitted**; partial configuration fails fast at startup.
- Escaped `\n` sequences in `FIREBASE_PRIVATE_KEY` are normalized to real newlines automatically.
- Placeholder strings (`your-firebase-project-id`, `YOUR_PRIVATE_KEY_HERE`) are rejected lazily when Firestore is accessed.

---

## 5. Run the Application with Firebase Enabled

### Local

```bash
npm run db:migrate
npm run dev
```

### Docker Compose

```bash
docker compose build
docker compose up -d
docker compose exec app npm run db:migrate
```

Because Firebase initializes **lazily** on the first Firestore operation, test connectivity end-to-end by registering two users, creating a direct chat, and calling `POST /api/v1/chat/:chatId/message/send`. Verify in Firebase Console -> **Firestore Database** -> **Data** that `chats/{chatId}/messages/{messageId}` appears.

*(Note: In the Firebase Console, `chats/{chatId}` appears in italics with "This document does not exist" because no fields are stored on the parent document — only subcollections `messages`, `readReceipts`, and `lastSeen` exist under it. Click `messages` to view the saved documents.)*

---

## 6. Firestore Indexes for Message Pagination

`GET /api/v1/chat/:chatId/messages` queries:

```ts
messagesCollection
  .orderBy('createdAt', 'desc')
  .orderBy(FieldPath.documentId(), 'desc')
```

If Cloud Firestore returns a `FAILED_PRECONDITION` / missing-index error when querying a live project, click the index-creation URL in the Firestore SDK error or create a single-collection composite index in **Firestore Database -> Indexes** for collection ID `messages` (Collection group or collection scope) with fields:
- `createdAt` — Descending
- `__name__` — Descending

---

## 7. Troubleshooting Common Errors

| Symptom | Cause | Fix |
|---|---|---|
| `500 INTERNAL_SERVER_ERROR` on `/message/send` in Docker (`FirebaseConfigurationError: Configured Firebase service account file was not found`) | `FIREBASE_SERVICE_ACCOUNT_PATH=./firebase-service-account.json` is set, but `/app/firebase-service-account.json` is not mounted or is missing in the container | Ensure `./firebase-service-account.json` exists on the host, uncomment/keep the `volumes:` mount in `docker-compose.yml`, and run `docker compose up -d app` |
| `Invalid environment configuration: FIREBASE_CLIENT_EMAIL is required...` on startup | Only 1 or 2 of `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` are set | Set all 3 variables or comment all 3 out |
| `Firebase environment credentials are invalid or contain placeholder values` | Placeholder strings from `.env.example` are still active | Replace with real service-account credentials or set `FIREBASE_SERVICE_ACCOUNT_PATH` |
| `PERMISSION_DENIED` or `NOT_FOUND` (database not found) from Firestore | Cloud Firestore database `(default)` has not been created in the Firebase project, or Cloud Firestore API is disabled | Open Firebase Console -> **Firestore Database** -> **Create database** `(default)` |
| `EISDIR` / not a regular file when reading service account path | Docker created an empty directory because `./firebase-service-account.json` did not exist on the host when `docker compose up` ran | Stop container (`docker compose down`), remove the empty directory, place the real JSON file there, and run `docker compose up -d` |

