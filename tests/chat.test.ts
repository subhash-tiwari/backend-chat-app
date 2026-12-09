process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-key-with-at-least-32-chars';
process.env.JWT_EXPIRES_IN = '1h';
process.env.RATE_LIMIT_MAX = '1000';

import { Op } from 'sequelize';
import request from 'supertest';
import app from '../src/app';
import {
  Chat,
  ChatMember,
  User,
  initDatabase,
  sequelize,
} from '../src/database';
import { createOrGetDirectChat } from '../src/modules/chat/chat.service';

const TEST_EMAIL_PREFIX = 'chat-test-';
const TEST_PASSWORD = 'StrongPassword123';

const uniqueEmail = (label: string): string =>
  `${TEST_EMAIL_PREFIX}${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

const assertSafeChat = (chat: Record<string, unknown>): void => {
  expect(chat).toHaveProperty('id');
  expect(chat).toHaveProperty('type', 'direct');
  expect(chat).toHaveProperty('createdAt');
  expect(chat).not.toHaveProperty('directKey');
  expect(chat).not.toHaveProperty('direct_key');
  expect(Array.isArray(chat.members)).toBe(true);

  for (const member of chat.members as Array<Record<string, unknown>>) {
    expect(member).toHaveProperty('id');
    expect(member).toHaveProperty('name');
    expect(member).toHaveProperty('email');
    expect(member).not.toHaveProperty('passwordHash');
    expect(member).not.toHaveProperty('password_hash');
    expect(member).not.toHaveProperty('password');
  }
};

describe('Phase 7: Direct Chat APIs', () => {
  const createdChatIds = new Set<string>();

  const createTestUserAndLogin = async (label: string) => {
    const email = uniqueEmail(label);
    const registerRes = await request(app).post('/api/v1/auth/register').send({
      name: `Chat ${label}`,
      email,
      password: TEST_PASSWORD,
    });
    expect(registerRes.status).toBe(201);

    const loginRes = await request(app).post('/api/v1/auth/login').send({
      email,
      password: TEST_PASSWORD,
    });
    expect(loginRes.status).toBe(200);

    return {
      user: loginRes.body.data.user as {
        id: string;
        name: string;
        email: string;
      },
      token: loginRes.body.data.accessToken as string,
    };
  };

  const cleanupTestData = async (): Promise<void> => {
    const testUsers = await User.findAll({
      where: {
        email: {
          [Op.like]: `${TEST_EMAIL_PREFIX}%@example.com`,
        },
      },
      attributes: ['id'],
    });
    const testUserIds = testUsers.map((u) => u.id);

    if (testUserIds.length > 0) {
      const memberships = await ChatMember.findAll({
        where: { userId: { [Op.in]: testUserIds } },
        attributes: ['chatId'],
      });
      for (const m of memberships) {
        createdChatIds.add(m.chatId);
      }
    }

    if (createdChatIds.size > 0) {
      await Chat.destroy({
        where: { id: { [Op.in]: Array.from(createdChatIds) } },
      });
      createdChatIds.clear();
    }

    if (testUserIds.length > 0) {
      await User.destroy({
        where: { id: { [Op.in]: testUserIds } },
      });
    }
  };

  beforeAll(async () => {
    await sequelize.authenticate();
    initDatabase();
  });

  afterEach(async () => {
    await cleanupTestData();
  });

  afterAll(async () => {
    await cleanupTestData();
    await sequelize.close();
  });

  describe('POST /api/v1/chat/create', () => {
    it('creates a new direct chat (201, created: true) and inserts both chat_members', async () => {
      const userA = await createTestUserAndLogin('create-a');
      const userB = await createTestUserAndLogin('create-b');

      const res = await request(app)
        .post('/api/v1/chat/create')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ recipientId: userB.user.id });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.created).toBe(true);
      assertSafeChat(res.body.data.chat);

      const chatId = res.body.data.chat.id as string;
      createdChatIds.add(chatId);

      const memberIds = (
        res.body.data.chat.members as Array<{ id: string }>
      ).map((m) => m.id);
      expect(memberIds.sort()).toEqual([userA.user.id, userB.user.id].sort());

      const dbMembers = await ChatMember.findAll({ where: { chatId } });
      expect(dbMembers).toHaveLength(2);
    });

    it('returns existing direct chat (200, created: false) for repeated and reverse-order requests', async () => {
      const userA = await createTestUserAndLogin('dup-a');
      const userB = await createTestUserAndLogin('dup-b');

      const firstRes = await request(app)
        .post('/api/v1/chat/create')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ recipientId: userB.user.id });

      expect(firstRes.status).toBe(201);
      expect(firstRes.body.data.created).toBe(true);
      const chatId = firstRes.body.data.chat.id as string;
      createdChatIds.add(chatId);

      const sameOrderRes = await request(app)
        .post('/api/v1/chat/create')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ recipientId: userB.user.id });

      expect(sameOrderRes.status).toBe(200);
      expect(sameOrderRes.body.data.created).toBe(false);
      expect(sameOrderRes.body.data.chat.id).toBe(chatId);

      const reverseOrderRes = await request(app)
        .post('/api/v1/chat/create')
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ recipientId: userA.user.id });

      expect(reverseOrderRes.status).toBe(200);
      expect(reverseOrderRes.body.data.created).toBe(false);
      expect(reverseOrderRes.body.data.chat.id).toBe(chatId);
      assertSafeChat(reverseOrderRes.body.data.chat);

      const expectedKey = [userA.user.id, userB.user.id].sort().join('_');
      const chatCount = await Chat.count({ where: { directKey: expectedKey } });
      expect(chatCount).toBe(1);
    });

    it('handles concurrent duplicate creation safely without duplicate chats or 500s', async () => {
      const userA = await createTestUserAndLogin('conc-a');
      const userB = await createTestUserAndLogin('conc-b');

      const [resA, resB] = await Promise.all([
        request(app)
          .post('/api/v1/chat/create')
          .set('Authorization', `Bearer ${userA.token}`)
          .send({ recipientId: userB.user.id }),
        request(app)
          .post('/api/v1/chat/create')
          .set('Authorization', `Bearer ${userB.token}`)
          .send({ recipientId: userA.user.id }),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 201]);

      const createdFlags = [
        resA.body.data.created,
        resB.body.data.created,
      ].sort();
      expect(createdFlags).toEqual([false, true]);

      expect(resA.body.data.chat.id).toBe(resB.body.data.chat.id);
      const chatId = resA.body.data.chat.id as string;
      createdChatIds.add(chatId);

      assertSafeChat(resA.body.data.chat);
      assertSafeChat(resB.body.data.chat);

      const expectedKey = [userA.user.id, userB.user.id].sort().join('_');
      expect(await Chat.count({ where: { directKey: expectedKey } })).toBe(1);
      expect(await ChatMember.count({ where: { chatId } })).toBe(2);
    });

    it('rolls back the Chat insert if ChatMember creation fails inside the transaction', async () => {
      const userA = await createTestUserAndLogin('tx-a');
      const userB = await createTestUserAndLogin('tx-b');
      const expectedKey = [userA.user.id, userB.user.id].sort().join('_');

      const bulkCreateSpy = jest
        .spyOn(ChatMember, 'bulkCreate')
        .mockRejectedValueOnce(new Error('Simulated membership write failure'));

      await expect(
        createOrGetDirectChat(userA.user.id, userB.user.id),
      ).rejects.toThrow('Unable to create direct chat');

      bulkCreateSpy.mockRestore();

      const orphanedChat = await Chat.findOne({
        where: { directKey: expectedKey },
      });
      expect(orphanedChat).toBeNull();
    });

    it('rejects self-chat with 400', async () => {
      const userA = await createTestUserAndLogin('self');

      const res = await request(app)
        .post('/api/v1/chat/create')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ recipientId: userA.user.id });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('BAD_REQUEST');
    });

    it('rejects missing or invalid recipientId with 400', async () => {
      const userA = await createTestUserAndLogin('bad-recipient');

      const missingRes = await request(app)
        .post('/api/v1/chat/create')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({});
      expect(missingRes.status).toBe(400);
      expect(missingRes.body.error.code).toBe('BAD_REQUEST');

      const invalidUuidRes = await request(app)
        .post('/api/v1/chat/create')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ recipientId: 'not-a-valid-uuid' });
      expect(invalidUuidRes.status).toBe(400);
      expect(invalidUuidRes.body.error.code).toBe('BAD_REQUEST');
    });

    it('rejects nonexistent recipientId with 404', async () => {
      const userA = await createTestUserAndLogin('missing-user');

      const res = await request(app)
        .post('/api/v1/chat/create')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ recipientId: '00000000-0000-4000-8000-000000000000' });

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('rejects missing or invalid JWT with 401', async () => {
      const missingRes = await request(app)
        .post('/api/v1/chat/create')
        .send({ recipientId: '00000000-0000-4000-8000-000000000000' });
      expect(missingRes.status).toBe(401);

      const invalidRes = await request(app)
        .post('/api/v1/chat/create')
        .set('Authorization', 'Bearer invalid.jwt.token')
        .send({ recipientId: '00000000-0000-4000-8000-000000000000' });
      expect(invalidRes.status).toBe(401);
    });
  });

  describe('GET /api/v1/user/:userId/chats', () => {
    it('returns an empty array when the user has no chats', async () => {
      const userA = await createTestUserAndLogin('empty-chats');

      const res = await request(app)
        .get(`/api/v1/user/${userA.user.id}/chats`)
        .set('Authorization', `Bearer ${userA.token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.chats).toEqual([]);
    });

    it('returns only chats belonging to the authenticated user with safe members', async () => {
      const userA = await createTestUserAndLogin('list-a');
      const userB = await createTestUserAndLogin('list-b');
      const userC = await createTestUserAndLogin('list-c');

      const chatAB = await request(app)
        .post('/api/v1/chat/create')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ recipientId: userB.user.id });
      const chatBC = await request(app)
        .post('/api/v1/chat/create')
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ recipientId: userC.user.id });

      const chatABId = chatAB.body.data.chat.id as string;
      const chatBCId = chatBC.body.data.chat.id as string;
      createdChatIds.add(chatABId);
      createdChatIds.add(chatBCId);

      const listARes = await request(app)
        .get(`/api/v1/user/${userA.user.id}/chats`)
        .set('Authorization', `Bearer ${userA.token}`);

      expect(listARes.status).toBe(200);
      expect(listARes.body.data.chats).toHaveLength(1);
      expect(listARes.body.data.chats[0].id).toBe(chatABId);
      assertSafeChat(listARes.body.data.chats[0]);

      const listBRes = await request(app)
        .get(`/api/v1/user/${userB.user.id}/chats`)
        .set('Authorization', `Bearer ${userB.token}`);

      expect(listBRes.status).toBe(200);
      expect(listBRes.body.data.chats).toHaveLength(2);
      const bChatIds = (
        listBRes.body.data.chats as Array<{ id: string }>
      ).map((c) => c.id);
      expect(bChatIds).toEqual([chatBCId, chatABId]);
      for (const chat of listBRes.body.data.chats) {
        assertSafeChat(chat);
      }
    });

    it('rejects accessing another user\'s chat list with 403', async () => {
      const userA = await createTestUserAndLogin('forbid-a');
      const userB = await createTestUserAndLogin('forbid-b');

      const res = await request(app)
        .get(`/api/v1/user/${userB.user.id}/chats`)
        .set('Authorization', `Bearer ${userA.token}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('rejects invalid userId UUID with 400', async () => {
      const userA = await createTestUserAndLogin('bad-param');

      const res = await request(app)
        .get('/api/v1/user/not-a-uuid/chats')
        .set('Authorization', `Bearer ${userA.token}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('BAD_REQUEST');
    });

    it('rejects missing JWT with 401', async () => {
      const res = await request(app).get(
        '/api/v1/user/00000000-0000-4000-8000-000000000000/chats',
      );

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });
  });
});

