import cors, { type CorsOptions } from 'cors';
import express, { type Application, type Request, type Response } from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env';
import { swaggerSpec } from './config/swagger';
import { errorHandler } from './middlewares/errorHandler';
import { notFoundHandler } from './middlewares/notFoundHandler';
import { apiRateLimiter } from './middlewares/rateLimiter';
import { requestLogger } from './middlewares/requestLogger';
import authRouter from './modules/auth/auth.routes';
import chatRouter from './modules/chat/chat.routes';
import messageRouter from './modules/message/message.routes';
import { ApiError } from './utils/ApiError';

const app: Application = express();

app.disable('x-powered-by');

const corsOptions: CorsOptions = {
  origin: (origin, callback) => {
    if (!origin || env.corsOrigins.includes(origin)) {
      callback(null, true);
      return;
    }

    callback(
      new ApiError(403, 'Origin not allowed by CORS', {
        code: 'CORS_FORBIDDEN',
      }),
    );
  },
  credentials: true,
  optionsSuccessStatus: 204,
};

// 1. Security HTTP headers
app.use(helmet());

// 2. HTTP request logging (metadata only; logs all requests including 403/429)
app.use(requestLogger);

// 3. Origin allowlist enforcement before rate-limiting or body parsing
app.use(cors(corsOptions));

// 4. General API rate limiting before body parsing and route execution
app.use(apiRateLimiter);

// 5. Bounded request body parsing
app.use(express.json({ limit: env.jsonBodyLimit }));
app.use(express.urlencoded({ extended: true, limit: env.jsonBodyLimit }));

// 6. Health check & API documentation routes
app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({
    success: true,
    data: {
      status: 'ok',
      environment: env.nodeEnv,
      uptime: Number(process.uptime().toFixed(3)),
      timestamp: new Date().toISOString(),
    },
  });
});

app.get('/api-docs.json', (_req: Request, res: Response) => {
  res.status(200).json(swaggerSpec);
});

app.use(
  '/api-docs',
  swaggerUi.serve,
  swaggerUi.setup(swaggerSpec, {
    customSiteTitle: 'Chat Backend API Docs',
  }),
);

// 7. Feature routes
app.use('/api/v1/auth', authRouter);
app.use('/api/v1', chatRouter);
app.use('/api/v1/chat', messageRouter);

// 8. Centralized 404 and error handling (must be registered last)
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
