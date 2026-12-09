process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-key-with-at-least-32-chars';
process.env.JWT_EXPIRES_IN = '1h';
process.env.RATE_LIMIT_MAX = '1000';

import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import { Op } from 'sequelize';
import request from 'supertest';

// In-memory Firestore mock store keyed by exact Firestore path: chats/{chatId}/messages/{messageId}
interface MockStoredMessage {
  id: string;
  path: string;
  senderId: string;
  text: string;
  createdAt: Timestamp;
  updatedAt: Timestamp | null;
  deletedAt: Timestamp | null;
}

const mockFirestoreStore = new Map<string, MockStoredMessage>();
let mockSeq = 0;
let failNextWriteError: Error | null = null;
let failNextReadError: Error | null = null;

const resetMockFirestore = (): void => {
  mockFirestoreStore.clear();
  mockSeq = 0;
  failNextWriteError = null;
  failNextReadError = null;
};

const seedMockMessage = (
  chatId: string,
  messageId: string,
  data: {
    senderId: string;
    text: string;
    createdAt: Timestamp;
    updatedAt?: Timestamp | null;
    deletedAt?: Timestamp | null;
  },
): void => {
  const path = `chats/${chatId}/messages/${messageId}`;
  mockFirestoreStore.set(path, {
    id: messageId,
    path,
    senderId: data.senderId,
    text: data.text,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt ?? null,
    deletedAt: data.deletedAt ?? null,
  });
};

const makeDocSnapshot = (entry: MockStoredMessage | undefined) => ({
  exists: Boolean(entry),
  id: entry?.id ?? '',
  data: () =>
    entry
      ? {
          senderId: entry.senderId,
          text: entry.text,
          createdAt: entry.createdAt,
          updatedAt: entry.updatedAt,
          deletedAt: entry.deletedAt,
        }
      : undefined,
});

const buildMockQuery = (
  chatId: string,
  orderBys: Array<{ field: string | FieldPath; direction: 'asc' | 'desc' }> = [],
  startAfterSnapshot?: { id: string; data: () => { createdAt: Timestamp } | undefined },
  limitCount?: number,
) => ({
  orderBy(field: string | FieldPath, direction: 'asc' | 'desc' = 'asc') {
    return buildMockQuery(
      chatId,
      [...orderBys, { field, direction }],
      startAfterSnapshot,
      limitCount,
    );
  },
  startAfter(snapshot: { id: string; data: () => { createdAt: Timestamp } | undefined }) {
    return buildMockQuery(chatId, orderBys, snapshot, limitCount);
  },
  limit(n: number) {
    return buildMockQuery(chatId, orderBys, startAfterSnapshot, n);
  },
  async get() {
    if (failNextReadError) {
      const err = failNextReadError;
      failNextReadError = null;
      throw err;
    }

    const prefix = `chats/${chatId}/messages/`;
    const items = Array.from(mockFirestoreStore.values()).filter((item) =>
      item.path.startsWith(prefix),
    );

    const compareDocs = (a: MockStoredMessage, b: MockStoredMessage): number => {
      for (const clause of orderBys) {
        const dir = clause.direction === 'desc' ? -1 : 1;
        if (clause.field === 'createdAt') {
          const diff = a.createdAt.toMillis() - b.createdAt.toMillis();
          if (diff !== 0) {
            return diff * dir;
          }
        } else {
          // Document ID deterministic ordinal tie-breaker
          const cmp = Buffer.compare(
            Buffer.from(a.id, 'utf8'),
            Buffer.from(b.id, 'utf8'),
          );
          if (cmp !== 0) {
            return cmp * dir;
          }
        }
      }
      return 0;
    };

    const sorted = [...items].sort(compareDocs);

    let filtered = sorted;
    if (startAfterSnapshot) {
      const cursorData = startAfterSnapshot.data();
      const cursorEntry: MockStoredMessage = {
        id: startAfterSnapshot.id,
        path: `${prefix}${startAfterSnapshot.id}`,
        senderId: '',
        text: '',
        createdAt: cursorData ? cursorData.createdAt : Timestamp.fromMillis(0),
        updatedAt: null,
        deletedAt: null,
      };
      filtered = sorted.filter((item) => compareDocs(item, cursorEntry) > 0);
    }

    const sliced =
      typeof limitCount === 'number' ? filtered.slice(0, limitCount) : filtered;

    return {
      docs: sliced.map((entry) => makeDocSnapshot(entry)),
    };
  },
});

