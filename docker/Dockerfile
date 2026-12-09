# Stage 1: Build TypeScript sources
FROM node:24-slim AS builder

WORKDIR /app

# Install all dependencies reproducibly for compilation
COPY package.json package-lock.json ./
RUN npm ci

# Copy TypeScript config and source code, then compile
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Stage 2: Production runtime image
FROM node:24-slim AS runner

WORKDIR /app
ENV NODE_ENV=production

# Prepare /app owned by non-root node user so npm ci and COPY avoid duplicate chown layers
RUN chown node:node /app
USER node

# Install only production dependencies reproducibly
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy compiled JavaScript output and Sequelize CLI migration runtime files
COPY --chown=node:node --from=builder /app/dist ./dist
COPY --chown=node:node .sequelizerc ./
COPY --chown=node:node src/database/config.js ./src/database/config.js
COPY --chown=node:node src/database/migrations ./src/database/migrations
COPY --chown=node:node src/database/seeders ./src/database/seeders

EXPOSE 4000

CMD ["node", "dist/server.js"]
