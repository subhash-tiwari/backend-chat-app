import type { SafeUser } from '../modules/auth/auth.types';

declare global {
  namespace Express {
    interface Request {
      user?: SafeUser;
    }
  }
}

export {};

