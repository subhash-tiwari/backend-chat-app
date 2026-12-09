require('dotenv').config();

const requiredEnvVars = [
  'DB_HOST',
  'DB_PORT',
  'DB_NAME',
  'DB_USER',
  'DB_PASSWORD',
];

const missing = requiredEnvVars.filter((key) => {
  const value = process.env[key];
  return typeof value !== 'string' || value.length === 0;
});

if (missing.length > 0) {
  throw new Error(
    `Missing required database environment variables: ${missing.join(', ')}`,
  );
}

const port = Number(process.env.DB_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('DB_PORT must be a valid integer between 1 and 65535');
}

const baseConfig = {
  username: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  host: process.env.DB_HOST,
  port,
  dialect: 'postgres',
};

module.exports = {
  development: {
    ...baseConfig,
  },
  test: {
    ...baseConfig,
    logging: false,
  },
  production: {
    ...baseConfig,
    logging: false,
  },
};

