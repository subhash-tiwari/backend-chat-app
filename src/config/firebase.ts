import fs from 'node:fs';
import path from 'node:path';
import {
  cert,
  deleteApp,
  getApp,
  getApps,
  initializeApp,
  type App,
  type Credential,
  type ServiceAccount,
} from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { env } from './env';

export class FirebaseConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FirebaseConfigurationError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

interface ResolvedFirebaseConfig {
  credential: Credential;
  projectId: string;
}

const PLACEHOLDER_PROJECT_ID = 'your-firebase-project-id';
const PLACEHOLDER_PRIVATE_KEY_MARKER = 'YOUR_PRIVATE_KEY_HERE';

let initializedApp: App | null = null;
let initializedFirestore: Firestore | null = null;

const normalizePrivateKey = (rawKey: string): string =>
  rawKey.replace(/\\n/g, '\n').trim();

const isPlaceholderCredentials = (
  projectId: string,
  privateKey: string,
): boolean =>
  projectId === PLACEHOLDER_PROJECT_ID ||
  privateKey.includes(PLACEHOLDER_PRIVATE_KEY_MARKER);

const looksLikePemPrivateKey = (privateKey: string): boolean =>
  (privateKey.includes('BEGIN PRIVATE KEY') &&
    privateKey.includes('END PRIVATE KEY')) ||
  (privateKey.includes('BEGIN RSA PRIVATE KEY') &&
    privateKey.includes('END RSA PRIVATE KEY'));

const readServiceAccountFile = (filePath: string): ServiceAccount => {
  const resolvedPath = path.resolve(process.cwd(), filePath);

  if (!fs.existsSync(resolvedPath)) {
    throw new FirebaseConfigurationError(
      'Configured Firebase service account file was not found.',
    );
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolvedPath);
  } catch {
    throw new FirebaseConfigurationError(
      'Unable to access configured Firebase service account file.',
    );
  }

  if (!stat.isFile()) {
    throw new FirebaseConfigurationError(
      'Configured Firebase service account path is not a regular file.',
    );
  }

  let rawJson: unknown;
  try {
    const rawContent = fs.readFileSync(resolvedPath, 'utf8');
    rawJson = JSON.parse(rawContent) as unknown;
  } catch {
    throw new FirebaseConfigurationError(
      'Firebase service account file could not be parsed as valid JSON.',
    );
  }

  if (typeof rawJson !== 'object' || rawJson === null || Array.isArray(rawJson)) {
    throw new FirebaseConfigurationError(
      'Firebase service account file must contain a JSON object.',
    );
  }

  const record = rawJson as Record<string, unknown>;
  const projectId =
    typeof record.project_id === 'string'
      ? record.project_id.trim()
      : typeof record.projectId === 'string'
        ? record.projectId.trim()
        : '';
  const clientEmail =
    typeof record.client_email === 'string'
      ? record.client_email.trim()
      : typeof record.clientEmail === 'string'
        ? record.clientEmail.trim()
        : '';
  const rawPrivateKey =
    typeof record.private_key === 'string'
      ? record.private_key
      : typeof record.privateKey === 'string'
        ? record.privateKey
        : '';

  if (!projectId || !clientEmail || !rawPrivateKey) {
    throw new FirebaseConfigurationError(
      'Firebase service account file is missing required credential fields.',
    );
  }

  const privateKey = normalizePrivateKey(rawPrivateKey);
  if (
    isPlaceholderCredentials(projectId, privateKey) ||
    !looksLikePemPrivateKey(privateKey)
  ) {
    throw new FirebaseConfigurationError(
      'Firebase service account file contains invalid or placeholder credentials.',
    );
  }

  return {
    projectId,
    clientEmail,
    privateKey,
  };
};

const resolveFirebaseConfig = (): ResolvedFirebaseConfig => {
  if (env.firebase.serviceAccountPath) {
    const serviceAccount = readServiceAccountFile(
      env.firebase.serviceAccountPath,
    );
    const projectId = serviceAccount.projectId ?? env.firebase.projectId;

    if (!projectId) {
      throw new FirebaseConfigurationError(
        'Firebase project ID is missing from service account configuration.',
      );
    }

    try {
      return {
        credential: cert(serviceAccount),
        projectId,
      };
    } catch {
      throw new FirebaseConfigurationError(
        'Failed to load Firebase service account credentials.',
      );
    }
  }

  const { projectId, clientEmail, privateKey } = env.firebase;
  if (projectId && clientEmail && privateKey) {
    const normalizedKey = normalizePrivateKey(privateKey);

    if (
      isPlaceholderCredentials(projectId, normalizedKey) ||
      !looksLikePemPrivateKey(normalizedKey)
    ) {
      throw new FirebaseConfigurationError(
        'Firebase environment credentials are invalid or contain placeholder values.',
      );
    }

    try {
      return {
        credential: cert({
          projectId,
          clientEmail,
          privateKey: normalizedKey,
        }),
        projectId,
      };
    } catch {
      throw new FirebaseConfigurationError(
        'Failed to parse Firebase environment credentials.',
      );
    }
  }

  throw new FirebaseConfigurationError(
    'Firebase is not configured. Provide FIREBASE_SERVICE_ACCOUNT_PATH or FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY.',
  );
};

export const isFirebaseInitialized = (): boolean =>
  initializedApp !== null || getApps().length > 0;

export const getFirebaseApp = (): App => {
  if (initializedApp) {
    return initializedApp;
  }

  const existingApps = getApps();
  if (existingApps.length > 0) {
    initializedApp = getApp();
    return initializedApp;
  }

  const { credential, projectId } = resolveFirebaseConfig();

  let app: App | null = null;
  try {
    app = initializeApp({
      credential,
      projectId,
    });
    initializedApp = app;
    return app;
  } catch {
    if (app) {
      void deleteApp(app).catch(() => undefined);
    }
    initializedApp = null;
    initializedFirestore = null;
    throw new FirebaseConfigurationError(
      'Failed to initialize Firebase Admin application.',
    );
  }
};

export const getFirestoreClient = (): Firestore => {
  if (initializedFirestore) {
    return initializedFirestore;
  }

  const app = getFirebaseApp();
  try {
    initializedFirestore = getFirestore(app);
    return initializedFirestore;
  } catch {
    initializedFirestore = null;
    throw new FirebaseConfigurationError(
      'Failed to initialize Firestore client.',
    );
  }
};