jest.mock('../src/integrations/firestore', () => {
  const actual = jest.requireActual('../src/integrations/firestore');
  return {
    ...actual,
    getMessagesCollection: (chatId: string) => {
      const basePath = actual.getMessagesCollectionPath(chatId);
      return {
        doc: (explicitId?: string) => {
          mockSeq += 1;
          const id =
            explicitId ?? `msg_${String(mockSeq).padStart(6, '0')}`;
          const path = `${basePath}/${id}`;
          return {
            id,
            path,
            async set(data: {
              senderId: string;
              text: string;
              createdAt: unknown;
              updatedAt: Timestamp | null;
              deletedAt: Timestamp | null;
            }) {
              if (failNextWriteError) {
                const err = failNextWriteError;
                failNextWriteError = null;
                throw err;
              }
              const writeTime = Timestamp.fromMillis(1_700_000_000_000 + mockSeq * 1000);
              const resolvedCreatedAt =
                data.createdAt instanceof Timestamp ? data.createdAt : writeTime;
              mockFirestoreStore.set(path, {
                id,
                path,
                senderId: data.senderId,
                text: data.text,
                createdAt: resolvedCreatedAt,
                updatedAt: data.updatedAt ?? null,
                deletedAt: data.deletedAt ?? null,
              });
              return { writeTime };
            },
            async get() {
              if (failNextReadError) {
                const err = failNextReadError;
                failNextReadError = null;
                throw err;
              }
              return makeDocSnapshot(mockFirestoreStore.get(path));
            },
          };
        },
        orderBy: (field: string | FieldPath, direction: 'asc' | 'desc' = 'asc') =>
          buildMockQuery(chatId, [{ field, direction }]),
      };
    },
    getMessageDoc: (chatId: string, messageId: string) => {
      const path = actual.getMessageDocPath(chatId, messageId);
      return {
        id: messageId,
        path,
        async get() {
          if (failNextReadError) {
            const err = failNextReadError;
            failNextReadError = null;
            throw err;
          }
          return makeDocSnapshot(mockFirestoreStore.get(path));
        },
      };
    },
  };
});

import app from '../src/app';
import {
  Chat,
  ChatMember,
  User,
  initDatabase,
  sequelize,
} from '../src/database';

const TEST_EMAIL_PREFIX = 'msg-test-';
const TEST_PASSWORD = 'StrongPassword123';

