import swaggerJsdoc from 'swagger-jsdoc';

const uuidExample = '550e8400-e29b-41d4-a716-446655440000';
const uuidExample2 = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
const uuidExample3 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const isoExample = '2026-12-09T10:30:00.000Z';

const errorRef = (description: string) => ({
  description,
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/ErrorResponse' },
    },
  },
});

const bearerSecurity = [{ bearerAuth: [] }];

const chatIdPathParam = {
  name: 'chatId',
  in: 'path',
  required: true,
  description: 'Chat UUID',
  schema: { type: 'string', format: 'uuid', example: uuidExample },
};

const messageIdPathParam = {
  name: 'messageId',
  in: 'path',
  required: true,
  description: 'Firestore message document ID (1-128 chars, no "/")',
  schema: { type: 'string', minLength: 1, maxLength: 128, example: 'msg_000001' },
};

const userIdPathParam = {
  name: 'userId',
  in: 'path',
  required: true,
  description: 'User UUID',
  schema: { type: 'string', format: 'uuid', example: uuidExample },
};

const swaggerDefinition = {
  openapi: '3.0.3',
  info: {
    title: 'Chat Backend API (PostgreSQL + Firebase Firestore)',
    version: '1.0.0',
    description:
      'Modular monolith chat backend API. PostgreSQL (Sequelize) stores users, chats, and memberships; Firebase Firestore stores messages, read receipts, and last-seen pointers.',
  },
  servers: [
    {
      url: '/',
      description: 'Current server origin',
    },
  ],
  tags: [
    { name: 'System', description: 'Service liveness endpoints' },
    { name: 'Authentication', description: 'Registration, login, and profile endpoints' },
    { name: 'Direct Chats', description: 'One-to-one chat creation and chat listing' },
    { name: 'Group Chats', description: 'Group chat creation and admin member management' },
    { name: 'Messages', description: 'Firestore-backed messaging, pagination, editing, and soft deletion' },
    { name: 'Read Receipts & Last Seen', description: 'Idempotent read receipts and monotonic last-seen tracking' },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'HS256 JWT obtained from POST /api/v1/auth/login. Send as `Authorization: Bearer <token>`.',
      },
    },
    schemas: {
      User: {
        type: 'object',
        required: ['id', 'name', 'email', 'createdAt', 'updatedAt'],
        properties: {
          id: { type: 'string', format: 'uuid', example: uuidExample },
          name: { type: 'string', example: 'Test User' },
          email: { type: 'string', format: 'email', example: 'test@example.com' },
          createdAt: { type: 'string', format: 'date-time', example: isoExample },
          updatedAt: { type: 'string', format: 'date-time', example: isoExample },
        },
      },
      ChatMember: {
        type: 'object',
        required: ['id', 'name', 'email'],
        properties: {
          id: { type: 'string', format: 'uuid', example: uuidExample },
          name: { type: 'string', example: 'Test User' },
          email: { type: 'string', format: 'email', example: 'test@example.com' },
          role: {
            type: 'string',
            enum: ['admin', 'member'],
            description: 'Included for group chat members',
            example: 'admin',
          },
        },
      },
      Chat: {
        type: 'object',
        required: ['id', 'type', 'createdAt', 'members'],
        properties: {
          id: { type: 'string', format: 'uuid', example: uuidExample },
          type: { type: 'string', enum: ['direct', 'group'], example: 'direct' },
          createdAt: { type: 'string', format: 'date-time', example: isoExample },
          members: {
            type: 'array',
            items: { $ref: '#/components/schemas/ChatMember' },
          },
        },
      },
      Message: {
        type: 'object',
        required: [
          'id',
          'chatId',
          'senderId',
          'text',
          'isDeleted',
          'createdAt',
          'updatedAt',
          'deletedAt',
        ],
        properties: {
          id: { type: 'string', example: 'msg_000001' },
          chatId: { type: 'string', format: 'uuid', example: uuidExample },
          senderId: { type: 'string', format: 'uuid', example: uuidExample2 },
          text: {
            type: 'string',
            nullable: true,
            description: 'Message text, or null when soft-deleted (`isDeleted: true`)',
            example: 'Hello, how are you?',
          },
          isDeleted: { type: 'boolean', example: false },
          createdAt: { type: 'string', format: 'date-time', example: isoExample },
          updatedAt: { type: 'string', format: 'date-time', nullable: true, example: null },
          deletedAt: { type: 'string', format: 'date-time', nullable: true, example: null },
        },
      },
      MessagesPagination: {
        type: 'object',
        required: ['limit', 'nextCursor', 'hasMore'],
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 100, example: 20 },
          nextCursor: {
            type: 'string',
            nullable: true,
            description: 'Oldest message ID in the current page when `hasMore` is true; otherwise null',
            example: 'msg_000001',
          },
          hasMore: { type: 'boolean', example: false },
        },
      },
      ReadReceipt: {
        type: 'object',
        required: ['id', 'chatId', 'messageId', 'userId', 'readAt'],
        properties: {
          id: { type: 'string', example: `msg_000001_${uuidExample}` },
          chatId: { type: 'string', format: 'uuid', example: uuidExample },
          messageId: { type: 'string', example: 'msg_000001' },
          userId: { type: 'string', format: 'uuid', example: uuidExample2 },
          readAt: { type: 'string', format: 'date-time', example: isoExample },
        },
      },
      LastSeen: {
        type: 'object',
        required: ['chatId', 'userId', 'lastSeenMessageId', 'updatedAt'],
        properties: {
          chatId: { type: 'string', format: 'uuid', example: uuidExample },
          userId: { type: 'string', format: 'uuid', example: uuidExample2 },
          lastSeenMessageId: { type: 'string', example: 'msg_000005' },
          updatedAt: { type: 'string', format: 'date-time', example: isoExample },
        },
      },
      ErrorDetail: {
        type: 'object',
        required: ['code', 'message'],
        properties: {
          code: { type: 'string', example: 'BAD_REQUEST' },
          message: { type: 'string', example: 'Validation failed' },
          details: {
            type: 'object',
            additionalProperties: true,
            description: 'Optional sanitized validation details for operational 4xx errors',
          },
        },
      },
      ErrorResponse: {
        type: 'object',
        required: ['success', 'error'],
        properties: {
          success: { type: 'boolean', enum: [false], example: false },
          error: { $ref: '#/components/schemas/ErrorDetail' },
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        tags: ['System'],
        summary: 'Process liveness health check',
        description: 'Returns HTTP 200 indicating the Express API process is running.',
        responses: {
          '200': {
            description: 'Service is running',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['status', 'environment', 'uptime', 'timestamp'],
                      properties: {
                        status: { type: 'string', example: 'ok' },
                        environment: { type: 'string', example: 'development' },
                        uptime: { type: 'number', example: 12.345 },
                        timestamp: { type: 'string', format: 'date-time', example: isoExample },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/api/v1/auth/register': {
      post: {
        tags: ['Authentication'],
        summary: 'Register a new user',
        description:
          'Creates a new user account in PostgreSQL with bcrypt-hashed password, trimmed name, and lowercased email.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email', 'password'],
                properties: {
                  name: { type: 'string', minLength: 2, maxLength: 100, example: 'Test User' },
                  email: { type: 'string', format: 'email', maxLength: 255, example: 'test@example.com' },
                  password: { type: 'string', format: 'password', minLength: 8, maxLength: 128, example: 'StrongPassword123' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'User registered',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['user'],
                      properties: {
                        user: { $ref: '#/components/schemas/User' },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorRef('Validation failed'),
          '409': errorRef('Email is already registered'),
          '429': errorRef('Rate limit exceeded'),
          '500': errorRef('Internal server error'),
        },
      },
    },
    '/api/v1/auth/login': {
      post: {
        tags: ['Authentication'],
        summary: 'Authenticate user and issue JWT',
        description:
          'Verifies email and password using bcrypt and returns an HS256 JWT with `sub` set to the user UUID.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email', maxLength: 255, example: 'test@example.com' },
                  password: { type: 'string', format: 'password', minLength: 1, maxLength: 128, example: 'StrongPassword123' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Login successful',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['accessToken', 'tokenType', 'expiresIn', 'user'],
                      properties: {
                        accessToken: { type: 'string', example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' },
                        tokenType: { type: 'string', enum: ['Bearer'], example: 'Bearer' },
                        expiresIn: { oneOf: [{ type: 'string' }, { type: 'integer' }], example: '1d' },
                        user: { $ref: '#/components/schemas/User' },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorRef('Validation failed'),
          '401': errorRef('Invalid email or password'),
          '429': errorRef('Rate limit exceeded'),
          '500': errorRef('Internal server error'),
        },
      },
    },
    '/api/v1/auth/me': {
      get: {
        tags: ['Authentication'],
        summary: 'Get current authenticated user',
        description: 'Returns the safe profile of the JWT-authenticated user loaded from PostgreSQL.',
        security: bearerSecurity,
        responses: {
          '200': {
            description: 'Current user profile',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['user'],
                      properties: {
                        user: { $ref: '#/components/schemas/User' },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': errorRef('Authentication required or invalid/expired token'),
          '500': errorRef('Internal server error'),
        },
      },
    },
    '/api/v1/chat/create': {
      post: {
        tags: ['Direct Chats'],
        summary: 'Create or retrieve a direct chat',
        description:
          'Creates a one-to-one direct chat with deterministic `direct_key` deduplication (returning 201 if created, 200 if already existing). Self-chats are rejected.',
        security: bearerSecurity,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['recipientId'],
                properties: {
                  recipientId: { type: 'string', format: 'uuid', example: uuidExample2 },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Existing direct chat returned',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['chat', 'created'],
                      properties: {
                        chat: { $ref: '#/components/schemas/Chat' },
                        created: { type: 'boolean', example: false },
                      },
                    },
                  },
                },
              },
            },
          },
          '201': {
            description: 'New direct chat created',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['chat', 'created'],
                      properties: {
                        chat: { $ref: '#/components/schemas/Chat' },
                        created: { type: 'boolean', example: true },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorRef('Invalid recipientId or self-chat attempt'),
          '401': errorRef('Unauthorized'),
          '404': errorRef('Recipient user not found'),
          '500': errorRef('Internal server error'),
        },
      },
    },
    '/api/v1/user/{userId}/chats': {
      get: {
        tags: ['Direct Chats'],
        summary: 'List chats for authenticated user',
        description:
          'Returns all direct and group chats where the authenticated user is a member, ordered by latest activity (`chat.updatedAt DESC, joinedAt DESC`). Requesting another userId returns 403.',
        security: bearerSecurity,
        parameters: [userIdPathParam],
        responses: {
          '200': {
            description: 'User chat list',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['chats'],
                      properties: {
                        chats: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/Chat' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorRef('Invalid userId UUID'),
          '401': errorRef('Unauthorized'),
          '403': errorRef('Forbidden: cannot access another user chat list'),
          '500': errorRef('Internal server error'),
        },
      },
    },
    '/api/v1/chat/group/create': {
      post: {
        tags: ['Group Chats'],
        summary: 'Create a group chat',
        description:
          'Creates a group chat inside a PostgreSQL transaction. Creator is assigned `admin` role; at least 2 distinct other existing users are assigned `member` role.',
        security: bearerSecurity,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['memberIds'],
                properties: {
                  memberIds: {
                    type: 'array',
                    minItems: 2,
                    maxItems: 100,
                    items: { type: 'string', format: 'uuid' },
                    example: [uuidExample2, uuidExample3],
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Group chat created',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['chat'],
                      properties: {
                        chat: { $ref: '#/components/schemas/Chat' },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorRef('Invalid memberIds, duplicates, fewer than 2 members, or creator included'),
          '401': errorRef('Unauthorized'),
          '404': errorRef('One or more requested users not found'),
          '500': errorRef('Internal server error'),
        },
      },
    },
    '/api/v1/chat/{chatId}/members': {
      post: {
        tags: ['Group Chats'],
        summary: 'Add a member to a group chat',
        description: 'Group admin-only endpoint to add an existing user as `member`. Direct chats are rejected with 400.',
        security: bearerSecurity,
        parameters: [chatIdPathParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['userId'],
                properties: {
                  userId: { type: 'string', format: 'uuid', example: uuidExample3 },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Member added to group chat',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['chat', 'member'],
                      properties: {
                        chat: { $ref: '#/components/schemas/Chat' },
                        member: { $ref: '#/components/schemas/ChatMember' },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorRef('Invalid UUIDs or target chat is not a group chat'),
          '401': errorRef('Unauthorized'),
          '403': errorRef('Forbidden: requester is not a group admin'),
          '404': errorRef('Chat or target user not found'),
          '409': errorRef('User is already a member of this group'),
          '500': errorRef('Internal server error'),
        },
      },
    },
    '/api/v1/chat/{chatId}/members/{userId}': {
      delete: {
        tags: ['Group Chats'],
        summary: 'Remove a member from a group chat',
        description:
          'Group admin-only endpoint to remove a `member`. Direct chats are rejected with 400, and group admins / last remaining admin cannot be removed.',
        security: bearerSecurity,
        parameters: [chatIdPathParam, userIdPathParam],
        responses: {
          '200': {
            description: 'Member removed from group chat',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['chatId', 'removedUserId'],
                      properties: {
                        chatId: { type: 'string', format: 'uuid', example: uuidExample },
                        removedUserId: { type: 'string', format: 'uuid', example: uuidExample3 },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorRef('Invalid UUIDs, direct chat, or attempt to remove group admin'),
          '401': errorRef('Unauthorized'),
          '403': errorRef('Forbidden: requester is not a group admin'),
          '404': errorRef('Chat not found or target user is not a member'),
          '500': errorRef('Internal server error'),
        },
      },
    },
    '/api/v1/chat/{chatId}/message/send': {
      post: {
        tags: ['Messages'],
        summary: 'Send a message in a chat',
        description:
          'Verifies chat membership in PostgreSQL and stores the message in Firestore at `chats/{chatId}/messages/{messageId}` using server timestamps. `senderId` is always derived from JWT `req.user.id`.',
        security: bearerSecurity,
        parameters: [chatIdPathParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['text'],
                properties: {
                  text: { type: 'string', minLength: 1, maxLength: 5000, example: 'Hello, how are you?' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Message sent',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['message'],
                      properties: {
                        message: { $ref: '#/components/schemas/Message' },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorRef('Invalid chatId or message text'),
          '401': errorRef('Unauthorized'),
          '403': errorRef('Forbidden: not a chat member'),
          '404': errorRef('Chat not found'),
          '500': errorRef('Messaging failure'),
        },
      },
    },
    '/api/v1/chat/{chatId}/messages': {
      get: {
        tags: ['Messages'],
        summary: 'Get paginated messages for a chat',
        description:
          'Uses Firestore cursor pagination (`createdAt DESC`, `__name__ DESC`, `startAfter(cursorDoc)`). Returns messages in chronological ascending order within each page, with `nextCursor` pointing to the oldest message in the page when `hasMore` is true. Soft-deleted messages return `text: null` and `isDeleted: true`.',
        security: bearerSecurity,
        parameters: [
          chatIdPathParam,
          {
            name: 'limit',
            in: 'query',
            required: false,
            description: 'Maximum messages to return (1-100, default 20)',
            schema: { type: 'integer', minimum: 1, maximum: 100, default: 20, example: 20 },
          },
          {
            name: 'cursor',
            in: 'query',
            required: false,
            description: 'Firestore message document ID from previous `nextCursor`',
            schema: { type: 'string', minLength: 1, maxLength: 128, example: 'msg_000010' },
          },
        ],
        responses: {
          '200': {
            description: 'Paginated messages (chronological ascending)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['messages', 'pagination'],
                      properties: {
                        messages: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/Message' },
                        },
                        pagination: { $ref: '#/components/schemas/MessagesPagination' },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorRef('Invalid chatId, limit, or cursor'),
          '401': errorRef('Unauthorized'),
          '403': errorRef('Forbidden: not a chat member'),
          '404': errorRef('Chat not found'),
          '500': errorRef('Messaging failure'),
        },
      },
    },
    '/api/v1/chat/{chatId}/message/{messageId}': {
      patch: {
        tags: ['Messages'],
        summary: 'Edit a sent message',
        description:
          'Allows only the original sender (who must still be a chat member) to edit a non-deleted message. Updates `text` and `updatedAt` while preserving `senderId` and `createdAt`.',
        security: bearerSecurity,
        parameters: [chatIdPathParam, messageIdPathParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['text'],
                properties: {
                  text: { type: 'string', minLength: 1, maxLength: 5000, example: 'Updated message text' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Message updated',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['message'],
                      properties: {
                        message: { $ref: '#/components/schemas/Message' },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorRef('Invalid parameters or text'),
          '401': errorRef('Unauthorized'),
          '403': errorRef('Forbidden: not a member or not the message sender'),
          '404': errorRef('Chat or message not found'),
          '409': errorRef('Deleted messages cannot be edited'),
          '500': errorRef('Messaging failure'),
        },
      },
      delete: {
        tags: ['Messages'],
        summary: 'Soft-delete a message',
        description:
          'Allows only the original sender to soft-delete a message by setting `deletedAt` once (idempotent). Preserves the Firestore document and masks `text` as `null` with `isDeleted: true`.',
        security: bearerSecurity,
        parameters: [chatIdPathParam, messageIdPathParam],
        responses: {
          '200': {
            description: 'Message soft-deleted',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['message', 'deleted'],
                      properties: {
                        message: { $ref: '#/components/schemas/Message' },
                        deleted: { type: 'boolean', example: true },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorRef('Invalid parameters'),
          '401': errorRef('Unauthorized'),
          '403': errorRef('Forbidden: not a member or not the message sender'),
          '404': errorRef('Chat or message not found'),
          '500': errorRef('Messaging failure'),
        },
      },
    },
    '/api/v1/chat/{chatId}/message/{messageId}/read': {
      post: {
        tags: ['Read Receipts & Last Seen'],
        summary: 'Mark a message as read',
        description:
          'Idempotently records a read receipt at `chats/{chatId}/readReceipts/{messageId}_{userId}`. Repeated requests return 200 with `created: false` and preserve the original `readAt` timestamp.',
        security: bearerSecurity,
        parameters: [chatIdPathParam, messageIdPathParam],
        responses: {
          '200': {
            description: 'Read receipt already existed (idempotent)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['readReceipt', 'created'],
                      properties: {
                        readReceipt: { $ref: '#/components/schemas/ReadReceipt' },
                        created: { type: 'boolean', example: false },
                      },
                    },
                  },
                },
              },
            },
          },
          '201': {
            description: 'Read receipt created',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['readReceipt', 'created'],
                      properties: {
                        readReceipt: { $ref: '#/components/schemas/ReadReceipt' },
                        created: { type: 'boolean', example: true },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorRef('Invalid chatId or messageId'),
          '401': errorRef('Unauthorized'),
          '403': errorRef('Forbidden: not a chat member'),
          '404': errorRef('Chat or message not found'),
          '500': errorRef('Messaging failure'),
        },
      },
    },
    '/api/v1/chat/{chatId}/lastseen': {
      post: {
        tags: ['Read Receipts & Last Seen'],
        summary: 'Update last-seen message for the authenticated user',
        description:
          'Transactionally updates `chats/{chatId}/lastSeen/{userId}` only if the target message is newer than or equal to the currently stored last-seen message (ordered by `createdAt` and UTF-8 ordinal document ID). Older messages never move last-seen backwards (`updated: false`).',
        security: bearerSecurity,
        parameters: [chatIdPathParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['lastSeenMessageId'],
                properties: {
                  lastSeenMessageId: { type: 'string', minLength: 1, maxLength: 128, example: 'msg_000005' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Last-seen state returned (`updated: true` when advanced, `false` if preserved against older message)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      required: ['lastSeen', 'updated'],
                      properties: {
                        lastSeen: { $ref: '#/components/schemas/LastSeen' },
                        updated: { type: 'boolean', example: true },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorRef('Invalid chatId or lastSeenMessageId'),
          '401': errorRef('Unauthorized'),
          '403': errorRef('Forbidden: not a chat member'),
          '404': errorRef('Chat or message not found'),
          '500': errorRef('Messaging failure'),
        },
      },
    },
  },
};

export const swaggerSpec = swaggerJsdoc({
  definition: swaggerDefinition,
  apis: [],
});

