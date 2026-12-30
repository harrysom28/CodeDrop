# Build from the repo root: docker build -f server/Dockerfile .
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared ./packages/shared
COPY server ./server
RUN npm ci --omit=dev --workspace=codedrop-server

FROM deps AS build
RUN npm ci --workspace=codedrop-server && npm run build --workspace=codedrop-server

FROM node:22-alpine
WORKDIR /app/server
ENV NODE_ENV=production
COPY --from=deps /app/node_modules /app/node_modules
COPY --from=deps /app/packages /app/packages
COPY --from=deps /app/server/node_modules ./node_modules
COPY --from=build /app/server/dist ./dist
COPY server/package.json ./
EXPOSE 4000
CMD ["node", "dist/index.js"]
