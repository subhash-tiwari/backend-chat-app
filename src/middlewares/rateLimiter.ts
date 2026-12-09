import rateLimit, { type RateLimitRequestHandler } from 'express-rate-limit';
import { env } from '../config/env';

export interface RateLimiterConfig {
  windowMs?: number;
  limit?: number;
  message?: string;
}

export const createRateLimiter = (
  config: RateLimiterConfig = {},
): RateLimitRequestHandler => {
  const message =
    config.message ?? 'Too many requests, please try again later.';

  return rateLimit({
    windowMs: config.windowMs ?? env.rateLimit.windowMs,
    limit: config.limit ?? env.rateLimit.max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        error: {
          code: 'TOO_MANY_REQUESTS',
          message,
        },
      });
    },
  });
};

export const apiRateLimiter = createRateLimiter();

