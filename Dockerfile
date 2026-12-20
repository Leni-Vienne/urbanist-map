FROM oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS runtime
WORKDIR /home/bun/app
ENV NODE_ENV=production

FROM runtime AS sources
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY tsconfig.json ./
COPY shared ./shared
COPY back/src ./back/src

FROM sources AS build
RUN bun --no-env-file test --aot ./back/src/app.test.ts ./back/src/routes/tiles.test.ts
RUN bun run build-back
RUN bun build back/src/scripts/migrate.ts --target=bun --outfile=migrate.js

FROM sources AS import-build
RUN bun build back/src/scripts/import-osm.ts back/src/scripts/filterOsmAreal.ts \
    --target=bun --outdir=dist --entry-naming='[name].ts'

FROM python:3.13-slim AS osm-importer
RUN apt-get update && apt-get install -y --no-install-recommends curl osmium-tool \
    && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir osmium==4.4.0 shapely==2.1.2
COPY --from=oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY --from=import-build /home/bun/app/dist/ back/src/scripts/
COPY scripts/osm-extract/ scripts/osm-extract/
RUN chmod +x scripts/osm-extract/*.sh && python3 -m unittest discover -s scripts/osm-extract > /dev/null
USER 1000:1000
CMD ["scripts/osm-extract/update_daily.sh", "/data/planet-latest_proposed.osm.pbf", "--import"]

FROM runtime AS backend
COPY --from=build /home/bun/app/server.aot /home/bun/app/migrate.js ./
COPY back/drizzle ./drizzle
USER bun
CMD ["bun", "--aot-program-file", "./server.aot"]
