process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-key-with-at-least-32-chars';
process.env.JWT_EXPIRES_IN = '1h';
process.env.RATE_LIMIT_MAX = '1000';

import { Timestamp } from 'firebase-admin/firestore';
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
    // FieldValue.serverTimestamp() is a non-Timestamp sentinel object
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

jest.mock('../src/integrations/firestore', () => {
  const actual = jest.requireActual('../src/integrations/firestore');

  const runTransaction = <T>(
    updateFn: (tx: {
      get: (ref: { id: string; path: string }) => Promise<ReturnType<typeof makeDocSnapshot>>;
      create: (ref: { id: string; path: string }, data: Record<string, unknown>) => void;
      set: (ref: { id: string; path: string }, data: Record<string, unknown>) => void;
    }) => Promise<T>,
  ): Promise<T> => {
    const run = async (): Promise<T> => {
      if (failNextFirestoreError) {
        const err = failNextFirestoreError;
        failNextFirestoreError = null;
        throw err;
      }

      const stagedWrites: Array<{
        mode: 'create' | 'set';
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
      };

      const result = await updateFn(tx);

      for (const write of stagedWrites) {
        if (write.mode === 'create' && mockFirestoreStore.has(write.path)) {
          throw new Error('ALREADY_EXISTS');
        }
        const ts = nextServerTimestamp();
        mockFirestoreStore.set(write.path, {
          id: write.id,
          path: write.path,
          data: resolveWriteData(write.data, ts),
        });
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
      };
    },
    getMessageDoc: (chatId: string, messageId: string) =>
      makeDocRef(messageId, actual.getMessageDocPath(chatId, messageId)),
    getReadReceiptDoc: (chatId: string, messageId: string, userId: string) =>
      makeDocRef(
        actual.buildReadReceiptId(messageId, userId),
        actual.getReadReceiptDocPath(chatId, messageId, userId),
      ),
    getLastSeenDoc: (chatId: string, userId: string) =>
      makeDocRef(userId, actual.getLastSeenDocPath(chatId, userId)),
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
import { compareMessageOrder } from '../src/modules/message/message.service';

const TEST_EMAIL_PREFIX = 'rrls-test-';
const TEST_PASSWORD = 'StrongPassword123';

const uniqueEmail = (label: string): string =>
  `${TEST_EMAIL_PREFIX}${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

const seedMessage = (
  chatId: string,
  messageId: string,
  senderId: string,
  text: string,
  createdAt?: Timestamp,
): void => {
  const ts = createdAt ?? nextServerTimestamp();
  mockFirestoreStore.set(`chats/${chatId}/messages/${messageId}`, {
    id: messageId,
    path: `chats/${chatId}/messages/${messageId}`,
    data: {
      senderId,
      text,
      createdAt: ts,
      updatedAt: null,
      deletedAt: null,
    },
  });
};

describe('Phase 9: Read Receipts & Last Seen APIs', () => {
  const createdChatIds = new Set<string>();

  const createTestUserAndLogin = async (label: string) => {
    const email = uniqueEmail(label);
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: `RRLS ${label}`,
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

  describe('POST /api/v1/chat/:chatId/message/:messageId/read', () => {
    it('creates a deterministic read receipt in Firestore and preserves readAt on duplicate requests', async () => {
      const userA = await createTestUserAndLogin('rr-a');
      const userB = await createTestUserAndLogin('rr-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);
      seedMessage(chatId, 'msg_100', userA.user.id, 'Hello');

      const first = await request(app)
        .post(`/api/v1/chat/${chatId}/message/msg_100/read`)
        .set('Authorization', `Bearer ${userB.token}`);

      expect(first.status).toBe(201);
      expect(first.body.success).toBe(true);
      expect(first.body.data.created).toBe(true);

      const receipt = first.body.data.readReceipt;
      expect(receipt.id).toBe(`msg_100_${userB.user.id}`);
      expect(receipt.chatId).toBe(chatId);
      expect(receipt.messageId).toBe('msg_100');
      expect(receipt.userId).toBe(userB.user.id);
      expect(Number.isNaN(Date.parse(receipt.readAt))).toBe(false);

      const receiptPath = `chats/${chatId}/readReceipts/msg_100_${userB.user.id}`;
      expect(mockFirestoreStore.has(receiptPath)).toBe(true);

      // Duplicate request must be idempotent and NOT overwrite original readAt
      const duplicate = await request(app)
        .post(`/api/v1/chat/${chatId}/message/msg_100/read`)
        .set('Authorization', `Bearer ${userB.token}`);

      expect(duplicate.status).toBe(200);
      expect(duplicate.body.success).toBe(true);
      expect(duplicate.body.data.created).toBe(false);
      expect(duplicate.body.data.readReceipt.readAt).toBe(receipt.readAt);

      const receiptCount = Array.from(mockFirestoreStore.keys()).filter((k) =>
        k.startsWith(`chats/${chatId}/readReceipts/`),
      ).length;
      expect(receiptCount).toBe(1);
    });

    it('rejects unauthenticated (401), invalid params (400), missing chat (404), non-member (403), missing message (404), and cross-chat message (404)', async () => {
      const userA = await createTestUserAndLogin('rr-sec-a');
      const userB = await createTestUserAndLogin('rr-sec-b');
      const outsider = await createTestUserAndLogin('rr-sec-out');
      const chat1 = await createChatBetween(userA.token, userB.user.id);
      const chat2 = await createChatBetween(userA.token, outsider.user.id);
      seedMessage(chat2, 'msg_other_chat', outsider.user.id, 'Other chat msg');

      const unauth = await request(app).post(
        `/api/v1/chat/${chat1}/message/msg_1/read`,
      );
      expect(unauth.status).toBe(401);

      const badChat = await request(app)
        .post('/api/v1/chat/not-a-uuid/message/msg_1/read')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(badChat.status).toBe(400);

      const badMsg = await request(app)
        .post(`/api/v1/chat/${chat1}/message/${'x'.repeat(129)}/read`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(badMsg.status).toBe(400);

      const missingChat = await request(app)
        .post('/api/v1/chat/00000000-0000-4000-8000-000000000000/message/msg_1/read')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(missingChat.status).toBe(404);

      const nonMember = await request(app)
        .post(`/api/v1/chat/${chat1}/message/msg_1/read`)
        .set('Authorization', `Bearer ${outsider.token}`);
      expect(nonMember.status).toBe(403);

      const missingMessage = await request(app)
        .post(`/api/v1/chat/${chat1}/message/nonexistent/read`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(missingMessage.status).toBe(404);

      // Message exists in chat2, not chat1 -> must return 404
      const crossChat = await request(app)
        .post(`/api/v1/chat/${chat1}/message/msg_other_chat/read`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(crossChat.status).toBe(404);
    });

    it('returns safe 500 error when Firestore fails during read receipt creation', async () => {
      const userA = await createTestUserAndLogin('rr-err-a');
      const userB = await createTestUserAndLogin('rr-err-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);
      seedMessage(chatId, 'msg_1', userA.user.id, 'Hello');

      failNextFirestoreError = new Error('INTERNAL: Firestore gRPC failure');

      const res = await request(app)
        .post(`/api/v1/chat/${chatId}/message/msg_1/read`)
        .set('Authorization', `Bearer ${userB.token}`);

      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
      expect(res.body.error.message).not.toContain('Firestore gRPC');
    });
  });

  describe('POST /api/v1/chat/:chatId/lastseen', () => {
    it('creates and advances last-seen using authenticated user ID and ignores client-supplied userId', async () => {
      const userA = await createTestUserAndLogin('ls-a');
      const userB = await createTestUserAndLogin('ls-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      const t1 = Timestamp.fromMillis(1_700_000_010_000);
      const t2 = Timestamp.fromMillis(1_700_000_020_000);
      seedMessage(chatId, 'msg_1', userA.user.id, 'First', t1);
      seedMessage(chatId, 'msg_2', userA.user.id, 'Second', t2);

      // Create initial lastSeen while attempting userId spoof in body
      const first = await request(app)
        .post(`/api/v1/chat/${chatId}/lastseen`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ lastSeenMessageId: 'msg_1', userId: userA.user.id });

      expect(first.status).toBe(200);
      expect(first.body.success).toBe(true);
      expect(first.body.data.updated).toBe(true);
      expect(first.body.data.lastSeen.chatId).toBe(chatId);
      expect(first.body.data.lastSeen.userId).toBe(userB.user.id);
      expect(first.body.data.lastSeen.lastSeenMessageId).toBe('msg_1');
      expect(Number.isNaN(Date.parse(first.body.data.lastSeen.updatedAt))).toBe(
        false,
      );

      expect(
        mockFirestoreStore.has(`chats/${chatId}/lastSeen/${userB.user.id}`),
      ).toBe(true);
      expect(
        mockFirestoreStore.has(`chats/${chatId}/lastSeen/${userA.user.id}`),
      ).toBe(false);

      // Advance to newer message
      const advance = await request(app)
        .post(`/api/v1/chat/${chatId}/lastseen`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ lastSeenMessageId: 'msg_2' });

      expect(advance.status).toBe(200);
      expect(advance.body.data.updated).toBe(true);
      expect(advance.body.data.lastSeen.lastSeenMessageId).toBe('msg_2');

      // Repeat same message safely updates updatedAt
      const repeatSame = await request(app)
        .post(`/api/v1/chat/${chatId}/lastseen`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ lastSeenMessageId: 'msg_2' });

      expect(repeatSame.status).toBe(200);
      expect(repeatSame.body.data.updated).toBe(true);
      expect(repeatSame.body.data.lastSeen.lastSeenMessageId).toBe('msg_2');
      expect(repeatSame.body.data.lastSeen.updatedAt).not.toBe(
        advance.body.data.lastSeen.updatedAt,
      );
    });

    it('prevents last-seen from moving backwards to an older message (including timestamp ties)', async () => {
      const userA = await createTestUserAndLogin('ls-back-a');
      const userB = await createTestUserAndLogin('ls-back-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      const t1 = Timestamp.fromMillis(1_700_000_010_000);
      const tTie = Timestamp.fromMillis(1_700_000_020_000);
      seedMessage(chatId, 'msg_old', userA.user.id, 'Old', t1);
      seedMessage(chatId, 'msg_tie_a', userA.user.id, 'Tie A', tTie);
      seedMessage(chatId, 'msg_tie_b', userA.user.id, 'Tie B', tTie);

      // Move to msg_tie_b (newest by timestamp + doc ID tie-breaker)
      const moveNewest = await request(app)
        .post(`/api/v1/chat/${chatId}/lastseen`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ lastSeenMessageId: 'msg_tie_b' });
      expect(moveNewest.status).toBe(200);
      expect(moveNewest.body.data.lastSeen.lastSeenMessageId).toBe('msg_tie_b');

      // Attempt backwards move to older timestamp msg_old
      const moveOlder = await request(app)
        .post(`/api/v1/chat/${chatId}/lastseen`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ lastSeenMessageId: 'msg_old' });
      expect(moveOlder.status).toBe(200);
      expect(moveOlder.body.data.updated).toBe(false);
      expect(moveOlder.body.data.lastSeen.lastSeenMessageId).toBe('msg_tie_b');

      // Attempt backwards move on same timestamp tie (msg_tie_a < msg_tie_b)
      const moveOlderTie = await request(app)
        .post(`/api/v1/chat/${chatId}/lastseen`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ lastSeenMessageId: 'msg_tie_a' });
      expect(moveOlderTie.status).toBe(200);
      expect(moveOlderTie.body.data.updated).toBe(false);
      expect(moveOlderTie.body.data.lastSeen.lastSeenMessageId).toBe('msg_tie_b');

      const stored = mockFirestoreStore.get(
        `chats/${chatId}/lastSeen/${userB.user.id}`,
      );
      expect(stored?.data.lastSeenMessageId).toBe('msg_tie_b');
    });

    it('uses ordinal UTF-8 document ID comparison (not localeCompare) for uppercase vs lowercase ties', async () => {
      const tTie = new Timestamp(1_700_000_020, 123_456_789);
      const tTieLaterNano = new Timestamp(1_700_000_020, 123_456_790);

      // Direct unit checks for compareMessageOrder:
      // Under localeCompare, 'msg_Z' > 'msg_a'; under Firestore ordinal UTF-8 order, 'msg_Z' (0x5A) < 'msg_a' (0x61).
      expect(compareMessageOrder(tTie, 'msg_Z', tTie, 'msg_a')).toBeLessThan(0);
      expect(compareMessageOrder(tTie, 'msg_a', tTie, 'msg_Z')).toBeGreaterThan(0);
      expect(compareMessageOrder(tTie, 'msg_B', tTie, 'msg_a')).toBeLessThan(0);
      expect(compareMessageOrder(tTie, 'msg_a', tTie, 'msg_a')).toBe(0);
      expect(
        compareMessageOrder(tTie, 'msg_z', tTieLaterNano, 'msg_A'),
      ).toBeLessThan(0);

      const userA = await createTestUserAndLogin('ls-ord-a');
      const userB = await createTestUserAndLogin('ls-ord-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      seedMessage(chatId, 'msg_Z', userA.user.id, 'Upper Z', tTie);
      seedMessage(chatId, 'msg_a', userA.user.id, 'Lower a', tTie);

      // Start at msg_Z, then advance to msg_a (valid ordinal forward move)
      const startAtZ = await request(app)
        .post(`/api/v1/chat/${chatId}/lastseen`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ lastSeenMessageId: 'msg_Z' });
      expect(startAtZ.status).toBe(200);
      expect(startAtZ.body.data.updated).toBe(true);

      const advanceToLowerA = await request(app)
        .post(`/api/v1/chat/${chatId}/lastseen`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ lastSeenMessageId: 'msg_a' });
      expect(advanceToLowerA.status).toBe(200);
      expect(advanceToLowerA.body.data.updated).toBe(true);
      expect(advanceToLowerA.body.data.lastSeen.lastSeenMessageId).toBe('msg_a');

      // Moving from msg_a to msg_Z must be blocked (msg_Z < msg_a ordinally)
      const regressToZ = await request(app)
        .post(`/api/v1/chat/${chatId}/lastseen`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ lastSeenMessageId: 'msg_Z' });
      expect(regressToZ.status).toBe(200);
      expect(regressToZ.body.data.updated).toBe(false);
      expect(regressToZ.body.data.lastSeen.lastSeenMessageId).toBe('msg_a');

      const stored = mockFirestoreStore.get(
        `chats/${chatId}/lastSeen/${userB.user.id}`,
      );
      expect(stored?.data.lastSeenMessageId).toBe('msg_a');
    });

    it('keeps last-seen at the newer message under concurrent older and newer updates', async () => {
      const userA = await createTestUserAndLogin('ls-conc-a');
      const userB = await createTestUserAndLogin('ls-conc-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);

      const t1 = Timestamp.fromMillis(1_700_000_010_000);
      const t2 = Timestamp.fromMillis(1_700_000_020_000);
      seedMessage(chatId, 'msg_older', userA.user.id, 'Older', t1);
      seedMessage(chatId, 'msg_newer', userA.user.id, 'Newer', t2);

      // Run newer first and older concurrently
      const [res1, res2] = await Promise.all([
        request(app)
          .post(`/api/v1/chat/${chatId}/lastseen`)
          .set('Authorization', `Bearer ${userB.token}`)
          .send({ lastSeenMessageId: 'msg_newer' }),
        request(app)
          .post(`/api/v1/chat/${chatId}/lastseen`)
          .set('Authorization', `Bearer ${userB.token}`)
          .send({ lastSeenMessageId: 'msg_older' }),
      ]);

      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);

      const stored = mockFirestoreStore.get(
        `chats/${chatId}/lastSeen/${userB.user.id}`,
      );
      expect(stored?.data.lastSeenMessageId).toBe('msg_newer');
    });

    it('rejects unauthenticated (401), invalid inputs (400), missing chat/message (404), and non-member (403)', async () => {
      const userA = await createTestUserAndLogin('ls-sec-a');
      const userB = await createTestUserAndLogin('ls-sec-b');
      const outsider = await createTestUserAndLogin('ls-sec-out');
      const chat1 = await createChatBetween(userA.token, userB.user.id);
      const chat2 = await createChatBetween(userA.token, outsider.user.id);
      seedMessage(chat2, 'msg_in_chat2', outsider.user.id, 'Other');

      const unauth = await request(app)
        .post(`/api/v1/chat/${chat1}/lastseen`)
        .send({ lastSeenMessageId: 'msg_1' });
      expect(unauth.status).toBe(401);

      const badChat = await request(app)
        .post('/api/v1/chat/not-a-uuid/lastseen')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ lastSeenMessageId: 'msg_1' });
      expect(badChat.status).toBe(400);

      for (const body of [{}, { lastSeenMessageId: '' }, { lastSeenMessageId: 'a/b' }]) {
        const badBody = await request(app)
          .post(`/api/v1/chat/${chat1}/lastseen`)
          .set('Authorization', `Bearer ${userA.token}`)
          .send(body);
        expect(badBody.status).toBe(400);
      }

      const missingChat = await request(app)
        .post('/api/v1/chat/00000000-0000-4000-8000-000000000000/lastseen')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ lastSeenMessageId: 'msg_1' });
      expect(missingChat.status).toBe(404);

      const nonMember = await request(app)
        .post(`/api/v1/chat/${chat1}/lastseen`)
        .set('Authorization', `Bearer ${outsider.token}`)
        .send({ lastSeenMessageId: 'msg_1' });
      expect(nonMember.status).toBe(403);

      const missingMsg = await request(app)
        .post(`/api/v1/chat/${chat1}/lastseen`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ lastSeenMessageId: 'nonexistent' });
      expect(missingMsg.status).toBe(404);

      const crossChatMsg = await request(app)
        .post(`/api/v1/chat/${chat1}/lastseen`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ lastSeenMessageId: 'msg_in_chat2' });
      expect(crossChatMsg.status).toBe(404);
    });

    it('returns safe 500 error when Firestore fails during last-seen update', async () => {
      const userA = await createTestUserAndLogin('ls-err-a');
      const userB = await createTestUserAndLogin('ls-err-b');
      const chatId = await createChatBetween(userA.token, userB.user.id);
      seedMessage(chatId, 'msg_1', userA.user.id, 'Hello');

      failNextFirestoreError = new Error('UNAVAILABLE: Firestore transaction backend down');

      const res = await request(app)
        .post(`/api/v1/chat/${chatId}/lastseen`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ lastSeenMessageId: 'msg_1' });

      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
      expect(res.body.error.message).not.toContain('Firestore transaction');
    });
  });
});

