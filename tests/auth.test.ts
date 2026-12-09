process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-key-with-at-least-32-chars';
process.env.JWT_EXPIRES_IN = '1h';

import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { Op } from 'sequelize';
import request from 'supertest';
import app from '../src/app';
import { initDatabase, sequelize, User } from '../src/database';

const TEST_EMAIL_PREFIX = 'auth-test-';
const TEST_PASSWORD = 'StrongPassword123';

const uniqueEmail = (label: string): string =>
  `${TEST_EMAIL_PREFIX}${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

const assertNoPasswordHash = (obj: Record<string, unknown>): void => {
  expect(obj).not.toHaveProperty('passwordHash');
  expect(obj).not.toHaveProperty('password_hash');
  expect(obj).not.toHaveProperty('password');
};

describe('Phase 6: Authentication APIs & Middleware', () => {
  beforeAll(async () => {
    await sequelize.authenticate();
    initDatabase();
  });

  afterEach(async () => {
    await User.destroy({
      where: {
        email: {
          [Op.like]: `${TEST_EMAIL_PREFIX}%@example.com`,
        },
      },
    });
  });

  afterAll(async () => {
    await User.destroy({
      where: {
        email: {
          [Op.like]: `${TEST_EMAIL_PREFIX}%@example.com`,
        },
      },
    });
    await sequelize.close();
  });

  describe('POST /api/v1/auth/register', () => {
    it('registers a new user, trims name, normalizes email, hashes password, and omits password_hash', async () => {
      const rawEmail = `  ${uniqueEmail('register').toUpperCase()}  `;

      const res = await request(app).post('/api/v1/auth/register').send({
        name: '  Test User  ',
        email: rawEmail,
        password: TEST_PASSWORD,
      });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.user).toBeDefined();
      expect(res.body.data.user.name).toBe('Test User');
      expect(res.body.data.user.email).toBe(rawEmail.trim().toLowerCase());
      expect(typeof res.body.data.user.id).toBe('string');
      assertNoPasswordHash(res.body.data.user);

      const storedUser = await User.findByPk(res.body.data.user.id);
      expect(storedUser).not.toBeNull();
      expect(storedUser?.passwordHash).not.toBe(TEST_PASSWORD);
      expect(storedUser?.passwordHash.startsWith('$2')).toBe(true);
      expect(
        await bcrypt.compare(TEST_PASSWORD, storedUser?.passwordHash ?? ''),
      ).toBe(true);
    });

    it('rejects missing required fields', async () => {
      const res = await request(app).post('/api/v1/auth/register').send({
        email: uniqueEmail('missing'),
      });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('BAD_REQUEST');
    });

    it('rejects an invalid email format', async () => {
      const res = await request(app).post('/api/v1/auth/register').send({
        name: 'Test User',
        email: 'not-an-email',
        password: TEST_PASSWORD,
      });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('BAD_REQUEST');
    });

    it('rejects a weak password (< 8 characters)', async () => {
      const res = await request(app).post('/api/v1/auth/register').send({
        name: 'Test User',
        email: uniqueEmail('weak'),
        password: 'short',
      });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('BAD_REQUEST');
    });

    it('rejects duplicate email registration (case-insensitive)', async () => {
      const email = uniqueEmail('dup');

      const first = await request(app).post('/api/v1/auth/register').send({
        name: 'First User',
        email,
        password: TEST_PASSWORD,
      });
      expect(first.status).toBe(201);

      const second = await request(app).post('/api/v1/auth/register').send({
        name: 'Second User',
        email: email.toUpperCase(),
        password: TEST_PASSWORD,
      });

      expect(second.status).toBe(409);
      expect(second.body.success).toBe(false);
      expect(second.body.error.code).toBe('CONFLICT');
    });

    it('handles concurrent duplicate registrations safely without 500 errors', async () => {
      const email = uniqueEmail('concurrent');

      const [resA, resB] = await Promise.all([
        request(app).post('/api/v1/auth/register').send({
          name: 'Concurrent A',
          email,
          password: TEST_PASSWORD,
        }),
        request(app).post('/api/v1/auth/register').send({
          name: 'Concurrent B',
          email,
          password: TEST_PASSWORD,
        }),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);
    });
  });

  describe('POST /api/v1/auth/login', () => {
    it('logs in with valid credentials, returns HS256 JWT with sub, and omits password_hash', async () => {
      const email = uniqueEmail('login');
      const regRes = await request(app).post('/api/v1/auth/register').send({
        name: 'Login User',
        email,
        password: TEST_PASSWORD,
      });
      const userId = regRes.body.data.user.id as string;

      const res = await request(app).post('/api/v1/auth/login').send({
        email: `  ${email.toUpperCase()}  `,
        password: TEST_PASSWORD,
      });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.tokenType).toBe('Bearer');
      expect(typeof res.body.data.accessToken).toBe('string');
      assertNoPasswordHash(res.body.data.user);

      const decoded = jwt.verify(
        res.body.data.accessToken as string,
        process.env.JWT_SECRET as string,
        { algorithms: ['HS256'] },
      ) as jwt.JwtPayload;
      expect(decoded.sub).toBe(userId);
    });

    it('returns identical generic 401 error for incorrect password and unknown email', async () => {
      const email = uniqueEmail('invalid-login');
      await request(app).post('/api/v1/auth/register').send({
        name: 'Valid User',
        email,
        password: TEST_PASSWORD,
      });

      const wrongPasswordRes = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email,
          password: 'WrongPassword999',
        });

      const unknownEmailRes = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: uniqueEmail('unknown'),
          password: TEST_PASSWORD,
        });

      expect(wrongPasswordRes.status).toBe(401);
      expect(unknownEmailRes.status).toBe(401);
      expect(wrongPasswordRes.body.error.message).toBe(
        unknownEmailRes.body.error.message,
      );
      expect(wrongPasswordRes.body.error.message).toBe(
        'Invalid email or password',
      );
    });

    it('rejects missing login credentials with 400', async () => {
      const res = await request(app).post('/api/v1/auth/login').send({
        email: uniqueEmail('missing-pw'),
      });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('BAD_REQUEST');
    });
  });

  describe('GET /api/v1/auth/me & authenticate middleware', () => {
    const createUserAndToken = async (label: string) => {
      const email = uniqueEmail(label);
      await request(app).post('/api/v1/auth/register').send({
        name: `User ${label}`,
        email,
        password: TEST_PASSWORD,
      });
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email,
        password: TEST_PASSWORD,
      });
      return {
        user: loginRes.body.data.user as { id: string; email: string; name: string },
        token: loginRes.body.data.accessToken as string,
      };
    };

    it('returns the authenticated user safely for a valid JWT', async () => {
      const { user, token } = await createUserAndToken('me-valid');

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.user.id).toBe(user.id);
      expect(res.body.data.user.email).toBe(user.email);
      assertNoPasswordHash(res.body.data.user);
    });

    it('rejects missing Authorization header with 401', async () => {
      const res = await request(app).get('/api/v1/auth/me');

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('rejects malformed Bearer tokens with 401', async () => {
      for (const header of ['Bearer', 'Basic abc123', 'Bearer not.a.jwt']) {
        const res = await request(app)
          .get('/api/v1/auth/me')
          .set('Authorization', header);

        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('UNAUTHORIZED');
      }
    });

    it('rejects JWT signed with wrong secret', async () => {
      const { user } = await createUserAndToken('wrong-sig');
      const badToken = jwt.sign(
        {},
        'wrong-secret-key-also-at-least-32-characters',
        { algorithm: 'HS256', subject: user.id, expiresIn: '1h' },
      );

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${badToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('rejects JWT signed with unexpected algorithm (HS512 / none)', async () => {
      const { user } = await createUserAndToken('wrong-alg');
      const hs512Token = jwt.sign({}, process.env.JWT_SECRET as string, {
        algorithm: 'HS512',
        subject: user.id,
        expiresIn: '1h',
      });
      const noneHeader = Buffer.from(
        JSON.stringify({ alg: 'none', typ: 'JWT' }),
      ).toString('base64url');
      const nonePayload = Buffer.from(
        JSON.stringify({ sub: user.id }),
      ).toString('base64url');
      const noneToken = `${noneHeader}.${nonePayload}.`;

      for (const token of [hs512Token, noneToken]) {
        const res = await request(app)
          .get('/api/v1/auth/me')
          .set('Authorization', `Bearer ${token}`);

        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('UNAUTHORIZED');
      }
    });

    it('rejects an expired JWT with 401', async () => {
      const { user } = await createUserAndToken('expired');
      const expiredToken = jwt.sign({}, process.env.JWT_SECRET as string, {
        algorithm: 'HS256',
        subject: user.id,
        expiresIn: -10,
      });

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${expiredToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('rejects a JWT missing subject or with non-UUID subject', async () => {
      const missingSubToken = jwt.sign({}, process.env.JWT_SECRET as string, {
        algorithm: 'HS256',
        expiresIn: '1h',
      });
      const nonUuidSubToken = jwt.sign({}, process.env.JWT_SECRET as string, {
        algorithm: 'HS256',
        subject: 'not-a-uuid',
        expiresIn: '1h',
      });

      for (const token of [missingSubToken, nonUuidSubToken]) {
        const res = await request(app)
          .get('/api/v1/auth/me')
          .set('Authorization', `Bearer ${token}`);

        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('UNAUTHORIZED');
      }
    });

    it('rejects a valid JWT if the user was deleted from PostgreSQL', async () => {
      const { user, token } = await createUserAndToken('deleted-user');
      await User.destroy({ where: { id: user.id } });

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('cannot impersonate another user via query or body userId', async () => {
      const userA = await createUserAndToken('impersonate-a');
      const userB = await createUserAndToken('impersonate-b');

      const res = await request(app)
        .get(`/api/v1/auth/me?userId=${userB.user.id}`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ userId: userB.user.id, senderId: userB.user.id });

      expect(res.status).toBe(200);
      expect(res.body.data.user.id).toBe(userA.user.id);
      expect(res.body.data.user.id).not.toBe(userB.user.id);
    });
  });

  describe('Existing routes & error handling regression', () => {
    it('preserves GET /health returning 200', async () => {
      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('preserves 404 handling for unknown routes', async () => {
      const res = await request(app).get('/api/v1/auth/non-existent');
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });
  });
});