const uniqueEmail = (label: string): string =>
  `${TEST_EMAIL_PREFIX}${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

describe('Phase 8: Message APIs & Firestore Pagination', () => {
  const createdChatIds = new Set<string>();

  const createTestUserAndLogin = async (label: string) => {
    const email = uniqueEmail(label);
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: `Msg ${label}`,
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

  const createChatBetween = async (tokenA: string, userIdB: string) => {
    const res = await request(app)
      .post('/api/v1/chat/create')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ recipientId: userIdB });
    expect(res.status).toBe(201);
    const chatId = res.body.data.chat.id as string;
    createdChatIds.add(chatId);
    return chatId;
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
    resetMockFirestore();
    await cleanupTestData();
  });

  afterAll(async () => {
    resetMockFirestore();
    await cleanupTestData();
    await sequelize.close();
  });

  describe('POST /api/v1/chat/:chatId/message/send', () => {
    it('stores a valid message in Firestore at chats/{chatId}/messages/{messageId} and returns ISO createdAt', async () => {
      const userA = await createTestUserAndLogin('send-a');
      const userB = await createTestUserAndLogin('send-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      const res = await request(app)
        .post(`/api/v1/chat/${chatId}/message/send`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ text: '  Hello, how are you?  ' });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);

      const msg = res.body.data.message;
      expect(typeof msg.id).toBe('string');
      expect(msg.chatId).toBe(chatId);
      expect(msg.senderId).toBe(userA.user.id);
      expect(msg.text).toBe('Hello, how are you?');
      expect(typeof msg.createdAt).toBe('string');
      expect(Number.isNaN(Date.parse(msg.createdAt))).toBe(false);
      expect(msg.updatedAt).toBeNull();
      expect(msg.deletedAt).toBeNull();

      const stored = mockFirestoreStore.get(
        `chats/${chatId}/messages/${msg.id as string}`,
      );
      expect(stored).toBeDefined();
      expect(stored?.senderId).toBe(userA.user.id);
      expect(stored?.text).toBe('Hello, how are you?');
      expect(stored?.createdAt).toBeInstanceOf(Timestamp);
      expect(stored?.updatedAt).toBeNull();
      expect(stored?.deletedAt).toBeNull();

      const tables = await sequelize.getQueryInterface().showAllTables();
      expect(tables).not.toContain('messages');
    });

    it('ignores client-supplied senderId and uses req.user.id', async () => {
      const userA = await createTestUserAndLogin('spoof-a');
      const userB = await createTestUserAndLogin('spoof-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      const res = await request(app)
        .post(`/api/v1/chat/${chatId}/message/send`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ text: 'Authentic sender', senderId: userB.user.id });

      expect(res.status).toBe(201);
      expect(res.body.data.message.senderId).toBe(userA.user.id);

      const stored = mockFirestoreStore.get(
        `chats/${chatId}/messages/${res.body.data.message.id as string}`,
      );
      expect(stored?.senderId).toBe(userA.user.id);
    });

    it('rejects empty, whitespace-only, missing, or oversized (>5000) text with 400', async () => {
      const userA = await createTestUserAndLogin('val-a');
      const userB = await createTestUserAndLogin('val-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      for (const body of [
        {},
        { text: '' },
        { text: '    ' },
        { text: 'a'.repeat(5001) },
      ]) {
        const res = await request(app)
          .post(`/api/v1/chat/${chatId}/message/send`)
          .set('Authorization', `Bearer ${userA.token}`)
          .send(body);

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('BAD_REQUEST');
      }
      expect(mockFirestoreStore.size).toBe(0);
    });

    it('rejects invalid chatId with 400 and missing JWT with 401', async () => {
      const userA = await createTestUserAndLogin('auth-send');

      const badChatRes = await request(app)
        .post('/api/v1/chat/not-a-uuid/message/send')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ text: 'Hello' });
      expect(badChatRes.status).toBe(400);

      const unauthRes = await request(app)
        .post('/api/v1/chat/00000000-0000-4000-8000-000000000000/message/send')
        .send({ text: 'Hello' });
      expect(unauthRes.status).toBe(401);
    });

    it('returns 404 for nonexistent chat and 403 for non-member', async () => {
      const userA = await createTestUserAndLogin('perm-a');
      const userB = await createTestUserAndLogin('perm-b');
      const outsider = await createTestUserAndLogin('perm-out');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      const notFoundRes = await request(app)
        .post('/api/v1/chat/00000000-0000-4000-8000-000000000000/message/send')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ text: 'Hello' });
      expect(notFoundRes.status).toBe(404);
      expect(notFoundRes.body.error.code).toBe('NOT_FOUND');

      const forbiddenRes = await request(app)
        .post(`/api/v1/chat/${chatId}/message/send`)
        .set('Authorization', `Bearer ${outsider.token}`)
        .send({ text: 'Intruder' });
      expect(forbiddenRes.status).toBe(403);
      expect(forbiddenRes.body.error.code).toBe('FORBIDDEN');
    });

    it('returns safe 500 error when Firestore write fails', async () => {
      const userA = await createTestUserAndLogin('fw-a');
      const userB = await createTestUserAndLogin('fw-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      failNextWriteError = new Error('DEADLINE_EXCEEDED: internal gRPC secret endpoint');

      const res = await request(app)
        .post(`/api/v1/chat/${chatId}/message/send`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ text: 'Hello' });

      expect(res.status).toBe(500);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
      expect(res.body.error.message).not.toContain('gRPC');
      expect(mockFirestoreStore.size).toBe(0);
    });
  });

  describe('GET /api/v1/chat/:chatId/messages', () => {
    it('returns empty array and pagination metadata when chat has no messages', async () => {
      const userA = await createTestUserAndLogin('get-empty-a');
      const userB = await createTestUserAndLogin('get-empty-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      const res = await request(app)
        .get(`/api/v1/chat/${chatId}/messages`)
        .set('Authorization', `Bearer ${userA.token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.messages).toEqual([]);
      expect(res.body.data.pagination).toEqual({
        limit: 20,
        nextCursor: null,
        hasMore: false,
      });
    });

    it('paginates with cursor in chronological ascending order within each page', async () => {
      const userA = await createTestUserAndLogin('page-a');
      const userB = await createTestUserAndLogin('page-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      const sentIds: string[] = [];
      for (let i = 1; i <= 5; i += 1) {
        const sender = i % 2 === 1 ? userA : userB;
        const sendRes = await request(app)
          .post(`/api/v1/chat/${chatId}/message/send`)
          .set('Authorization', `Bearer ${sender.token}`)
          .send({ text: `Message ${i}` });
        expect(sendRes.status).toBe(201);
        sentIds.push(sendRes.body.data.message.id as string);
      }

      // Page 1: limit=2 -> newest 2 messages [Message 4, Message 5], nextCursor = Message 4
      const page1 = await request(app)
        .get(`/api/v1/chat/${chatId}/messages?limit=2`)
        .set('Authorization', `Bearer ${userA.token}`);

      expect(page1.status).toBe(200);
      expect(page1.body.data.messages.map((m: { text: string }) => m.text)).toEqual([
        'Message 4',
        'Message 5',
      ]);
      expect(page1.body.data.pagination).toEqual({
        limit: 2,
        nextCursor: sentIds[3],
        hasMore: true,
      });

      // Page 2: older 2 messages [Message 2, Message 3], nextCursor = Message 2
      const page2 = await request(app)
        .get(
          `/api/v1/chat/${chatId}/messages?limit=2&cursor=${page1.body.data.pagination.nextCursor as string}`,
        )
        .set('Authorization', `Bearer ${userB.token}`);

      expect(page2.status).toBe(200);
      expect(page2.body.data.messages.map((m: { text: string }) => m.text)).toEqual([
        'Message 2',
        'Message 3',
      ]);
      expect(page2.body.data.pagination).toEqual({
        limit: 2,
        nextCursor: sentIds[1],
        hasMore: true,
      });

      // Page 3: final oldest message [Message 1], nextCursor = null, hasMore = false
      const page3 = await request(app)
        .get(
          `/api/v1/chat/${chatId}/messages?limit=2&cursor=${page2.body.data.pagination.nextCursor as string}`,
        )
        .set('Authorization', `Bearer ${userA.token}`);

      expect(page3.status).toBe(200);
      expect(page3.body.data.messages.map((m: { text: string }) => m.text)).toEqual([
        'Message 1',
      ]);
      expect(page3.body.data.pagination).toEqual({
        limit: 2,
        nextCursor: null,
        hasMore: false,
      });
    });

    it('handles identical timestamp ties deterministically using document ID ordering', async () => {
      const userA = await createTestUserAndLogin('tie-a');
      const userB = await createTestUserAndLogin('tie-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      const tiedTs = Timestamp.fromMillis(1_700_000_050_000);
      seedMockMessage(chatId, 'msg_a', {
        senderId: userA.user.id,
        text: 'Tie A',
        createdAt: tiedTs,
      });
      seedMockMessage(chatId, 'msg_b', {
        senderId: userB.user.id,
        text: 'Tie B',
        createdAt: tiedTs,
      });
      seedMockMessage(chatId, 'msg_c', {
        senderId: userA.user.id,
        text: 'Tie C',
        createdAt: tiedTs,
      });

      // Descending by (createdAt, id): msg_c, msg_b, msg_a
      const page1 = await request(app)
        .get(`/api/v1/chat/${chatId}/messages?limit=2`)
        .set('Authorization', `Bearer ${userA.token}`);

      expect(page1.status).toBe(200);
      expect(page1.body.data.messages.map((m: { id: string }) => m.id)).toEqual([
        'msg_b',
        'msg_c',
      ]);
      expect(page1.body.data.pagination.nextCursor).toBe('msg_b');

      const page2 = await request(app)
        .get(`/api/v1/chat/${chatId}/messages?limit=2&cursor=msg_b`)
        .set('Authorization', `Bearer ${userA.token}`);

      expect(page2.status).toBe(200);
      expect(page2.body.data.messages.map((m: { id: string }) => m.id)).toEqual([
        'msg_a',
      ]);
      expect(page2.body.data.pagination).toEqual({
        limit: 2,
        nextCursor: null,
        hasMore: false,
      });
    });

    it('rejects invalid limit (>100, <=0, non-integer) and invalid/missing cursor with 400', async () => {
      const userA = await createTestUserAndLogin('qval-a');
      const userB = await createTestUserAndLogin('qval-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      for (const query of [
        'limit=101',
        'limit=0',
        'limit=-5',
        'limit=1.5',
        'limit=abc',
        'cursor=',
        'cursor=bad/slash',
        `cursor=${'x'.repeat(129)}`,
        'cursor=nonexistent-doc-id',
      ]) {
        const res = await request(app)
          .get(`/api/v1/chat/${chatId}/messages?${query}`)
          .set('Authorization', `Bearer ${userA.token}`);

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('BAD_REQUEST');
      }
    });

    it('rejects unauthenticated (401), nonexistent chat (404), and non-member (403)', async () => {
      const userA = await createTestUserAndLogin('mperm-a');
      const userB = await createTestUserAndLogin('mperm-b');
      const outsider = await createTestUserAndLogin('mperm-out');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      const unauth = await request(app).get(`/api/v1/chat/${chatId}/messages`);
      expect(unauth.status).toBe(401);

      const notFound = await request(app)
        .get('/api/v1/chat/00000000-0000-4000-8000-000000000000/messages')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(notFound.status).toBe(404);

      const forbidden = await request(app)
        .get(`/api/v1/chat/${chatId}/messages`)
        .set('Authorization', `Bearer ${outsider.token}`);
      expect(forbidden.status).toBe(403);
    });

    it('returns safe 500 error when Firestore read fails', async () => {
      const userA = await createTestUserAndLogin('fr-a');
      const userB = await createTestUserAndLogin('fr-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      failNextReadError = new Error('UNAVAILABLE: Firestore internal backend error');

      const res = await request(app)
        .get(`/api/v1/chat/${chatId}/messages`)
        .set('Authorization', `Bearer ${userA.token}`);

      expect(res.status).toBe(500);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
      expect(res.body.error.message).not.toContain('Firestore internal');
    });
  });
});

