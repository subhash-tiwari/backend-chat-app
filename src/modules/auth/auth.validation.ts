import { z } from 'zod';
import { ApiError } from '../../utils/ApiError';
import type { LoginInput, RegisterInput } from './auth.types';

export const registerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Name must be at least 2 characters')
    .max(100, 'Name must not exceed 100 characters'),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email('Invalid email address')
    .max(255, 'Email must not exceed 255 characters'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must not exceed 128 characters'),
});

export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email('Invalid email address')
    .max(255, 'Email must not exceed 255 characters'),
  password: z
    .string()
    .min(1, 'Password is required')
    .max(128, 'Password must not exceed 128 characters'),
});

const parseWithSchema = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const result = schema.safeParse(input);

  if (!result.success) {
    const errors = result.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      message: issue.message,
    }));

    throw ApiError.badRequest('Validation failed', { errors });
  }

  return result.data;
};

export const validateRegisterInput = (input: unknown): RegisterInput =>
  parseWithSchema(registerSchema, input);

export const validateLoginInput = (input: unknown): LoginInput =>
  parseWithSchema(loginSchema, input);

