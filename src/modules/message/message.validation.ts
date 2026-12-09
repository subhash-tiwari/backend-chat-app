import { z } from 'zod';
import { ApiError } from '../../utils/ApiError';

export const DEFAULT_MESSAGES_LIMIT = 20;
export const MAX_MESSAGES_LIMIT = 100;
export const MAX_MESSAGE_LENGTH = 5000;
export const MAX_CURSOR_LENGTH = 128;
export const MAX_DOCUMENT_ID_LENGTH = 128;

const firestoreDocumentIdSchema = (fieldName: string) =>
  z
    .string({ error: `${fieldName} is required` })
    .trim()
    .min(1, `${fieldName} must be a non-empty string`)
    .max(
      MAX_DOCUMENT_ID_LENGTH,
      `${fieldName} must not exceed ${MAX_DOCUMENT_ID_LENGTH} characters`,
    )
    .refine(
      (value) => !value.includes('/'),
      `${fieldName} must be a valid message document ID`,
    );

export const chatIdParamSchema = z.object({
  chatId: z
    .string({ error: 'chatId is required' })
    .trim()
    .uuid('chatId must be a valid UUID'),
});

export const chatAndMessageParamSchema = z.object({
  chatId: z
    .string({ error: 'chatId is required' })
    .trim()
    .uuid('chatId must be a valid UUID'),
  messageId: firestoreDocumentIdSchema('messageId'),
});

export const updateLastSeenSchema = z.object({
  lastSeenMessageId: firestoreDocumentIdSchema('lastSeenMessageId'),
});

export const sendMessageSchema = z.object({
  text: z
    .string({ error: 'text is required' })
    .trim()
    .min(1, 'Message text cannot be empty')
    .max(
      MAX_MESSAGE_LENGTH,
      `Message text must not exceed ${MAX_MESSAGE_LENGTH} characters`,
    ),
});

export const getMessagesQuerySchema = z.object({
  limit: z
    .preprocess((value) => {
      if (value === undefined || value === '') {
        return DEFAULT_MESSAGES_LIMIT;
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!/^\d+$/.test(trimmed)) {
          return Number.NaN;
        }
        return Number.parseInt(trimmed, 10);
      }
      return value;
    }, z
      .number({ error: 'limit must be a positive integer' })
      .int('limit must be a positive integer')
      .min(1, 'limit must be at least 1')
      .max(MAX_MESSAGES_LIMIT, `limit must not exceed ${MAX_MESSAGES_LIMIT}`))
    .default(DEFAULT_MESSAGES_LIMIT),
  cursor: z
    .string({ error: 'cursor must be a string' })
    .trim()
    .min(1, 'cursor must be a non-empty string')
    .max(
      MAX_CURSOR_LENGTH,
      `cursor must not exceed ${MAX_CURSOR_LENGTH} characters`,
    )
    .refine(
      (value) => !value.includes('/'),
      'cursor must be a valid message document ID',
    )
    .optional(),
});

const parseWithSchema = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const result = schema.safeParse(input);

  if (!result.success) {
    const errors = result.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'request',
      message: issue.message,
    }));

    throw ApiError.badRequest('Validation failed', { errors });
  }

  return result.data;
};

export const validateChatIdParam = (input: unknown): { chatId: string } =>
  parseWithSchema(chatIdParamSchema, input);

export const validateSendMessageInput = (input: unknown): { text: string } =>
  parseWithSchema(sendMessageSchema, input);

export const validateEditMessageInput = (input: unknown): { text: string } =>
  parseWithSchema(sendMessageSchema, input);

export const validateGetMessagesQuery = (
  input: unknown,
): { limit: number; cursor?: string } =>
  parseWithSchema(getMessagesQuerySchema, input);

export const validateChatAndMessageParams = (
  input: unknown,
): { chatId: string; messageId: string } =>
  parseWithSchema(chatAndMessageParamSchema, input);

export const validateUpdateLastSeenInput = (
  input: unknown,
): { lastSeenMessageId: string } =>
  parseWithSchema(updateLastSeenSchema, input);

