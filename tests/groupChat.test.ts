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
import { createGroupChat } from '../src/modules/chat/chat.service';

const TEST_EMAIL_PREFIX = 'grp-test-';
const TEST_PASSWORD = 'StrongPassword123';

const uniqueEmail = (label: string): string =>
  `${TEST_EMAIL_PREFIX}${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

describe('Phase 10: Group Chat & Member Management APIs', () => {
  const createdChatIds = new Set<string>();

  const createTestUserAndLogin = async (label: string) => {
    const email = uniqueEmail(label);
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: `Grp ${label}`,
      email,
      password: TEST_PASSWORD,
    });
    expect(reg.status).toBe(201);

    const login = await request(app).post('/api/v1/auth/login').send({
      email,
      password: TEST_PASSWORD,
    });
    expect(login.status).toBe(200);

    return {
      user: login.body.data.user as { id: string; name: string; email: string },
      token: login.body.data.accessToken as string,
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

  describe('POST /api/v1/chat/group/create', () => {
    it('creates a group chat, assigns admin to creator and member to others, and returns safe members', async () => {
      const creator = await createTestUserAndLogin('creator');
      const member1 = await createTestUserAndLogin('m1');
      const member2 = await createTestUserAndLogin('m2');

      const res = await request(app)
        .post('/api/v1/chat/group/create')
        .set('Authorization', `Bearer ${creator.token}`)
        .send({ memberIds: [member1.user.id, member2.user.id] });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);

      const chat = res.body.data.chat;
      createdChatIds.add(chat.id as string);
      expect(chat.type).toBe('group');
      expect(chat).not.toHaveProperty('directKey');
      expect(chat.members).toHaveLength(3);

      const roleByUserId = new Map<string, string>(
        (chat.members as Array<{ id: string; role: string }>).map((m) => [
          m.id,
          m.role,
        ]),
      );
      expect(roleByUserId.get(creator.user.id)).toBe('admin');
      expect(roleByUserId.get(member1.user.id)).toBe('member');
      expect(roleByUserId.get(member2.user.id)).toBe('member');

      for (const m of chat.members as Array<Record<string, unknown>>) {
        expect(m).not.toHaveProperty('passwordHash');
        expect(m).not.toHaveProperty('password_hash');
      }
    });

    it('rejects unauthenticated requests (401), invalid UUIDs (400), fewer than 2 members (400), duplicate IDs (400), and creator ID in memberIds (400)', async () => {
      const creator = await createTestUserAndLogin('val-c');
      const m1 = await createTestUserAndLogin('val-m1');
      const m2 = await createTestUserAndLogin('val-m2');

      const unauth = await request(app)
        .post('/api/v1/chat/group/create')
        .send({ memberIds: [m1.user.id, m2.user.id] });
      expect(unauth.status).toBe(401);

      for (const payload of [
        {},
        { memberIds: [m1.user.id] },
        { memberIds: ['not-a-uuid', m1.user.id] },
        { memberIds: [m1.user.id, m1.user.id.toUpperCase()] },
        { memberIds: [creator.user.id, m1.user.id] },
      ]) {
        const res = await request(app)
          .post('/api/v1/chat/group/create')
          .set('Authorization', `Bearer ${creator.token}`)
          .send(payload);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('BAD_REQUEST');
      }
    });

    it('rejects missing users with 404', async () => {
      const creator = await createTestUserAndLogin('miss-c');
      const m1 = await createTestUserAndLogin('miss-m1');

      const res = await request(app)
        .post('/api/v1/chat/group/create')
        .set('Authorization', `Bearer ${creator.token}`)
        .send({
          memberIds: [
            m1.user.id,
            '00000000-0000-4000-8000-000000000000',
          ],
        });

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('rolls back Chat creation if ChatMember.bulkCreate fails inside the transaction', async () => {
      const creator = await createTestUserAndLogin('tx-c');
      const m1 = await createTestUserAndLogin('tx-m1');
      const m2 = await createTestUserAndLogin('tx-m2');

      let attemptedChatId: string | undefined;
      const spy = jest
        .spyOn(ChatMember, 'bulkCreate')
        .mockImplementationOnce(async (records) => {
          attemptedChatId = (records[0] as { chatId?: string } | undefined)?.chatId;
          throw new Error('Simulated group membership failure');
        });

      await expect(
        createGroupChat(creator.user.id, [m1.user.id, m2.user.id]),
      ).rejects.toThrow('Unable to create group chat');

      spy.mockRestore();

      expect(typeof attemptedChatId).toBe('string');
      expect(await Chat.findByPk(attemptedChatId)).toBeNull();
      expect(await ChatMember.count({ where: { chatId: attemptedChatId } })).toBe(0);
    });
  });

  describe('POST /api/v1/chat/:chatId/members & DELETE /api/v1/chat/:chatId/members/:userId', () => {
    it('allows group admin to add and remove a member, and blocks non-admins, duplicates, direct chats, and admin removal', async () => {
      const admin = await createTestUserAndLogin('adm');
      const m1 = await createTestUserAndLogin('gm1');
      const m2 = await createTestUserAndLogin('gm2');
      const m3 = await createTestUserAndLogin('gm3');
      const m4 = await createTestUserAndLogin('gm4');

      const createGroupRes = await request(app)
        .post('/api/v1/chat/group/create')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ memberIds: [m1.user.id, m2.user.id] });
      expect(createGroupRes.status).toBe(201);
      const groupId = createGroupRes.body.data.chat.id as string;
      createdChatIds.add(groupId);

      // Admin adds m3
      const addRes = await request(app)
        .post(`/api/v1/chat/${groupId}/members`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ userId: m3.user.id });
      expect(addRes.status).toBe(201);
      expect(addRes.body.data.member.id).toBe(m3.user.id);
      expect(addRes.body.data.member.role).toBe('member');
      expect(addRes.body.data.chat.members).toHaveLength(4);

      // Duplicate add rejected with 409
      const dupAddRes = await request(app)
        .post(`/api/v1/chat/${groupId}/members`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ userId: m3.user.id });
      expect(dupAddRes.status).toBe(409);
      expect(dupAddRes.body.error.code).toBe('CONFLICT');

      // Concurrent add for m4: one 201, one 409
      const [concA, concB] = await Promise.all([
        request(app)
          .post(`/api/v1/chat/${groupId}/members`)
          .set('Authorization', `Bearer ${admin.token}`)
          .send({ userId: m4.user.id }),
        request(app)
          .post(`/api/v1/chat/${groupId}/members`)
          .set('Authorization', `Bearer ${admin.token}`)
          .send({ userId: m4.user.id }),
      ]);
      expect([concA.status, concB.status].sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);

      // Non-admin cannot add or remove members
      const nonAdminAdd = await request(app)
        .post(`/api/v1/chat/${groupId}/members`)
        .set('Authorization', `Bearer ${m1.token}`)
        .send({ userId: m4.user.id });
      expect(nonAdminAdd.status).toBe(403);

      const nonAdminRemove = await request(app)
        .delete(`/api/v1/chat/${groupId}/members/${m2.user.id}`)
        .set('Authorization', `Bearer ${m1.token}`);
      expect(nonAdminRemove.status).toBe(403);

      // Creator/admin (last admin) cannot be removed
      const removeAdmin = await request(app)
        .delete(`/api/v1/chat/${groupId}/members/${admin.user.id}`)
        .set('Authorization', `Bearer ${admin.token}`);
      expect(removeAdmin.status).toBe(400);
      expect(removeAdmin.body.error.code).toBe('BAD_REQUEST');

      // Admin removes m3
      const removeMember = await request(app)
        .delete(`/api/v1/chat/${groupId}/members/${m3.user.id}`)
        .set('Authorization', `Bearer ${admin.token}`);
      expect(removeMember.status).toBe(200);
      expect(removeMember.body.data.removedUserId).toBe(m3.user.id);

      // Removing missing member returns 404
      const removeMissing = await request(app)
        .delete(`/api/v1/chat/${groupId}/members/${m3.user.id}`)
        .set('Authorization', `Bearer ${admin.token}`);
      expect(removeMissing.status).toBe(404);

      // Direct chat rejects group member add & remove with 400
      const directRes = await request(app)
        .post('/api/v1/chat/create')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ recipientId: m1.user.id });
      const directChatId = directRes.body.data.chat.id as string;
      createdChatIds.add(directChatId);

      const directAdd = await request(app)
        .post(`/api/v1/chat/${directChatId}/members`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ userId: m2.user.id });
      expect(directAdd.status).toBe(400);

      const directRemove = await request(app)
        .delete(`/api/v1/chat/${directChatId}/members/${m1.user.id}`)
        .set('Authorization', `Bearer ${admin.token}`);
      expect(directRemove.status).toBe(400);
    });

    it('rejects missing target user (404), missing chat (404), invalid UUIDs (400), and unauthenticated requests (401)', async () => {
      const admin = await createTestUserAndLogin('err-adm');
      const m1 = await createTestUserAndLogin('err-m1');
      const m2 = await createTestUserAndLogin('err-m2');

      const createGroupRes = await request(app)
        .post('/api/v1/chat/group/create')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ memberIds: [m1.user.id, m2.user.id] });
      const groupId = createGroupRes.body.data.chat.id as string;
      createdChatIds.add(groupId);

      const unauthAdd = await request(app)
        .post(`/api/v1/chat/${groupId}/members`)
        .send({ userId: m1.user.id });
      expect(unauthAdd.status).toBe(401);

      const badChatAdd = await request(app)
        .post('/api/v1/chat/not-a-uuid/members')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ userId: m1.user.id });
      expect(badChatAdd.status).toBe(400);

      const missingChat = await request(app)
        .post('/api/v1/chat/00000000-0000-4000-8000-000000000000/members')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ userId: m1.user.id });
      expect(missingChat.status).toBe(404);

      const missingUser = await request(app)
        .post(`/api/v1/chat/${groupId}/members`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ userId: '00000000-0000-4000-8000-000000000000' });
      expect(missingUser.status).toBe(404);

      const badRemoveParam = await request(app)
        .delete(`/api/v1/chat/${groupId}/members/not-a-uuid`)
        .set('Authorization', `Bearer ${admin.token}`);
      expect(badRemoveParam.status).toBe(400);
    });
  });
});

