FROM oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS runtime
WORKDIR /home/bun/app
ENV NODE_ENV=production

FROM runtime AS build
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY tsconfig.json ./
COPY shared ./shared
COPY back/src ./back/src
RUN bun --no-env-file test --aot ./back/src/app.test.ts ./back/src/routes/tiles.test.ts
RUN bun run build-back
RUN bun build back/src/scripts/migrate.ts --target=bun --outfile=migrate.js

FROM runtime
COPY --from=build /home/bun/app/server.aot /home/bun/app/migrate.js ./
COPY back/drizzle ./drizzle
USER bun
CMD ["bun", "--aot-program-file", "./server.aot"]
