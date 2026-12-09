process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-key-with-at-least-32-chars';
process.env.JWT_EXPIRES_IN = '1h';
process.env.RATE_LIMIT_MAX = '1000';

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import app from '../src/app';
import {
  FIRESTORE_COLLECTIONS,
  buildReadReceiptId,
  getChatCollectionPath,
  getLastSeenCollectionPath,
  getLastSeenDocPath,
  getMessageDocPath,
  getMessagesCollectionPath,
  getReadReceiptDocPath,
  getReadReceiptsCollectionPath,
} from '../src/integrations/firestore/collections';
import { errorHandler } from '../src/middlewares/errorHandler';
import { notFoundHandler } from '../src/middlewares/notFoundHandler';
import { createRateLimiter } from '../src/middlewares/rateLimiter';
import { ApiError } from '../src/utils/ApiError';
import { signAccessToken, verifyAccessToken } from '../src/utils/jwt';

describe('Phase 11: Middleware, Security, Config & Swagger/OpenAPI', () => {
  describe('Application security headers, CORS, body parsing, rate limit & health', () => {
    it('returns 200 on GET /health with Helmet security headers and no X-Powered-By', async () => {
      const res = await request(app).get('/health');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe('ok');
      expect(res.headers['x-powered-by']).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
    });

    it('returns 404 JSON for unknown routes', async () => {
      const res = await request(app).get('/api/v1/does-not-exist');

      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        success: false,
        error: {
          code: 'NOT_FOUND',
          message: 'Route GET /api/v1/does-not-exist not found',
        },
      });
    });

    it('allows configured CORS origin and rejects disallowed origins with 403', async () => {
      const allowed = await request(app)
        .get('/health')
        .set('Origin', 'http://localhost:3000');

      expect(allowed.status).toBe(200);
      expect(allowed.headers['access-control-allow-origin']).toBe(
        'http://localhost:3000',
      );
      expect(allowed.headers['access-control-allow-credentials']).toBe('true');

      const blocked = await request(app)
        .get('/health')
        .set('Origin', 'https://evil.example.com');

      expect(blocked.status).toBe(403);
      expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
      expect(blocked.body).toEqual({
        success: false,
        error: {
          code: 'CORS_FORBIDDEN',
          message: 'Origin not allowed by CORS',
        },
      });
    });

    it('returns 400 INVALID_JSON on malformed JSON and 413 PAYLOAD_TOO_LARGE on oversized body', async () => {
      const malformed = await request(app)
        .post('/api/v1/auth/login')
        .set('Content-Type', 'application/json')
        .send('{"email":');

      expect(malformed.status).toBe(400);
      expect(malformed.body).toEqual({
        success: false,
        error: {
          code: 'INVALID_JSON',
          message: 'Malformed JSON request body',
        },
      });

      const oversized = await request(app)
        .post('/api/v1/auth/login')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ padding: 'x'.repeat(150 * 1024) }));

      expect(oversized.status).toBe(413);
      expect(oversized.body).toEqual({
        success: false,
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request payload exceeds the allowed size limit',
        },
      });
    });

    it('enforces express-rate-limit and returns consistent 429 JSON', async () => {
      const limitedApp = express();
      limitedApp.use(
        createRateLimiter({
          windowMs: 60_000,
          limit: 2,
          message: 'Custom rate limit exceeded',
        }),
      );
      limitedApp.get('/ping', (_req, res) => {
        res.status(200).json({ ok: true });
      });

      const r1 = await request(limitedApp).get('/ping');
      const r2 = await request(limitedApp).get('/ping');
      const r3 = await request(limitedApp).get('/ping');

      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r3.status).toBe(429);
      expect(r3.headers.ratelimit).toBeDefined();
      expect(r3.body).toEqual({
        success: false,
        error: {
          code: 'TOO_MANY_REQUESTS',
          message: 'Custom rate limit exceeded',
        },
      });
    });
  });

  describe('Error handler sanitization & production safety', () => {
    it('masks internal errors, stack traces, non-operational errors, and route reflection in production', async () => {
      const savedEnv = { ...process.env };
      process.env.NODE_ENV = 'production';
      process.env.CORS_ORIGIN = 'http://localhost:3000';

      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      try {
        let prodErrorHandler!: typeof errorHandler;
        let prodNotFound!: typeof notFoundHandler;
        let ProdApiError!: typeof ApiError;

        jest.isolateModules(() => {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          prodErrorHandler = require('../src/middlewares/errorHandler').errorHandler;
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          prodNotFound = require('../src/middlewares/notFoundHandler').notFoundHandler;
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          ProdApiError = require('../src/utils/ApiError').ApiError;
        });

        const prodApp = express();
        prodApp.get('/boom', () => {
          throw new Error('SELECT * FROM users WHERE password=secret_db_pw');
        });
        prodApp.get('/non-op', () => {
          throw new ProdApiError(400, 'DB host secret leak', {
            isOperational: false,
          });
        });
        prodApp.get('/bad-code', () => {
          throw new ProdApiError(400, 'Safe operational message', {
            code: 'invalid code!',
            details: {
              field: 'email',
              access_token: 'secret',
              password_hash: 'secret',
              'api-key': 'secret',
              'refresh-token': 'secret',
            },
          });
        });
        prodApp.get('/bad-status', () => {
          throw new ProdApiError(999, 'Internal credential');
        });
        prodApp.use(prodNotFound);
        prodApp.use(prodErrorHandler);

        const boomRes = await request(prodApp).get('/boom');
        expect(boomRes.status).toBe(500);
        expect(boomRes.body).toEqual({
          success: false,
          error: {
            code: 'INTERNAL_SERVER_ERROR',
            message: 'Internal server error',
          },
        });

        // Verify production log did not leak raw SQL/password
        expect(consoleErrorSpy).toHaveBeenCalled();
        const loggedPayload = JSON.stringify(consoleErrorSpy.mock.calls[0]);
        expect(loggedPayload).not.toContain('secret_db_pw');
        expect(loggedPayload).not.toContain('SELECT *');

        const nonOpRes = await request(prodApp).get('/non-op');
        expect(nonOpRes.status).toBe(500);
        expect(nonOpRes.body.error.message).toBe('Internal server error');

        const badCodeRes = await request(prodApp).get('/bad-code');
        expect(badCodeRes.status).toBe(400);
        expect(badCodeRes.body).toEqual({
          success: false,
          error: {
            code: 'REQUEST_FAILED',
            message: 'Safe operational message',
            details: { field: 'email' },
          },
        });

        const badStatusRes = await request(prodApp).get('/bad-status');
        expect(badStatusRes.status).toBe(500);
        expect(badStatusRes.body.error.code).toBe('INTERNAL_SERVER_ERROR');

        const notFoundRes = await request(prodApp).get('/probe-untrusted-path');
        expect(notFoundRes.status).toBe(404);
        expect(notFoundRes.body).toEqual({
          success: false,
          error: {
            code: 'NOT_FOUND',
            message: 'Resource not found',
          },
        });
      } finally {
        consoleErrorSpy.mockRestore();
        process.env = savedEnv;
      }
    });
  });

  describe('Utilities, Firestore paths & lazy Firebase configuration', () => {
    it('builds valid Firestore collection/document paths and rejects invalid segments', () => {
      expect(FIRESTORE_COLLECTIONS).toEqual({
        CHATS: 'chats',
        MESSAGES: 'messages',
        READ_RECEIPTS: 'readReceipts',
        LAST_SEEN: 'lastSeen',
      });
      expect(getChatCollectionPath()).toBe('chats');
      expect(getMessagesCollectionPath('c1')).toBe('chats/c1/messages');
      expect(getMessageDocPath('c1', 'm1')).toBe('chats/c1/messages/m1');
      expect(getReadReceiptsCollectionPath('c1')).toBe('chats/c1/readReceipts');
      expect(buildReadReceiptId('m1', 'u1')).toBe('m1_u1');
      expect(getReadReceiptDocPath('c1', 'm1', 'u1')).toBe(
        'chats/c1/readReceipts/m1_u1',
      );
      expect(getLastSeenCollectionPath('c1')).toBe('chats/c1/lastSeen');
      expect(getLastSeenDocPath('c1', 'u1')).toBe('chats/c1/lastSeen/u1');

      expect(() => getMessagesCollectionPath('bad/id')).toThrow();
      expect(() => buildReadReceiptId('', 'u1')).toThrow();
    });

    it('constructs ApiError static helpers and rejects invalid JWT helper inputs', () => {
      expect(ApiError.badRequest('bad').statusCode).toBe(400);
      expect(ApiError.unauthorized().statusCode).toBe(401);
      expect(ApiError.forbidden().statusCode).toBe(403);
      expect(ApiError.notFound().statusCode).toBe(404);
      expect(ApiError.conflict('dup').statusCode).toBe(409);
      expect(ApiError.tooManyRequests().statusCode).toBe(429);
      expect(ApiError.internal().isOperational).toBe(false);

      expect(() => signAccessToken('not-a-uuid')).toThrow();
      expect(() => verifyAccessToken('   ')).toThrow();
    });

    it('validates env rules and lazy Firebase initialization with synthetic credentials only', async () => {
      const savedEnv = { ...process.env };
      const { privateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      });
      const tmpSa = path.join(
        os.tmpdir(),
        `p11-synthetic-sa-${Date.now()}.json`,
      );

      try {
        // 1. Short JWT secret rejected
        process.env.JWT_SECRET = 'too-short';
        expect(() => {
          jest.isolateModules(() => {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            require('../src/config/env');
          });
        }).toThrow(/JWT_SECRET/);

        // 2. Wildcard CORS rejected
        process.env = { ...savedEnv, CORS_ORIGIN: '*' };
        expect(() => {
          jest.isolateModules(() => {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            require('../src/config/env');
          });
        }).toThrow(/CORS_ORIGIN/);

        // 3. Valid temporary service account JSON initializes Firebase once and cleans up
        fs.writeFileSync(
          tmpSa,
          JSON.stringify({
            type: 'service_account',
            project_id: 'p11-synthetic-proj',
            client_email: 'sa@p11-synthetic-proj.iam.gserviceaccount.com',
            private_key: privateKey,
          }),
        );
        process.env = {
          ...savedEnv,
          FIREBASE_SERVICE_ACCOUNT_PATH: tmpSa,
          FIREBASE_PROJECT_ID: '',
          FIREBASE_CLIENT_EMAIL: '',
          FIREBASE_PRIVATE_KEY: '',
        };

        await jest.isolateModulesAsync(async () => {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const firebaseAdminApp = require('firebase-admin/app');
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const fb = require('../src/config/firebase');
          for (const existing of firebaseAdminApp.getApps()) {
            await firebaseAdminApp.deleteApp(existing);
          }

          expect(fb.isFirebaseInitialized()).toBe(false);
          const app1 = fb.getFirebaseApp();
          const app2 = fb.getFirebaseApp();
          expect(app1).toBe(app2);
          expect(firebaseAdminApp.getApps()).toHaveLength(1);
          const db = fb.getFirestoreClient();
          expect(typeof db.collection).toBe('function');

          await firebaseAdminApp.deleteApp(app1);
        });
      } finally {
        if (fs.existsSync(tmpSa)) {
          fs.unlinkSync(tmpSa);
        }
        process.env = savedEnv;
      }
    });
  });

  describe('Swagger / OpenAPI documentation (/api-docs.json & /api-docs)', () => {
    it('serves valid OpenAPI 3.x JSON covering all 14 API endpoints + /health and reusable schemas without secrets', async () => {
      const res = await request(app).get('/api-docs.json');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/json');
      expect(res.body.openapi).toMatch(/^3\.0\./);

      const expectedPaths = [
        '/health',
        '/api/v1/auth/register',
        '/api/v1/auth/login',
        '/api/v1/auth/me',
        '/api/v1/chat/create',
        '/api/v1/user/{userId}/chats',
        '/api/v1/chat/group/create',
        '/api/v1/chat/{chatId}/members',
        '/api/v1/chat/{chatId}/members/{userId}',
        '/api/v1/chat/{chatId}/message/send',
        '/api/v1/chat/{chatId}/messages',
        '/api/v1/chat/{chatId}/message/{messageId}',
        '/api/v1/chat/{chatId}/message/{messageId}/read',
        '/api/v1/chat/{chatId}/lastseen',
      ];

      for (const routePath of expectedPaths) {
        expect(res.body.paths).toHaveProperty(routePath);
      }

      // Public endpoints should not require bearerAuth
      expect(res.body.paths['/health'].get.security).toBeUndefined();
      expect(
        res.body.paths['/api/v1/auth/register'].post.security,
      ).toBeUndefined();
      expect(
        res.body.paths['/api/v1/auth/login'].post.security,
      ).toBeUndefined();

      // Protected endpoints must declare bearerAuth
      const protectedOps = [
        res.body.paths['/api/v1/auth/me'].get,
        res.body.paths['/api/v1/chat/create'].post,
        res.body.paths['/api/v1/user/{userId}/chats'].get,
        res.body.paths['/api/v1/chat/group/create'].post,
        res.body.paths['/api/v1/chat/{chatId}/members'].post,
        res.body.paths['/api/v1/chat/{chatId}/members/{userId}'].delete,
        res.body.paths['/api/v1/chat/{chatId}/message/send'].post,
        res.body.paths['/api/v1/chat/{chatId}/messages'].get,
        res.body.paths['/api/v1/chat/{chatId}/message/{messageId}'].patch,
        res.body.paths['/api/v1/chat/{chatId}/message/{messageId}'].delete,
        res.body.paths['/api/v1/chat/{chatId}/message/{messageId}/read'].post,
        res.body.paths['/api/v1/chat/{chatId}/lastseen'].post,
      ];
      for (const op of protectedOps) {
        expect(op.security).toEqual([{ bearerAuth: [] }]);
      }

      expect(Object.keys(res.body.components.schemas)).toEqual(
        expect.arrayContaining([
          'User',
          'Chat',
          'ChatMember',
          'Message',
          'MessagesPagination',
          'ReadReceipt',
          'LastSeen',
          'ErrorResponse',
        ]),
      );

      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain('BEGIN PRIVATE KEY');
      expect(serialized).not.toContain(process.env.JWT_SECRET as string);
    });

    it('serves Swagger UI HTML at /api-docs/', async () => {
      const res = await request(app).get('/api-docs/');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.text).toContain('swagger-ui');
    });
  });
});

