import morgan from 'morgan';
import { env } from '../config/env';

// Standard Morgan formats ('dev' / 'combined') log request metadata only and
// never log request bodies, Authorization headers, or credentials.
export const requestLogger = morgan(env.isProduction ? 'combined' : 'dev', {
  skip: () => env.isTest,
});

