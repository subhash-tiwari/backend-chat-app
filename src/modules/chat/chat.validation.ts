import { z } from 'zod';
import { ApiError } from '../../utils/ApiError';

export const createDirectChatSchema = z.object({
  recipientId: z
    .string({ error: 'recipientId is required' })
    .trim()
    .uuid('recipientId must be a valid UUID'),
});

export const userIdParamSchema = z.object({
  userId: z
    .string({ error: 'userId is required' })
    .trim()
    .uuid('userId must be a valid UUID'),
});

export const createGroupChatSchema = z.object({
  memberIds: z
    .array(
      z
        .string({ error: 'Each memberId must be a UUID' })
        .trim()
        .uuid('Each memberId must be a valid UUID'),
      { error: 'memberIds must be an array of UUIDs' },
    )
    .min(2, 'At least two distinct memberIds are required')
    .max(100, 'memberIds cannot exceed 100 users')
    .refine(
      (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
      'memberIds must not contain duplicate user IDs',
    ),
});

export const chatIdParamSchema = z.object({
  chatId: z
    .string({ error: 'chatId is required' })
    .trim()
    .uuid('chatId must be a valid UUID'),
});

export const addGroupMemberSchema = z.object({
  userId: z
    .string({ error: 'userId is required' })
    .trim()
    .uuid('userId must be a valid UUID'),
});

export const removeGroupMemberParamSchema = z.object({
  chatId: z
    .string({ error: 'chatId is required' })
    .trim()
    .uuid('chatId must be a valid UUID'),
  userId: z
    .string({ error: 'userId is required' })
    .trim()
    .uuid('userId must be a valid UUID'),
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

export const validateCreateDirectChatInput = (
  input: unknown,
): { recipientId: string } => parseWithSchema(createDirectChatSchema, input);

export const validateUserIdParam = (input: unknown): { userId: string } =>
  parseWithSchema(userIdParamSchema, input);

export const validateCreateGroupChatInput = (
  input: unknown,
): { memberIds: string[] } => parseWithSchema(createGroupChatSchema, input);

export const validateChatIdParam = (input: unknown): { chatId: string } =>
  parseWithSchema(chatIdParamSchema, input);

export const validateAddGroupMemberInput = (
  input: unknown,
): { userId: string } => parseWithSchema(addGroupMemberSchema, input);

export const validateRemoveGroupMemberParams = (
  input: unknown,
): { chatId: string; userId: string } =>
  parseWithSchema(removeGroupMemberParamSchema, input);

