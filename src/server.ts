import { Server } from 'node:http';
import { env } from './config/env';
import { initDatabase, sequelize } from './database';
import app from './app';

const SHUTDOWN_TIMEOUT_MS = 10_000;

let server: Server | undefined;
let isShuttingDown = false;
let closeDatabasePromise: Promise<void> | undefined;

const closeDatabase = async (): Promise<void> => {
  if (!closeDatabasePromise) {
    closeDatabasePromise = sequelize.close().then(() => {
      console.info('Database connection closed cleanly.');
    });
  }

  return closeDatabasePromise;
};

const shutdown = (signal: NodeJS.Signals): void => {
  if (isShuttingDown) {
    console.info(`Received ${signal}, shutdown already in progress.`);
    return;
  }

  isShuttingDown = true;
  let timedOut = false;

  console.info(`Received ${signal}. Starting graceful shutdown...`);

  const forceShutdownTimer = setTimeout(() => {
    timedOut = true;
    console.warn(
      `Graceful shutdown timed out after ${SHUTDOWN_TIMEOUT_MS}ms.`,
    );

    if (server && typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }

    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);

  forceShutdownTimer.unref();

  const finishShutdown = async (exitCode = 0): Promise<void> => {
    try {
      await closeDatabase();

      if (timedOut) {
        return;
      }

      clearTimeout(forceShutdownTimer);
      if (exitCode === 0) {
        console.info('Application shut down cleanly.');
      }
      process.exit(exitCode);
    } catch (error) {
      if (timedOut) {
        return;
      }

      clearTimeout(forceShutdownTimer);
      console.error(
        'Database shutdown failed:',
        error instanceof Error ? error.message : 'Unknown error',
      );
      process.exit(1);
    }
  };

  if (!server) {
    void finishShutdown(0);
    return;
  }

  try {
    server.close((error) => {
      if (timedOut) {
        return;
      }

      if (error) {
        console.error('Error while closing HTTP server:', error.message);
        void finishShutdown(1);
        return;
      }

      console.info('HTTP server closed cleanly.');
      void finishShutdown(0);
    });
  } catch (error) {
    console.error(
      'Failed to initiate HTTP server shutdown:',
      error instanceof Error ? error.message : 'Unknown error',
    );
    void finishShutdown(1);
  }
};

const startServer = async (): Promise<void> => {
  try {
    await sequelize.authenticate();
    initDatabase();

    console.info('PostgreSQL connection established successfully.');

    if (isShuttingDown) {
      return;
    }

    const httpServer = app.listen(env.port, () => {
      console.info(
        `Server listening on port ${env.port} in ${env.nodeEnv} mode`,
      );
    });

    server = httpServer;

    httpServer.on('error', (error: Error) => {
      if (isShuttingDown) {
        return;
      }

      console.error('HTTP server failed:', error.message);
      isShuttingDown = true;

      void closeDatabase()
        .catch((closeError: unknown) => {
          console.error(
            'Failed to close database connection:',
            closeError instanceof Error ? closeError.message : 'Unknown error',
          );
        })
        .finally(() => {
          process.exit(1);
        });
    });
  } catch (error) {
    if (isShuttingDown) {
      return;
    }

    console.error(
      'Failed to start application:',
      error instanceof Error ? error.message : 'Unknown error',
    );

    try {
      await closeDatabase();
    } catch (closeError) {
      console.error(
        'Failed to close database connection:',
        closeError instanceof Error ? closeError.message : 'Unknown error',
      );
    }

    process.exit(1);
  }
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

void startServer();
