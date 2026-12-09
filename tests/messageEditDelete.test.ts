process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-key-with-at-least-32-chars';
process.env.JWT_EXPIRES_IN = '1h';
process.env.RATE_LIMIT_MAX = '1000';

import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import { Op } from 'sequelize';
import request from 'supertest';

interface MockDocEntry {
  id: string;
  path: string;
  data: Record<string, unknown>;
}

const mockFirestoreStore = new Map<string, MockDocEntry>();
let mockSeq = 0;
let txQueue: Promise<unknown> = Promise.resolve();
let failNextFirestoreError: Error | null = null;

const nextServerTimestamp = (): Timestamp => {
  mockSeq += 1;
  return Timestamp.fromMillis(1_700_000_000_000 + mockSeq * 1000);
};

const resetMockFirestore = (): void => {
  mockFirestoreStore.clear();
  mockSeq = 0;
  txQueue = Promise.resolve();
  failNextFirestoreError = null;
};

const resolveWriteData = (
  raw: Record<string, unknown>,
  serverTs: Timestamp,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (
      v !== null &&
      typeof v === 'object' &&
      !(v instanceof Timestamp) &&
      !(v instanceof Date)
    ) {
      out[k] = serverTs;
    } else {
      out[k] = v;
    }
  }
  return out;
};

const makeDocSnapshot = (entry: MockDocEntry | undefined) => ({
  exists: Boolean(entry),
  id: entry?.id ?? '',
  data: () => (entry ? { ...entry.data } : undefined),
});

const makeDocRef = (id: string, docPath: string) => ({
  id,
  path: docPath,
  async set(data: Record<string, unknown>) {
    if (failNextFirestoreError) {
      const err = failNextFirestoreError;
      failNextFirestoreError = null;
      throw err;
    }
    const ts = nextServerTimestamp();
    mockFirestoreStore.set(docPath, {
      id,
      path: docPath,
      data: resolveWriteData(data, ts),
    });
    return { writeTime: ts };
  },
  async get() {
    if (failNextFirestoreError) {
      const err = failNextFirestoreError;
      failNextFirestoreError = null;
      throw err;
    }
    return makeDocSnapshot(mockFirestoreStore.get(docPath));
  },
});

