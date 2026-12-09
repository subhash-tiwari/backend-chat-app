
import 'dotenv/config';
import { z } from 'zod';

const parseOrigins = (raw: string): string[] =>
  raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

const isValidHttpOrigin = (origin: string): boolean => {
  if (origin === '*') {
    return false;
  }

  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.origin === origin
    );
  } catch {
    return false;
  }
};

const BODY_LIMIT_REGEX = /^(?:\d+(?:\.\d+)? *(?:kb|mb|gb|tb|pb)|\d+ *b?)$/i;
const JWT_EXPIRES_IN_REGEX = /^\d+(?:ms|s|m|h|d|w|y)?$/i;
const PLACEHOLDER_JWT_SECRET = 'replace_with_a_secure_random_secret';

const isValidBodyLimit = (value: string): boolean => {
  if (!BODY_LIMIT_REGEX.test(value)) {
    return false;
  }

  const numericValue = Number.parseFloat(value);
  return Number.isFinite(numericValue) && numericValue > 0;
};

const isValidJwtExpiresIn = (value: string): boolean => {
  if (!JWT_EXPIRES_IN_REGEX.test(value)) {
    return false;
  }

  const numericValue = Number.parseInt(value, 10);
  return Number.isFinite(numericValue) && numericValue > 0;
};

const parseJwtExpiresIn = (value: string): string | number =>
  /^\d+$/.test(value) ? Number.parseInt(value, 10) : value;

const optionalEnvString = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined));

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),

    // PostgreSQL
    DB_HOST: z.string().trim().min(1, 'DB_HOST is required'),
    DB_PORT: z.coerce.number().int().min(1).max(65535),
    DB_NAME: z.string().trim().min(1, 'DB_NAME is required'),
    DB_USER: z.string().trim().min(1, 'DB_USER is required'),
    DB_PASSWORD: z.string().min(1, 'DB_PASSWORD is required'),

    // Firebase Admin SDK (optional at startup; validated lazily when used)
    FIREBASE_SERVICE_ACCOUNT_PATH: optionalEnvString,
    FIREBASE_PROJECT_ID: optionalEnvString,
    FIREBASE_CLIENT_EMAIL: optionalEnvString,
    FIREBASE_PRIVATE_KEY: z
      .string()
      .optional()
      .transform((value) => {
        if (!value) {
          return undefined;
        }
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : undefined;
      }),

    // JWT Authentication
    JWT_SECRET: z
      .string()
      .min(32, 'JWT_SECRET must be at least 32 characters long')
      .refine(
        (value) => value.trim().length >= 32,
        'JWT_SECRET must contain at least 32 non-whitespace characters',
      ),
    JWT_EXPIRES_IN: z
      .string()
      .trim()
      .default('1d')
      .refine(isValidJwtExpiresIn, {
        message:
          'JWT_EXPIRES_IN must be a positive duration such as 15m, 1h, 1d, or seconds',
      }),

    // CORS and rate limiting
    CORS_ORIGIN: z.string().trim().optional(),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(900_000),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),
    JSON_BODY_LIMIT: z
      .string()
      .trim()
      .default('100kb')
      .refine(isValidBodyLimit, {
        message:
          'Must be a positive size format such as 100kb, 1mb, or 2mb (units: b, kb, mb, gb, tb, pb)',
      }),
  })
  .superRefine((data, ctx) => {
    if (
      data.FIREBASE_SERVICE_ACCOUNT_PATH &&
      /[\r\n\0]/.test(data.FIREBASE_SERVICE_ACCOUNT_PATH)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['FIREBASE_SERVICE_ACCOUNT_PATH'],
        message: 'FIREBASE_SERVICE_ACCOUNT_PATH must be a valid file path',
      });
    }

    const individualFirebaseVars: Array<{
      key: 'FIREBASE_PROJECT_ID' | 'FIREBASE_CLIENT_EMAIL' | 'FIREBASE_PRIVATE_KEY';
      value: string | undefined;
    }> = [
      { key: 'FIREBASE_PROJECT_ID', value: data.FIREBASE_PROJECT_ID },
      { key: 'FIREBASE_CLIENT_EMAIL', value: data.FIREBASE_CLIENT_EMAIL },
      { key: 'FIREBASE_PRIVATE_KEY', value: data.FIREBASE_PRIVATE_KEY },
    ];
    const providedFirebaseVars = individualFirebaseVars.filter(
      (entry) => entry.value !== undefined,
    );

    if (
      providedFirebaseVars.length > 0 &&
      providedFirebaseVars.length < individualFirebaseVars.length
    ) {
      for (const entry of individualFirebaseVars) {
        if (entry.value === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [entry.key],
            message: `${entry.key} is required when individual Firebase credentials are provided`,
          });
        }
      }
    }

    if (
      data.FIREBASE_CLIENT_EMAIL &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.FIREBASE_CLIENT_EMAIL)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['FIREBASE_CLIENT_EMAIL'],
        message: 'FIREBASE_CLIENT_EMAIL must be a valid email address',
      });
    }

    if (
      data.NODE_ENV === 'production' &&
      data.JWT_SECRET === PLACEHOLDER_JWT_SECRET
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_SECRET'],
        message: 'JWT_SECRET must not use the placeholder value in production',
      });
    }

    if (data.NODE_ENV === 'production' && !data.CORS_ORIGIN) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGIN'],
        message: 'CORS_ORIGIN is required in production',
      });
      return;
    }

    const rawOrigins = data.CORS_ORIGIN ?? 'http://localhost:3000';
    const origins = parseOrigins(rawOrigins);

    if (origins.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGIN'],
        message: 'CORS_ORIGIN must contain at least one valid origin',
      });
      return;
    }

    for (const origin of origins) {
      if (origin === '*') {
        ctx.addIssue({
          code: 'custom',
          path: ['CORS_ORIGIN'],
          message: 'Wildcard "*" is not allowed when credentials are enabled',
        });
        return;
      }

      if (!isValidHttpOrigin(origin)) {
        ctx.addIssue({
          code: 'custom',
          path: ['CORS_ORIGIN'],
          message:
            'Each CORS_ORIGIN entry must be a valid http/https origin without a trailing path',
        });
        return;
      }
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `${issue.path.join('.') || 'ENV'}: ${issue.message}`)
    .join('; ');

  throw new Error(`Invalid environment configuration: ${details}`);
}

