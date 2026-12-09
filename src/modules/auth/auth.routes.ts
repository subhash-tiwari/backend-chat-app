import { Router } from 'express';
import { env } from '../../config/env';
import { authenticate } from '../../middlewares/authenticate';
import { createRateLimiter } from '../../middlewares/rateLimiter';
import { getMe, login, register } from './auth.controller';

const authRateLimiter = createRateLimiter({
  windowMs: env.rateLimit.windowMs,
  limit: env.isTest ? 1000 : 20,
  message: 'Too many authentication attempts, please try again later.',
});

const authRouter = Router();

authRouter.post('/register', authRateLimiter, register);
authRouter.post('/login', authRateLimiter, login);
authRouter.get('/me', authenticate, getMe);

export default authRouter;

