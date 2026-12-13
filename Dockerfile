# ============================================================
# Konomi Web — Multi-stage Docker build (all-in-one)
# ============================================================

# ── Stage 1: Build ──────────────────────────────────────────
# Same Debian release as the runtime (oven/bun:1-debian is trixie): the native
# addons link against this stage's glibc, libpng, libwebp and libturbojpeg and
# have to load against the runtime's copies.
FROM node:22-trixie AS builder

RUN curl -fsSL https://bun.sh/install | bash
ENV PATH="/root/.bun/bin:$PATH"

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    libpng-dev libwebp-dev zlib1g-dev libturbojpeg0-dev \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /build

COPY package.json bun.lock bunfig.toml ./
COPY src/core/package.json src/core/
COPY src/server/package.json src/server/
COPY src/web/package.json src/web/
COPY src/app/package.json src/app/

RUN npm install -g node-gyp && bun install --frozen-lockfile

COPY . .

# Build native addons
ENV LIBPNG_ROOT=/usr
ENV LIBWEBP_ROOT=/usr
ENV LIBJPEG_ROOT=/usr
RUN node scripts/build-native.mjs

# Generate Prisma clients
# - server: MariaDB client, used with KONOMI_DB=mariadb / external
# - sqlite: the client core opens with KONOMI_DB=sqlite (through the server's
#   bun:sqlite driver); src/core/lib/db.ts also imports it statically
RUN bun run db:generate:server && bun run db:generate

# Build web frontend
RUN bun run build:web

# The bundled prompts.db is in WAL mode. The runtime opens it read-only from
# an image path the app user cannot write to, where SQLite cannot create the
# -shm file a WAL database needs, so this copy switches to a rollback journal.
RUN bun -e "const { Database } = require('bun:sqlite'); const db = new Database('database/prompts.db'); db.exec('PRAGMA journal_mode = DELETE'); db.close();"

# Production deps + aggressive pruning
RUN rm -rf node_modules && bun install --frozen-lockfile --production --ignore-scripts \
  # ── Prisma: mysql and sqlite WASM only ──
  # (the SQLite client imports query_compiler_fast_bg.sqlite.*; deleting it
  # breaks KONOMI_DB=sqlite on the first query)
  && rm -rf node_modules/prisma \
            node_modules/@prisma/engines \
            node_modules/@prisma/studio-core \
            node_modules/@prisma/fetch-engine \
            node_modules/@prisma/dev \
            node_modules/@prisma/get-platform \
            node_modules/@prisma/adapter-better-sqlite3 \
  && find node_modules/@prisma/client/runtime -name "*.map" -delete \
  && find node_modules/@prisma/client/runtime -name "*sqlserver*" -delete \
  && find node_modules/@prisma/client/runtime -name "*postgresql*" -delete \
  && find node_modules/@prisma/client/runtime -name "*cockroachdb*" -delete \
  && find node_modules/@prisma/client/runtime -name "*wasm-compiler*" -delete \
  && find node_modules/@prisma/client/runtime -name "*index-browser*" -delete \
  && rm -rf node_modules/@prisma/client/generator-build \
  # ── Remove packages not needed at runtime ──
  && rm -rf node_modules/typescript \
            node_modules/better-sqlite3 \
            node_modules/effect \
            node_modules/@electric-sql \
            node_modules/fast-check \
            node_modules/chevrotain \
            node_modules/hono \
            node_modules/remeda \
            node_modules/lodash \
            node_modules/@types \
            node_modules/valibot \
            node_modules/jiti \
            node_modules/sharp \
            node_modules/@img \
  # ── Strip junk from all remaining modules ──
  && find node_modules -name "*.d.ts" -delete \
  && find node_modules -name "*.d.mts" -delete \
  && find node_modules -name "*.map" -delete \
  # Bun-prebuilt files ("// @bun", e.g. prisma-adapter-bun-sqlite) load their
  # source map on import and warn at every start once the .map is gone
  && grep -rl --include="*.js" "^// @bun" node_modules | xargs -r sed -i '/^\/\/# sourceMappingURL=/d' \
  && find node_modules \( -name "README*" -o -name "CHANGELOG*" -o -name "LICENSE*" \) -delete \
  && find node_modules \( -name "test" -o -name "tests" -o -name "docs" -o -name ".github" \) -type d -exec rm -rf {} + 2>/dev/null \
  ; \
  # ── Stubs for packages imported by core but unused at runtime ──
  # (core's default SQLite driver; the server swaps in bun:sqlite)
  mkdir -p node_modules/better-sqlite3 && \
  printf '{"name":"better-sqlite3","main":"index.js"}' > node_modules/better-sqlite3/package.json && \
  printf 'module.exports=function(){throw new Error("stub")}' > node_modules/better-sqlite3/index.js && \
  mkdir -p node_modules/@prisma/adapter-better-sqlite3 && \
  printf '{"name":"@prisma/adapter-better-sqlite3","main":"index.js"}' > node_modules/@prisma/adapter-better-sqlite3/package.json && \
  printf 'module.exports.PrismaBetterSqlite3=function(){throw new Error("stub")}' > node_modules/@prisma/adapter-better-sqlite3/index.js && \
  echo "Pruning complete"