const data = parsed.data;

const corsOrigins = Object.freeze(
  parseOrigins(data.CORS_ORIGIN ?? 'http://localhost:3000'),
);

const normalizedFirebasePrivateKey = data.FIREBASE_PRIVATE_KEY
  ? data.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
  : undefined;

const hasIndividualFirebaseCredentials = Boolean(
  data.FIREBASE_PROJECT_ID &&
    data.FIREBASE_CLIENT_EMAIL &&
    normalizedFirebasePrivateKey,
);

export const env = Object.freeze({
  nodeEnv: data.NODE_ENV,
  isDevelopment: data.NODE_ENV === 'development',
  isTest: data.NODE_ENV === 'test',
  isProduction: data.NODE_ENV === 'production',
  port: data.PORT,

  // PostgreSQL configuration
  database: Object.freeze({
    host: data.DB_HOST,
    port: data.DB_PORT,
    name: data.DB_NAME,
    user: data.DB_USER,
    password: data.DB_PASSWORD,
  }),

  // Firebase Admin configuration (optional at startup)
  firebase: Object.freeze({
    isConfigured: Boolean(
      data.FIREBASE_SERVICE_ACCOUNT_PATH || hasIndividualFirebaseCredentials,
    ),
    serviceAccountPath: data.FIREBASE_SERVICE_ACCOUNT_PATH,
    projectId: data.FIREBASE_PROJECT_ID,
    clientEmail: data.FIREBASE_CLIENT_EMAIL,
    privateKey: normalizedFirebasePrivateKey,
  }),

  // JWT configuration
  jwt: Object.freeze({
    secret: data.JWT_SECRET,
    expiresIn: parseJwtExpiresIn(data.JWT_EXPIRES_IN),
  }),

  corsOrigins,
  rateLimit: Object.freeze({
    windowMs: data.RATE_LIMIT_WINDOW_MS,
    max: data.RATE_LIMIT_MAX,
  }),
  jsonBodyLimit: data.JSON_BODY_LIMIT,
});
