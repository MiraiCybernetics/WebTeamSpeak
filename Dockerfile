FROM node:22-alpine AS dependencies
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    PORT=5173 \
    DB_PATH=/app/data/db.json
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY package*.json ./
COPY src ./src
COPY public ./public
COPY README.md ./README.md
RUN mkdir -p /app/data && chown -R node:node /app
USER node
EXPOSE 5173
CMD ["node", "src/server.js"]