const buildMockQuery = (
  chatId: string,
  orderBys: Array<{ field: string | FieldPath; direction: 'asc' | 'desc' }> = [],
  startAfterSnapshot?: { id: string; data: () => Record<string, unknown> | undefined },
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
  startAfter(snapshot: { id: string; data: () => Record<string, unknown> | undefined }) {
    return buildMockQuery(chatId, orderBys, snapshot, limitCount);
  },
  limit(n: number) {
    return buildMockQuery(chatId, orderBys, startAfterSnapshot, n);
  },
  async get() {
    if (failNextFirestoreError) {
      const err = failNextFirestoreError;
      failNextFirestoreError = null;
      throw err;
    }

    const prefix = `chats/${chatId}/messages/`;
    const items = Array.from(mockFirestoreStore.values()).filter((item) =>
      item.path.startsWith(prefix),
    );

    const compareDocs = (a: MockDocEntry, b: MockDocEntry): number => {
      for (const clause of orderBys) {
        const dir = clause.direction === 'desc' ? -1 : 1;
        if (clause.field === 'createdAt') {
          const aTs = a.data.createdAt as Timestamp;
          const bTs = b.data.createdAt as Timestamp;
          const diff = aTs.toMillis() - bTs.toMillis();
          if (diff !== 0) {
            return diff * dir;
          }
        } else {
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
      const cursorData = startAfterSnapshot.data() ?? {};
      const cursorEntry: MockDocEntry = {
        id: startAfterSnapshot.id,
        path: `${prefix}${startAfterSnapshot.id}`,
        data: cursorData,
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

  const runTransaction = <T>(
    updateFn: (tx: {
      get: (ref: { id: string; path: string }) => Promise<ReturnType<typeof makeDocSnapshot>>;
      create: (ref: { id: string; path: string }, data: Record<string, unknown>) => void;
      set: (ref: { id: string; path: string }, data: Record<string, unknown>) => void;
      update: (ref: { id: string; path: string }, data: Record<string, unknown>) => void;
    }) => Promise<T>,
  ): Promise<T> => {
    const run = async (): Promise<T> => {
      if (failNextFirestoreError) {
        const err = failNextFirestoreError;
        failNextFirestoreError = null;
        throw err;
      }

      const stagedWrites: Array<{
        mode: 'create' | 'set' | 'update';
        id: string;
        path: string;
        data: Record<string, unknown>;
      }> = [];

      const tx = {
        async get(ref: { id: string; path: string }) {
          if (failNextFirestoreError) {
            const err = failNextFirestoreError;
            failNextFirestoreError = null;
            throw err;
          }
          return makeDocSnapshot(mockFirestoreStore.get(ref.path));
        },
        create(ref: { id: string; path: string }, data: Record<string, unknown>) {
          stagedWrites.push({ mode: 'create', id: ref.id, path: ref.path, data });
        },
        set(ref: { id: string; path: string }, data: Record<string, unknown>) {
          stagedWrites.push({ mode: 'set', id: ref.id, path: ref.path, data });
        },
        update(ref: { id: string; path: string }, data: Record<string, unknown>) {
          stagedWrites.push({ mode: 'update', id: ref.id, path: ref.path, data });
        },
      };

      const result = await updateFn(tx);

      for (const write of stagedWrites) {
        if (write.mode === 'create' && mockFirestoreStore.has(write.path)) {
          throw new Error('ALREADY_EXISTS');
        }
        const ts = nextServerTimestamp();
        if (write.mode === 'update') {
          const existing = mockFirestoreStore.get(write.path);
          if (!existing) {
            throw new Error('NOT_FOUND');
          }
          mockFirestoreStore.set(write.path, {
            id: write.id,
            path: write.path,
            data: {
              ...existing.data,
              ...resolveWriteData(write.data, ts),
            },
          });
        } else {
          mockFirestoreStore.set(write.path, {
            id: write.id,
            path: write.path,
            data: resolveWriteData(write.data, ts),
          });
        }
      }

      return result;
    };

    const next = txQueue.then(run, run);
    txQueue = next.catch(() => undefined);
    return next;
  };

  return {
    ...actual,
    getFirestoreDb: () => ({
      runTransaction,
    }),
    getMessagesCollection: (chatId: string) => {
      const basePath = actual.getMessagesCollectionPath(chatId);
      return {
        doc: (explicitId?: string) => {
          mockSeq += 1;
          const id = explicitId ?? `msg_${String(mockSeq).padStart(6, '0')}`;
          return makeDocRef(id, `${basePath}/${id}`);
        },
        orderBy: (field: string | FieldPath, direction: 'asc' | 'desc' = 'asc') =>
          buildMockQuery(chatId, [{ field, direction }]),
      };
    },
    getMessageDoc: (chatId: string, messageId: string) =>
      makeDocRef(messageId, actual.getMessageDocPath(chatId, messageId)),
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

const TEST_EMAIL_PREFIX = 'med-test-';
const TEST_PASSWORD = 'StrongPassword123';

const uniqueEmail = (label: string): string =>
  `${TEST_EMAIL_PREFIX}${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

describe('Phase 10: Message Edit & Soft Delete APIs', () => {
  const createdChatIds = new Set<string>();

  const createTestUserAndLogin = async (label: string) => {
    const email = uniqueEmail(label);
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: `MED ${label}`,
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

  const sendTestMessage = async (token: string, chatId: string, text: string) => {
    const res = await request(app)
      .post(`/api/v1/chat/${chatId}/message/send`)
      .set('Authorization', `Bearer ${token}`)
      .send({ text });
    expect(res.status).toBe(201);
    return res.body.data.message as {
      id: string;
      senderId: string;
      text: string;
      createdAt: string;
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
    resetMockFirestore();
    await cleanupTestData();
  });

  afterAll(async () => {
    resetMockFirestore();
    await cleanupTestData();
    await sequelize.close();
  });

  describe('PATCH /api/v1/chat/:chatId/message/:messageId', () => {
    it('allows original sender to edit text, sets updatedAt, and preserves senderId and createdAt', async () => {
      const userA = await createTestUserAndLogin('edit-a');
      const userB = await createTestUserAndLogin('edit-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);
      const sent = await sendTestMessage(userA.token, chatId, 'Original text');

      const res = await request(app)
        .patch(`/api/v1/chat/${chatId}/message/${sent.id}`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ text: '  Updated message text  ' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      const edited = res.body.data.message;
      expect(edited.id).toBe(sent.id);
      expect(edited.text).toBe('Updated message text');
      expect(edited.senderId).toBe(userA.user.id);
      expect(edited.createdAt).toBe(sent.createdAt);
      expect(edited.isDeleted).toBe(false);
      expect(edited.deletedAt).toBeNull();
      expect(typeof edited.updatedAt).toBe('string');
      expect(Number.isNaN(Date.parse(edited.updatedAt))).toBe(false);
    });

    it('rejects edits by another chat member (403) and edits on deleted messages (409)', async () => {
      const userA = await createTestUserAndLogin('ed-perm-a');
      const userB = await createTestUserAndLogin('ed-perm-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);
      const sent = await sendTestMessage(userA.token, chatId, 'Mine');

      const otherUserEdit = await request(app)
        .patch(`/api/v1/chat/${chatId}/message/${sent.id}`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ text: 'Hijacked' });
      expect(otherUserEdit.status).toBe(403);
      expect(otherUserEdit.body.error.code).toBe('FORBIDDEN');

      const delRes = await request(app)
        .delete(`/api/v1/chat/${chatId}/message/${sent.id}`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(delRes.status).toBe(200);

      const editDeleted = await request(app)
        .patch(`/api/v1/chat/${chatId}/message/${sent.id}`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ text: 'Edit after delete' });
      expect(editDeleted.status).toBe(409);
      expect(editDeleted.body.error.code).toBe('CONFLICT');
    });

    it('rejects invalid text (400), missing message (404), and Firestore failure (500)', async () => {
      const userA = await createTestUserAndLogin('ed-val-a');
      const userB = await createTestUserAndLogin('ed-val-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);
      const sent = await sendTestMessage(userA.token, chatId, 'Valid');

      for (const body of [{}, { text: '' }, { text: '   ' }, { text: 'a'.repeat(5001) }]) {
        const res = await request(app)
          .patch(`/api/v1/chat/${chatId}/message/${sent.id}`)
          .set('Authorization', `Bearer ${userA.token}`)
          .send(body);
        expect(res.status).toBe(400);
      }

      const missingMsg = await request(app)
        .patch(`/api/v1/chat/${chatId}/message/nonexistent`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ text: 'Updated' });
      expect(missingMsg.status).toBe(404);

      failNextFirestoreError = new Error('INTERNAL: Firestore edit failed');
      const fsFail = await request(app)
        .patch(`/api/v1/chat/${chatId}/message/${sent.id}`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ text: 'Updated' });
      expect(fsFail.status).toBe(500);
      expect(fsFail.body.error.message).not.toContain('Firestore edit failed');
    });
  });

  describe('DELETE /api/v1/chat/:chatId/message/:messageId & soft-delete pagination', () => {
    it('soft-deletes message, masks text, keeps Firestore doc, is idempotent, and masks in GET pagination', async () => {
      const userA = await createTestUserAndLogin('del-a');
      const userB = await createTestUserAndLogin('del-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      const m1 = await sendTestMessage(userA.token, chatId, 'First message');
      const m2 = await sendTestMessage(userB.token, chatId, 'Secret deleted text');
      const m3 = await sendTestMessage(userA.token, chatId, 'Third message');

      // Another user cannot delete m2
      const otherDel = await request(app)
        .delete(`/api/v1/chat/${chatId}/message/${m2.id}`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(otherDel.status).toBe(403);

      // Sender soft-deletes m2
      const del1 = await request(app)
        .delete(`/api/v1/chat/${chatId}/message/${m2.id}`)
        .set('Authorization', `Bearer ${userB.token}`);

      expect(del1.status).toBe(200);
      expect(del1.body.success).toBe(true);
      expect(del1.body.data.deleted).toBe(true);
      expect(del1.body.data.message.id).toBe(m2.id);
      expect(del1.body.data.message.text).toBeNull();
      expect(del1.body.data.message.isDeleted).toBe(true);
      expect(typeof del1.body.data.message.deletedAt).toBe('string');

      // Document remains in Firestore
      const docPath = `chats/${chatId}/messages/${m2.id}`;
      expect(mockFirestoreStore.has(docPath)).toBe(true);

      // Repeated deletion is idempotent and preserves original deletedAt
      const del2 = await request(app)
        .delete(`/api/v1/chat/${chatId}/message/${m2.id}`)
        .set('Authorization', `Bearer ${userB.token}`);
      expect(del2.status).toBe(200);
      expect(del2.body.data.message.deletedAt).toBe(
        del1.body.data.message.deletedAt,
      );

      // Message retrieval pagination masks deleted text while preserving order & cursor
      const page1 = await request(app)
        .get(`/api/v1/chat/${chatId}/messages?limit=2`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(page1.status).toBe(200);
      expect(page1.body.data.messages).toHaveLength(2);
      expect(page1.body.data.messages[0]).toMatchObject({
        id: m2.id,
        text: null,
        isDeleted: true,
      });
      expect(page1.body.data.messages[1]).toMatchObject({
        id: m3.id,
        text: 'Third message',
        isDeleted: false,
      });
      expect(page1.body.data.pagination).toEqual({
        limit: 2,
        nextCursor: m2.id,
        hasMore: true,
      });

      const page2 = await request(app)
        .get(`/api/v1/chat/${chatId}/messages?limit=2&cursor=${m2.id}`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(page2.status).toBe(200);
      expect(page2.body.data.messages[0]).toMatchObject({
        id: m1.id,
        text: 'First message',
        isDeleted: false,
      });
      expect(page2.body.data.pagination).toEqual({
        limit: 2,
        nextCursor: null,
        hasMore: false,
      });
    });

    it('returns safe 500 error when Firestore fails during delete', async () => {
      const userA = await createTestUserAndLogin('del-err-a');
      const userB = await createTestUserAndLogin('del-err-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);
      const sent = await sendTestMessage(userA.token, chatId, 'Test');

      failNextFirestoreError = new Error('INTERNAL: Firestore delete failed');
      const res = await request(app)
        .delete(`/api/v1/chat/${chatId}/message/${sent.id}`)
        .set('Authorization', `Bearer ${userA.token}`);

      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
      expect(res.body.error.message).not.toContain('Firestore delete failed');
    });
  });
});

