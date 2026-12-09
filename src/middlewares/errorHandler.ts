import type { ErrorRequestHandler } from 'express';
import { env } from '../config/env';
import { ApiError } from '../utils/ApiError';

interface ErrorResponseBody {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
    stack?: string;
  };
}

const SENSITIVE_DETAIL_KEYS = new Set([
  'password',
  'passwordhash',
  'token',
  'accesstoken',
  'refreshtoken',
  'secret',
  'authorization',
  'cookie',
  'cookies',
  'privatekey',
  'apikey',
  'sql',
  'query',
  'stack',
  'connectionstring',
  'body',
  'rawbody',
  'payload',
  'input',
  'received',
  'headers',
  'request',
  'req',
]);

const DEFAULT_CLIENT_MESSAGES: Record<number, string> = {
  400: 'Bad request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Resource not found',
  409: 'Conflict',
  422: 'Unprocessable entity',
  429: 'Too many requests, please try again later.',
};

const MAX_DETAIL_DEPTH = 4;
const MAX_DETAIL_STRING_LENGTH = 200;
const MAX_MESSAGE_LENGTH = 200;
const UNSAFE_TEXT_PATTERN = /[\r\n\0-\x1f\x7f]/;
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

const normalizeDetailKey = (key: string): string =>
  key.toLowerCase().replace(/[^a-z0-9]/g, '');

const getSafeProductionCode = (code: unknown): string =>
  typeof code === 'string' && ERROR_CODE_PATTERN.test(code)
    ? code
    : 'REQUEST_FAILED';

const isSafeSingleLineText = (value: string, maxLength: number): boolean =>
  value.length > 0 &&
  value.length <= maxLength &&
  !UNSAFE_TEXT_PATTERN.test(value);

const getSafeProductionMessage = (err: ApiError, statusCode: number): string => {
  const trimmed = err.message.trim();
  const reflectsRequestRoute =
    statusCode === 404 &&
    err.code === 'NOT_FOUND' &&
    trimmed.startsWith('Route ');

  if (
    !reflectsRequestRoute &&
    isSafeSingleLineText(trimmed, MAX_MESSAGE_LENGTH)
  ) {
    return trimmed;
  }

  return DEFAULT_CLIENT_MESSAGES[statusCode] ?? 'Request failed';
};

const normalizeErrorStatusCode = (statusCode: unknown): number => {
  if (
    typeof statusCode === 'number' &&
    Number.isInteger(statusCode) &&
    statusCode >= 400 &&
    statusCode <= 599
  ) {
    return statusCode;
  }

  return 500;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

const sanitizeOperationalDetails = (
  value: unknown,
  depth = 0,
  ancestors = new Set<object>(),
): unknown => {
  if (value === null || value === undefined || depth > MAX_DETAIL_DEPTH) {
    return undefined;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    return isSafeSingleLineText(trimmed, MAX_DETAIL_STRING_LENGTH)
      ? trimmed
      : undefined;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return typeof value === 'number' && !Number.isFinite(value)
      ? undefined
      : value;
  }

  if (Array.isArray(value)) {
    if (ancestors.has(value)) {
      return undefined;
    }

    ancestors.add(value);
    try {
      const sanitizedItems = value
        .map((item) => sanitizeOperationalDetails(item, depth + 1, ancestors))
        .filter((item) => item !== undefined);

      return sanitizedItems.length > 0 ? sanitizedItems : undefined;
    } finally {
      ancestors.delete(value);
    }
  }

  if (isPlainObject(value)) {
    if (ancestors.has(value)) {
      return undefined;
    }

    ancestors.add(value);
    try {
      const sanitizedObj = Object.create(null) as Record<string, unknown>;

      for (const [key, entryValue] of Object.entries(value)) {
        if (SENSITIVE_DETAIL_KEYS.has(normalizeDetailKey(key))) {
          continue;
        }

        const sanitizedEntry = sanitizeOperationalDetails(
          entryValue,
          depth + 1,
          ancestors,
        );
        if (sanitizedEntry !== undefined) {
          sanitizedObj[key] = sanitizedEntry;
        }
      }

      return Object.keys(sanitizedObj).length > 0 ? sanitizedObj : undefined;
    } finally {
      ancestors.delete(value);
    }
  }

  // Reject Error instances, functions, symbols, class instances, etc.
  return undefined;
};

const isJsonSyntaxError = (err: unknown): boolean =>
  err instanceof SyntaxError &&
  ((err as { status?: unknown }).status === 400 ||
    (err as { type?: unknown }).type === 'entity.parse.failed');

const isPayloadTooLargeError = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  ((err as { type?: unknown }).type === 'entity.too.large' ||
    (err as { status?: unknown }).status === 413);

const logServerError = (
  err: unknown,
  method: string,
  path: string,
  statusCode: number,
  code: string,
  isOperational: boolean,
): void => {
  if (env.isTest) {
    return;
  }

  if (env.isProduction) {
    // Sanitized log only: never log raw error messages, queries, or stack traces in production.
    console.error(`[ERROR] ${method} ${path} -> ${statusCode}`, {
      code,
      errorName: err instanceof Error ? err.name : 'NonErrorThrown',
      isOperational,
    });
    return;
  }

  console.error(`[ERROR] ${method} ${path} -> ${statusCode}`, {
    code,
    errorName: err instanceof Error ? err.name : typeof err,
    message: err instanceof Error ? err.message : 'Non-Error value thrown',
    ...(err instanceof Error && err.stack ? { stack: err.stack } : {}),
  });
};

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  let statusCode = 500;
  let code = 'INTERNAL_SERVER_ERROR';
  let message = 'Internal server error';
  let details: unknown;
  let isOperational = false;

  if (err instanceof ApiError) {
    statusCode = normalizeErrorStatusCode(err.statusCode);
    isOperational = err.isOperational && statusCode >= 400 && statusCode < 500;

    if (env.isProduction && !isOperational) {
      statusCode = statusCode >= 500 ? statusCode : 500;
      code = 'INTERNAL_SERVER_ERROR';
      message = 'Internal server error';
    } else {
      code = env.isProduction ? getSafeProductionCode(err.code) : err.code;
      message = env.isProduction
        ? getSafeProductionMessage(err, statusCode)
        : err.message;
      if (isOperational && err.details !== undefined) {
        details = sanitizeOperationalDetails(err.details);
      }
    }
  } else if (isJsonSyntaxError(err)) {
    statusCode = 400;
    code = 'INVALID_JSON';
    message = 'Malformed JSON request body';
    isOperational = true;
  } else if (isPayloadTooLargeError(err)) {
    statusCode = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = 'Request payload exceeds the allowed size limit';
    isOperational = true;
  } else if (!env.isProduction && err instanceof Error && err.message) {
    message = err.message;
  }

  if (statusCode >= 500) {
    logServerError(err, req.method, req.path, statusCode, code, isOperational);
  }

  const responseBody: ErrorResponseBody = {
    success: false,
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
      ...(env.isDevelopment &&
      statusCode >= 500 &&
      err instanceof Error &&
      err.stack
        ? { stack: err.stack }
        : {}),
    },
  };

  res.status(statusCode).json(responseBody);
};