# ── Stage 2: Runtime ────────────────────────────────────────
FROM oven/bun:1-debian AS runtime

# - libpng / libwebp / libturbojpeg: the shared libraries the native addons
#   were linked against in the builder
# - mariadb-*-core: mariadbd, mariadb-install-db, mariadb-upgrade and the
#   mariadb client only (mariadb-server would add galera, perl, rsync, ...).
#   Only started for KONOMI_DB=mariadb, or auto on a /config with MariaDB data.
# - tini as PID 1, gosu for the PUID/PGID switch, tzdata so TZ applies
RUN apt-get update && apt-get install -y --no-install-recommends \
    libpng16-16t64 libwebp7 libturbojpeg0 \
    mariadb-server-core mariadb-client-core \
    tini gosu tzdata ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  # The core packages do not create the account mariadbd runs as
  && (getent group mysql || groupadd --system mysql) \
  && (getent passwd mysql || useradd --system --gid mysql --no-create-home \
        --home-dir /nonexistent --shell /usr/sbin/nologin mysql)

WORKDIR /app

COPY --from=builder /build/package.json ./
COPY --from=builder /build/src/core/ ./src/core/
COPY --from=builder /build/src/server/ ./src/server/
COPY --from=builder /build/out/web/ ./out/web/
COPY --from=builder /build/src/web/package.json ./src/web/
COPY --from=builder /build/src/app/package.json ./src/app/
COPY --from=builder /build/prebuilds/ ./prebuilds/
COPY --from=builder /build/generated/ ./generated/
COPY --from=builder /build/node_modules/ ./node_modules/
COPY --from=builder /build/prisma/ ./prisma/
# Read-only, outside /config, so an image update also updates the tag DB
COPY --from=builder /build/database/prompts.db ./resources/prompts.db

COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

ENV KONOMI_PORT=3000
ENV KONOMI_HOST=0.0.0.0
ENV KONOMI_DATA_ROOT=/images
ENV KONOMI_USER_DATA=/config
ENV KONOMI_PROMPTS_DB_PATH=/app/resources/prompts.db
ENV DATABASE_URL=mysql://konomi:konomi@127.0.0.1:3306/konomi
# Every setting an operator may change is declared here, so container UIs that
# list an image's variables (Synology Container Manager) show them.
# PUID/PGID are required and declared empty: entrypoint.sh refuses to start
# until they name the host UID/GID that owns the mounted /images.
ENV PUID="" \
    PGID=""
# Optional (README → Docker): file mode mask for files the app creates,
# server log level, metadata/pHash worker threads (empty = 4–8 by CPU count),
# the database (auto = SQLite on a new /config, the built-in MariaDB on one
# that already holds MariaDB data; sqlite | mariadb | external), and the
# built-in MariaDB's InnoDB buffer pool.
ENV TZ=Asia/Seoul \
    UMASK=022 \
    KONOMI_LOG_LEVEL=info \
    KONOMI_WORKER_THREADS="" \
    KONOMI_DB=auto \
    KONOMI_DB_BUFFER_POOL_SIZE=128M

RUN mkdir -p /images /config

EXPOSE 3000
VOLUME ["/images", "/config"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.KONOMI_PORT || 3000) + '/api/folders').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

ENTRYPOINT ["tini", "--", "/entrypoint.sh"]
CMD ["bun", "src/server/index.ts"]
