# AGENTS.md

Guidance for coding agents working in this repository.

## Package Manager
- Use **bun** (not npm or yarn)

## Commands
```bash
bun run dev          # Start dev server (Electron + Vite HMR)
bun run build        # Typecheck + build for production
bun run build:win    # Build Windows installer
bun run typecheck    # Run both node + web typechecks
bun run typecheck:server  # Server typecheck (needs db:generate:server first; not part of typecheck/build)
bun run lint         # ESLint
bun run db:migrate   # Run Prisma migrations (app must be closed first — SQLite locks)
bun run db:generate  # Regenerate Prisma client after schema changes
bun run db:init      # Delete the dev user-data directory (konomi-dev; --dry-run to preview)
bun run test:backend   # Vitest backend suite (run under Electron's Node)
bun run test:frontend  # Vitest frontend suite
bun run test:server    # Vitest server suite
bun run test:server-bun  # bun test suite (tests/server-bun): the server's bun:sqlite mode
bun run dev:server   # Web server with --watch (bun)
bun run dev:web      # Vite dev server for the web frontend
bun run dev:web:all  # dev:server + dev:web together
bun run build:web    # Build the web frontend into out/web (served by the web server)
bun run db:generate:server  # Regenerate the MariaDB Prisma client
bun run db:migrate:server   # Prisma migrate dev against MariaDB
bun run db:push:server      # Prisma db push against MariaDB
bun run prebuild:native     # Build the native addons (konomi-image, webp-alpha)
bun run format       # Prettier
```

## Project
- Electron-vite + React + TypeScript + Prisma (SQLite via better-sqlite3)
- Image gallery app: supports NovelAI, Stable Diffusion WebUI, ComfyUI and Midjourney PNG metadata (NovelAI also from WebP), search, favorites, folder filtering

## Architecture

### Process Model
- **Core library** (`src/core/`, `@konomi/core`) — Platform-agnostic business logic, shared between Desktop (Electron) and Web (Fastify) backend
- **Desktop app** (`src/app/`) — Electron main/preload/renderer
  - **Main process** (`src/app/main/`) — Window management, IPC registration, protocol handler, file dialogs
  - **Utility process** (`src/app/main/utility.ts`) — All DB/scanning/hashing work runs here via `utilityProcess.fork()`
  - **Preload** (`src/app/preload/`) — contextBridge IPC bridge between renderer and main
  - **Renderer** (`src/app/renderer/`) — Electron entry only (`index.html`, `src/main.tsx`, `src/api-impl.ts` wraps the preload `window.*` API as `KonomiApi`); the React UI it mounts is `src/web/`
- **Web frontend** (`src/web/`, alias `@/`) — React UI shared by the Electron renderer and the browser build (`src/web/main.tsx` + `browser-api.ts`, which talks to the web server over HTTP + WebSocket)
- **Web server** (`src/server/`) — Fastify + WebSocket backend for self-hosted (NAS/home server) deployments; see [web server section](#web-server-srcserver) below

### Core Library (`src/core/`)
- **DI pattern**: factory functions (`createService(deps)`) with closure-based dependency injection — no DI framework
- **Prisma directly**: services depend on concrete Prisma repo types (`ImageRepo`, `FolderRepo`, etc.) from `src/core/lib/repositories/` — no abstract interfaces
- **Adapter interfaces**: `SearchStatsAdapter`, `IgnoredDuplicateAdapter`, `SimilarityCacheAdapter` for infra-specific operations
- **`@core/*` path alias**: configured in tsconfig + Vite + vitest for clean imports
- Services: `scan-service`, `folder-service`, `category-service`, `prompt-builder-service`, `nai-gen-service`
- Pure algorithms: `similarity.ts` (hamming, Jaccard, hybrid scoring), `scanner.ts`, `token.ts`

### IPC Flow
```
Renderer → window.image.scan()
  → ipcRenderer.invoke("image:scan")
  → ipcMain.handle → bridge.request("image:scan", { detectDuplicates })
  → UtilityProcess message → handleRequest switch
  → scanService.scanAll() → sender.send("image:batch", ...)
  → bridge forwards push event → webContents.send("image:batch", ...)
  → ipcRenderer.on("image:batch") → React state update
  → scan reply → ipcMain handler sends event.sender.send("image:scanSettled", requestId)
    before returning the reply
  → preload `scan()` resolves only after both the reply and its "image:scanSettled"
```
- The renderer can receive an invoke reply **before** pushes sent earlier
  (reply and `webContents.send` are not ordered against each other; pushes are
  ordered among themselves). `image:scanSettled` travels behind the scan's own
  pushes, so `window.image.scan()` settles only after every push that scan
  emitted (`image:batch`, `image:scanSkipped`, `image:scanFolder`, ...) has been
  dispatched — the same guarantee `browser-api.scanAndWait` gets from the single
  WebSocket. Without it the boot scan's last batch can reach `onBatch` after
  `runScan` has cleared `scanningRef` (false "새 이미지" banner, extra
  `listSubdirectories` / `getSearchPresetStats`).
- `requestId` is generated in preload (per-document random scope + counter) and
  echoed only to the requesting webContents; a rejected invoke rejects `scan()`
  at once without waiting for the push.

### UtilityBridge (`src/app/main/bridge.ts`)
- `bridge.request(type, payload)` — sends request to utility process, returns Promise
- Push events (messages with `event` field) are forwarded to renderer via `webContents.send()`
- Started with `bridge.start(utilityPath)` inside `app.whenReady()`
- Passes `KONOMI_USER_DATA` + `KONOMI_MIGRATIONS_PATH` (`<appPath>/prisma/migrations/sqlite`) + `KONOMI_PREBUILDS_PATH` (native addon prebuilds: `<resourcesPath>/app.asar.unpacked/prebuilds` when packaged, `<appPath>/prebuilds` in dev) env vars to utility process
- Also passes `UV_THREADPOOL_SIZE` — the libuv pool that runs the scan's `fs.stat` / `opendir`: `"8"` unless the launching environment already has a non-empty value (an empty one counts as unset). Utility process only; the main process keeps libuv's default 4 and `src/server` is not affected. On Windows, libuv gives pool threads an 8 MB stack (libuv's `src/threadpool.c`, `init_threads`). Before libuv 1.53, `uv_thread_create_ex` passes that size to `_beginthreadex` as the commit size, so each thread above the default 4 commits another 8 MB; from 1.53 it adds `STACK_SIZE_PARAM_IS_A_RESERVATION` and the size is only reserved. Which applies depends on the bundled Electron's `process.versions.uv` (1.51.0 in Electron 39.8.0)

## Key Files

### Core (`src/core/`)
- `src/core/types/repository.ts` — Entity types (`ImageEntity`, `FolderEntity`, etc.) and data shapes (`ImageUpsertData`, `SearchStatSource`)
- `src/core/types/image-meta.ts` — `ImageMeta` type shared across metadata readers
- `src/core/types/event-sender.ts` — `EventSender` interface for push events
- `src/core/lib/repositories/` — Prisma repo implementations; each exports a concrete type (`ImageRepo`, `FolderRepo`, `CategoryRepo`, `NaiConfigRepo`, `PromptRepo`)
- `src/core/lib/db.ts` — Prisma client singleton; custom migration runner (reads `.sql` files from `KONOMI_MIGRATIONS_PATH`); uses `process.env.KONOMI_USER_DATA` (NOT `electron.app`). The SQLite side goes through a `SqliteDriver` (`open` → `RawSqliteDb` for the WAL switch, the migration runner and `getRawDB()`; `createPrismaAdapter` for the writer/reader clients). Default: better-sqlite3 + `PrismaBetterSqlite3` (Electron, backend tests); konomi-server injects its `bun:sqlite` driver with `setSqliteDriver`, which throws once a SQLite connection is open. `RawSqliteDb` has no `pluck()` — read the column off the row. Known driver difference (pinned by `tests/shared/sqlite-raw-parity.ts`): better-sqlite3 binds an integral JS number as REAL, bun:sqlite as INTEGER — same stored value in INTEGER/REAL columns, different when the bound value is selected back or lands in a TEXT column
- `src/core/lib/image-infra.ts` — WorkerPool-backed metadata reader, file hashing, ignored duplicate path management
- `src/core/lib/search-stats-store.ts` — Prisma (SQLite / MariaDB) implementation of search stat CRUD (ImageSearchStat table); `applyImageSearchStatsMutations` (builds deltas from before/after rows) and `applyImageSearchStatDeltas` (already-folded deltas) both apply in one transaction. On MariaDB the `utf8mb4_unicode_ci` primary key can make two keys that differ as JS strings one row (`pokémon` / `pokemon`): increments and the rebuild's tag INSERT add into it (`ON DUPLICATE KEY UPDATE count = ImageSearchStat.count + VALUES(count)`), and a decrement chunk adds every matching delta (a sum of per-delta `CASE` terms). The SQLite statements do not use either form
- `src/core/lib/search-stats.ts` — pure search-stat logic: token-text extraction, delta building, tag-suggestion helpers, and the delta accumulator (`createStatDeltaAccumulator` / `accumulateStatMutation` / `getAccumulatedStatDeltas`; `buildStatDeltasFromMutations` is built on it). The accumulator keeps keys whose sum returns to 0 so a tag keeps the first spelling that touched it. A tag stat's `model` (its displayed spelling) is the spelling that created the row and stays while its count is above 0 (`COALESCE(NULLIF(model, ''), …)`); `rebuildImageSearchPresetStats`, which only runs while the tag table is empty, takes the first spelling it reads, so an incremental table and a rebuild agree on keys and counts but can differ on a tag's spelling. `extractTokenTexts` leaves out a tag longer than 700 UTF-16 units as written or lower-cased (`MAX_TAG_TEXT_LENGTH`, the MariaDB `VARCHAR(700)` of `key` and `model`) on both backends
- `src/core/lib/phash.ts` — pHash computation orchestration, similarity cache DDL/CRUD, IDF encoding
- `src/core/lib/prompts-db.ts` — bundled prompt-tag suggestion DB access (`prompts.db`)
- `src/core/lib/worker-pool.ts` — Generic `WorkerPool<T>` (lazy/eager modes, idle timeout for lazy pools only, typed results). A worker that dies — `error` (followed by `exit` on Node/Electron and Bun) or `exit` alone — is dropped whether busy or idle; its task resolves with the null result, and it is replaced only while work is queued, so an eager pool regrows on the next `run()`. A reply from a worker that no longer holds that task is ignored. No backoff: a worker that cannot boot costs one spawn per queued task, each resolving null
- `src/core/lib/nai.worker.ts` — Worker Thread: calls `readImageMetaForScan` (`image-infra.naiPool`: lazy, 10 s idle timeout, up to `worker-pool.defaultPoolSize()` workers — `KONOMI_WORKER_THREADS` when it is a positive integer, else `max(4, min(os.availableParallelism() - 1, 8))`; `phash.ts`'s eager `pHashPool` uses the same size)
- `src/core/lib/phash.worker.ts` — Worker Thread: computes pHash per image
- `src/core/lib/similarity-pairs.ts` — `computeAllPairsOffThread`: runs the native `computeAllPairs` (the similarity refresh's all-pairs pass, about 20 s for 20,000 images) in a one-shot `similarity.worker.ts` thread, so it stalls neither the server's event loop nor the utility's other IPC requests. The input is cloned, not transferred; a cancelled `CancelToken` (polled every 200 ms) terminates the worker and resolves `null` — `phash.ts` checks the signal before reading `null` as "no addon"; a worker that cannot run falls back to computing on the calling thread with a warning. `similarity.worker` is an electron-vite main entry like the other workers. Backend vitest cannot start a TypeScript worker, so `phash.test.ts` mocks this module; `tests/server-bun/similarity-worker.test.ts` covers the real thread
- `src/core/lib/konomi-image.ts` — Native addon wrapper: `computePHash`, `computeAllPairs`, `extractNaiLsb`, `resizePng`
- `src/core/lib/webp-alpha.ts` — Native addon wrapper: `decodeWebpAlpha`, `decodeWebpRgb`, `resizeWebp`
- `src/core/lib/path-key.ts` — `normalizePathKey`: the one comparison key for "is this the same file?" (trailing slash everywhere; separators and case on win32 only). String fold, not a filesystem lookup — `app/main/lib/path-guard` keeps its own `realpath`-based fold for protocol authorization
- `src/core/lib/duplicate-detect.ts` — duplicate detection primitives (size bucketing, signature bucketing, group assembly) shared by `duplicate-service` and `scan-service`'s pre-scan
- `src/core/types/adapters.ts` — `SearchStatsAdapter`, `SimilarityCacheAdapter`, `IgnoredDuplicateChecker`/`IgnoredDuplicateAdapter`; declared once here so services do not each export a drifting copy. `SearchStatsAdapter` has `applyMutations` (duplicate-service) and `applyDeltas` (scan-service). Exception: `image-service` still declares its own `applyMutations`-only `SearchStatsAdapter`; the Electron and server wiring pass one object with both methods to all three services
- `src/core/lib/similarity.ts` — pure similarity algorithms: hamming distance, Jaccard, hybrid scoring, threshold config
- `src/core/lib/scanner.ts` — PNG/WebP walker (`walkImageFiles`, `opendir` with `bufferSize` 256; `scanImageFiles`, `countImageFiles`) + `withConcurrency` with `CancelToken` support
- `src/core/lib/token.ts` — parses prompt strings into tokens
- `src/core/lib/image-meta.ts` — `readImageMeta` dispatcher (PNG: WebUI → ComfyUI → Midjourney → NAI; WebP: NAI)
- `src/core/lib/nai.ts` — NAI steganography parser (tEXt + native LSB + WebP alpha)
- `src/core/lib/webui.ts` — SD WebUI PNG tEXt chunk parser
- `src/core/lib/midjourney.ts` — Midjourney PNG text/XMP metadata parsing
- `src/core/lib/comfyui.ts` — ComfyUI PNG metadata: walks the API prompt graph in the `prompt` text chunk, falls back to `workflow` widget values
- `src/core/lib/png-meta.ts` — shared PNG chunk/text helpers used by metadata readers
- `src/core/lib/logger.ts` — logging utilities
- `src/core/services/scan-service.ts` — `createScanService`: scan coordinator (`scanAll`, `scanOne`), duplicate detection. `syncFolder` writes changed files in batches of up to `BATCH_SIZE` (100) rows, one `upsertBatch` transaction each (32-row INSERT chunks inside), and pushes one `image:batch` per batch. Search-stat before rows are read before each `upsertBatch`, and the before/after pairs are folded into a delta accumulator only once it commits — a mid-walk batch whose write fails is rolled back, skipped by `processFile` and retried by the next scan, with no stats; a stale-row chunk is folded once its `deleteByIds` resolves. The deltas are applied once per target, in one transaction, after the folder's steps: when it finishes, on a cancelled scan (for the rows it wrote), and when the final flush or a stale-row step throws (for what committed before it) — that error is then rethrown (an apply failure after it is only logged), Phase 4 is skipped and `scanAll` skips the remaining targets. The progress denominator comes from `Folder.lastScanFileCount` per target, with a counting walk only where there is no usable count (see `image:scanProgress` under Push Events), so a boot scan walks each folder once. With the `keepRowsWhenRootEmpty` dep (server only), a whole-folder walk that finds no file under a root holding rows neither prunes nor stores the count
- `src/core/services/folder-service.ts` — `createFolderService`: CRUD, subfolder paths, stats
- `src/core/services/category-service.ts` — `createCategoryService`: CRUD + `seedBuiltins`, `addImagesByPrompt`
- `src/core/services/prompt-builder-service.ts` — `createPromptBuilderService`: prompt group/token CRUD + reorder + builtin seeding
- `src/core/services/nai-gen-service.ts` — `createNaiGenService`: NAI API config, validation, streaming generation
- `src/core/services/similarity-service.ts` — `createSimilarityService`: union-find clustering, group cache, reason assembly
- `src/core/services/image-service.ts` — `createImageService`: listing, rescan metadata, `registerExternalPath` for direct (watcher-free) registration of in-app generated files
- `src/core/services/duplicate-service.ts` — `createDuplicateService`: SHA-1 based duplicate detection
- `src/core/services/prompt-tag-service.ts` — `createPromptTagService`: prompt-tag suggestions from bundled DB
- `src/core/services/maintenance-service.ts` — `createMaintenanceService`: debounced background analysis runner (`computeAllHashes` + similarity refresh) wired by both the utility process and the server; `scheduleAnalysis`, `runAnalysisNow`, cancel/resume, defers while a scan is active, pushes `image:analysisActive` / `image:hashProgress` / `image:similarityProgress`
- `src/core/services/background-tasks.ts` — `createBackgroundTasks`: cooperative cancellation for header-status work. `track(work)` hands each task a `CancelToken`; `run(work)` does the same and returns `null` if the task was cancelled; `cancel()` flips every live token (`image:cancelScan`, server `/api/images/scan/cancel`); `isCancelling()` is true while a cancelled task is still running
- `src/core/index.ts` — barrel exports for all core types, services, and functions

### Main process (`src/app/main/`)
- `src/app/main/index.ts` — app entry, registers `konomi://` protocol, window bounds persistence, syncs `prompts.db` to userData before bridge start; creates the main window right after `bridge.start()` (it does not wait for the utility or the path-guard warm-up)
- `src/app/main/bridge.ts` — UtilityBridge: request/response + push event forwarding; no request timeout by default (`KONOMI_BRIDGE_TIMEOUT_MS` sets a finite one, min 5s); `request`'s `timeoutMs` overrides it per request (`0` = none), and the timeout that applies restarts from the utility's ack; auto-restarts utility process on unexpected exit
- `src/app/main/utility.ts` — Utility process entry: `handleRequest` switch, wires core services with Prisma repos, cancel token management. No DB work at module load; see [DB Migration](#db-migration) for the readiness order
- `src/app/main/ipc.ts` — IPC handler registration (dialog/shell stay in main; DB/logic → bridge); `db:runMigrations` starts the path-guard warm-up (`warmManagedRootsCache`) only after the migrations succeed
- `src/app/main/lib/path-guard.ts` — managed-root and transient-path authorization for `konomi://` protocol
- `src/app/main/lib/updater.ts` — Electron auto-updater
### Preload & Renderer
- `src/app/preload/index.ts` + `index.d.ts` — `window.image / folder / dialog / db / nai / category / promptBuilder / appInfo` API. `index.d.ts` re-exports the shared data / API types from `src/web/api/data-types.ts` and `types.ts` (renderer code imports them as `@preload/index.d`). It also `import type`s every data type its `declare global` `Window` block names, so `window.*` is checked with the real types (e.g. `readNaiMeta` → `ImageMeta | null`, whose `seed` is a `string`). A name used in that block without an import still resolves to `any` silently — `skipLibCheck` hides the TS2304 in this `.d.ts`, and only `src/web/tsconfig.json` includes it — so add the import with the name
- `src/web/bootstrap-app.tsx` — pre-shell bootstrap: reads settings, runs `db.runMigrations()` (splash shows migration progress), then loads folders and mounts `App` after the splash minimum. If the migrations fail it stays on `AppSplash` in its failed state with the error and never loads folders or mounts `App`. The boot scan starts after `App` mounts, not here
- `src/web/App.tsx` — renderer composition root; wires controller hooks into presentational components
- `src/web/hooks/useSettings.ts` — localStorage settings with `DEFAULTS` export + `resetSettings`
- `src/web/hooks/useNaiGenSettings.ts` — localStorage NAI generation settings
- `src/web/hooks/useFolderController.ts` — top-level folder controller (stored folders, selection persistence, drag order)
- `src/web/hooks/useBrowseScope.ts` — active sidebar view, category selection, random-seed, gallery query fragment
- `src/web/hooks/useGalleryController.ts` — search text, sort/view mode, pagination, bulk-action query assembly
- `src/web/hooks/useImageActions.ts` — shared image commands (favorites, category, delete, generator handoff)
- `src/web/hooks/useGalleryImages.ts` — paged gallery refresh loop
- `src/web/hooks/useScanning.ts` — scan lifecycle and cancellation
- `src/web/hooks/useImageAnalysis.ts` — analysis run state (`image:analysisActive`), manual trigger (`runAnalysisNow`), similarity thresholds; scheduling lives in core `maintenance-service`
- `src/web/hooks/useSimilarImages.ts` — detail-drawer similar-image hydration + reason mapping
- `src/web/hooks/useAppShellState.ts` — active panel, sidebar width, first-run language screen, feature-tour gating
- `src/web/hooks/useSettingsAnalysisController.ts` — settings update/reset + hash-reset orchestration
- `src/web/hooks/useSearchPresetStats.ts` — cached resolution/model aggregates + rebuild progress
- `src/web/hooks/useImageWatchBootstrap.ts` — boot scan (`runAppInitialization`), batch/removal event subscriptions (`useImageEventSubscriptions`)
- `src/web/hooks/useAppAppearance.ts` — theme + language application, `isDarkTheme` derivation
- `src/web/hooks/useFolders.ts`, `useDuplicateResolutionDialog.ts` — folder management hooks
- `src/web/components/settings-view.tsx` — settings panel with per-setting reset buttons
- `src/web/components/token-chip.tsx` — single token editor chip with popover UI
- `src/web/components/token-container.tsx` — token collection with drag-and-drop reordering
- `src/web/components/prompt-input.tsx` — raw-first prompt editor with optional Block mode, `@{...}` group autocomplete, overlay highlighting
- `src/web/components/prompt-group-panel.tsx` — prompt category/group management UI (named tag lists, draggable chips)
- `src/web/components/prompt-source-panel.tsx` — generator reference tab; exposes existing image tokens as draggable chips
- `src/web/components/advanced-search-modal.tsx` — resolution/model filter UI
- `src/web/components/app-info-dialog.tsx` — app version/environment info dialog + open source licenses dialog
- `src/web/components/wildcard-chip.tsx` — wildcard token chip (`%{opt1|opt2}` editor with option list)
- `src/web/components/onboarding-view.tsx` — empty-library first-call-to-action (add first folder)
- `src/web/components/feature-tour.tsx` — guided overlay tour; can reopen from App Info
- `src/web/components/initial-language-screen.tsx` — first-run language chooser shown before feature tour
- `src/web/components/app-splash.tsx` — bootstrap splash UI with progress/status
- `src/web/lib/advanced-filter.ts` — `AdvancedFilter` type + helpers (`filterLabel`, `filterKey`, `filtersEqual`)
- `src/web/lib/search-input-event.ts` — custom `konomi:search-input-append-tag` event for inter-component tag appending
- `src/web/lib/i18n.ts` — i18next resource registration, system-language resolution and application
- `src/web/lib/prompt-emphasis-syntax.ts` — overlay-based highlighting for weight emphasis, group references, malformed syntax

## Image Source Detection
- `readImageMeta(filePath)` in `image-meta.ts` — PNG: tries WebUI first, then ComfyUI, then Midjourney text/XMP, then NAI; WebP: NAI only
- WebUI: reads `tEXt` chunk with key `parameters`, parses plain-text format
- ComfyUI: JSON prompt graph in the `prompt` text chunk, falling back to `workflow`, via `comfyui.ts`
- Midjourney: PNG text/XMP metadata parsing via `midjourney.ts`
- NAI: PNG text chunks first, otherwise full pixel decode + LSB steganography extraction; WebP: alpha-channel LSB
- Shared PNG chunk helpers in `png-meta.ts`
- `ImageMeta.source`: `"nai" | "webui" | "midjourney" | "comfyui" | "unknown"`

## konomi:// Protocol
- URL format: `konomi://local/<encodeURIComponent(path.replace(/\\/g, "/"))>`
- Handler decodes path and streams file with `fs.createReadStream(...)` (not `net.fetch`)
- Uses `createReadStream` for special character / Korean filename compatibility

## Path Comparison

Path identity is compared in several places with deliberately different rules:
each fold answers a different question, so the split is intended and unifying
it would be wrong rather than tidier. A new comparison site should use the fold
that matches its question.

- `@core/lib/path-key.normalizePathKey` — the backend answer to "is this the
  same file?". Trailing slash everywhere; separators and case on win32 only.
- `app/main/lib/path-guard` keeps its own `realpath`-based fold. Protocol reads are
  authorization, where a string fold is not enough (symlinks, 8.3 names).
- `folder-service.normalizeFolderPath` is `realpath`-based too, for the
  "already registered?" uniqueness check — a different question.
- `normalizeFsPath` (two identical copies: `server/services.ts`, used by the
  bootstrap reconciliation, and `server/lib/data-root-watcher.ts`) —
  `path.resolve` + case on win32. It answers "is this detected
  `KONOMI_DATA_ROOT` directory already a registered folder root?" during
  reconciliation, not file identity.
- Renderer folds (`subfolderKey`, `useDuplicateResolutionDialog`) deliberately
  **do not** fold case: the renderer cannot know the backend's filesystem, and
  on a self-hosted server it is a different machine. They do not need to —
  `getSubfolderPaths` reports the on-disk spelling.
- `prisma-image-repo` subfolder prefix filters rely on SQLite/MariaDB's
  case-insensitive default collation. A known limitation; it needs revisiting
  only if the collation or the DB engine changes.

Considered and not adopted:
- A branded `PathKey` type to force `normalizePathKey` at every comparison.
  Correct in principle, but the churn is larger than the defect rate.
- Unifying `web/lib/folder-tree.ts` and `web/components/available-folders-dialog.tsx`,
  which still lower-case unconditionally. A real inconsistency, but changing it
  alters folder-tree nesting behaviour, so it needs a change of its own rather
  than riding along with an unrelated one.

## CSS url() Quoting — Critical
- Always use: `` backgroundImage: `url('${src}')` `` (with single quotes inside)
- Chromium decodes `%29` → `)` in unquoted `url()`, terminating parsing early

## DB Migration
- Run `bun run db:migrate` after schema changes (app must be closed — SQLite locks on open)
- `db.ts` uses `process.env.KONOMI_USER_DATA` for prod path; never import `electron.app` inside utility process
- Custom migration runner: reads `.sql` files from `KONOMI_MIGRATIONS_PATH/*/migration.sql`, tracks in `_prisma_migrations` table
- Electron boot order: main creates the window at once → renderer bootstrap sends `db:runMigrations` (its first utility request) → utility runs `runMigrations` with a progress callback **before** `dbReady()` and pushes `db:migrationProgress` while the (synchronous) migrations run → on success main starts the path-guard warm-up and the renderer loads folders
- The utility touches the DB only inside requests. Every request except `system:shutdown` awaits `dbReady()`, which applies pending migrations itself (without progress) if `db:runMigrations` has not run — the path after a utility crash/restart, where the renderer does not re-run its bootstrap. The first request through `dbReady()` starts the boot tasks (`seedBuiltins`, ignored-duplicate preload) exactly once
- Do not add module-load or main-process work that reaches the DB before `db:runMigrations` (e.g. a `folder:list`): it would apply migrations without progress, and a failing migration at module load crash-loops the utility
- Migration failure: `db:runMigrations` replies with the error and the process stays up; nothing else starts (no warm-up, no boot tasks), the splash shows the error. A failed run leaves `migrationsDone` false, so the next `db:runMigrations` retries. In dev a renderer reload (Ctrl+R) sends one; packaged builds block Ctrl+R / Ctrl+Shift+R (`optimizer.watchWindowShortcuts` when `app.isPackaged`), so there the recovery is restarting the app (Electron's default menu, hidden by `autoHideMenuBar`, still has View > Reload behind Alt — not blocked, not surfaced to users)
- `db:runMigrations` is sent with an explicit `0` bridge timeout: the utility acks, then runs the (synchronous) migrations, so a finite `KONOMI_BRIDGE_TIMEOUT_MS` would fail the request while the migration still runs and succeeds
- Electron can deliver the `db:runMigrations` reply before the progress it pushed; the bootstrap treats the reply as authoritative and ignores progress that arrives after it

## DB Schema (prisma/schema/sqlite.prisma; the server's mariadb.prisma has the same models)
- **Folder** — id, name, path (unique), createdAt, lastScanFileCount / lastScanFinishedAt (written after an uncancelled whole-folder scan; the count is the next scan's progress denominator, `FolderEntity.lastScanFileCount`)
- **Image** — id, path (unique), folderId, prompt, negativePrompt, characterPrompts (JSON), model, seed (string), width, height, sampler, steps, cfgScale, cfgRescale, noiseSchedule, varietyPlus, source, isFavorite, pHash, promptTokens / negativePromptTokens / characterPromptTokens (JSON), fileSize, fileModifiedAt, createdAt. `createdAt` is always written by the client in UTC — the scan's raw `upsertBatch` binds it on insert (never in the conflict update) instead of leaving it to the column default, which is zone-less `CURRENT_TIMESTAMP` text on SQLite (raw query results parse that as local time) and session-time-zone on MariaDB (the adapter reads DATETIME back as UTC). The SQLite migration `20261213000000_normalize_image_created_at` rewrote the old zone-less rows; MariaDB rows scanned before it keep their session-time value, since rows the client wrote (NAI generation) cannot be told apart from them
- **Category** — id, name, isBuiltin, order, color (nullable)
- **ImageCategory** — composite key (imageId, categoryId); junction table
- **PromptCategory** — id, name, isBuiltin, order (top-level prompt builder category)
- **PromptGroup** — id, name, order, categoryId
- **PromptToken** — id, label, order, groupId
- **NaiConfig** — id (always 1), apiKey only
- **IgnoredDuplicatePath** — path (id), createdAt; read/written with raw SQL in `src/core/lib/image-infra.ts`
- **ImageSearchStat** — composite key (kind, key), width, height, model (all nullable), count, updatedAt; search-stat aggregates behind tag suggestions and search presets
- **ImageSimilarityCache** — composite key (imageAId, imageBId), phashDistance (nullable), textScore, updatedAt
- **ImageSimilarityCacheMeta** — id, primedAt (nullable)

## Scan Cancel
- `CancelToken = { cancelled: boolean }` (`scanner.ts`); each running `image:scan` adds its own token to the module-level `scanCancelTokens` set in `utility.ts` — scans can overlap (`useScanning` dedupes only within one document; a reloaded window, or on macOS a window reopened from the dock, boot-scans while the old scan still runs)
- `image:cancelScan` (and `system:shutdown`) cancels every token in `scanCancelTokens`; maintenance treats a scan as active while the set is non-empty, and a finished scan schedules analysis only if its own token was not cancelled
- `withConcurrency` checks `signal?.cancelled` between tasks
- `scanService.scanAll()` fires folder start/end push events `image:scanFolder { folderId, folderName?, active }`
- Folder delete button disabled while `scanning` prop is true (sidebar.tsx)

## Duplicate Detection
- `image:scan` accepts `{ detectDuplicates?: boolean }` option
- `scanService.scanAll()` accepts optional `onDuplicateGroup` callback in options
- Three-phase detection: collect incoming images (PNG/WebP) → size bucketing → SHA1 hashing
- Detects cross-DB duplicates and incoming-only duplicates
- Returns `FolderDuplicateGroup[]` with preview path, existing/incoming entries
- `window.folder.findDuplicates(path)`, `window.folder.resolveDuplicates(resolutions)`
- Ignored duplicates: `window.image.listIgnoredDuplicates()`, `window.image.clearIgnoredDuplicates()`
- Only emitted during scan (no real-time watcher) — see Explicit Refresh section

## Perceptual Hashing / Similar Images
- `phash.ts` + `phash.worker.ts` — compute pHash (visual) + Jaccard similarity (prompt token overlap)
- `window.image.computeHashes()`, `window.image.resetHashes()`, `window.image.similarGroups(threshold, jaccardThreshold?)`
- `window.image.similarReasons(imageId, candidateIds, threshold, jaccardThreshold?)` — returns reason per pair (`"visual" | "prompt" | "both"`)
- Events: `window.image.onHashProgress(cb)` → `image:hashProgress`
- `isAnalyzing` state in `useImageAnalysis` (from `image:analysisActive`); disables "폴더 추가" button in sidebar while running
- Analysis is scheduled by the core `maintenance-service` (utility process / server): 3s (debounced) after each `image:batch` a scan emits (scan-service's sender is wrapped in `maintenanceAwareSender`) and after NAI `registerExternalPath`; at once (`scheduleAnalysis(0)`) after an uncancelled scan (Electron `image:scan`; server `/api/images/scan` and the startup scan; a `data-root-watcher` scan schedules with the 3s default instead), a duplicate resolution, a hash reset and a metadata rescan. In-app deletes push `image:removed` on the plain sender and schedule nothing. If a scan is active when the timer fires, it re-checks every 1s
- **Jaccard similarity**: token overlap coefficient between prompt/negative/character tokens; configurable threshold
- Similarity cache: `ImageSimilarityCache` + `ImageSimilarityCacheMeta` tables (prevents recomputation)
- Constants: `STRICT_COMMON_TOKEN_RATIO` 0.15, `LOOSE_COMMON_TOKEN_RATIO` 0.25, `HYBRID_TEXT_WEIGHT` 0.28 / `HYBRID_PHASH_WEIGHT` 0.72

## Prompt Tokens
- `src/core/services/prompt-builder-service.ts` (over `src/core/lib/repositories/prisma-prompt-repo.ts`) — prompt category/group/token CRUD + reorder; `src/core/lib/token.ts` (`parsePromptTokens`) is the prompt parser
- `window.promptBuilder` API: group CRUD + `createToken`, `deleteToken`, `reorderTokens`
- Parsed tokens stored as JSON in `Image.promptTokens`, `negativePromptTokens`, `characterPromptTokens`

## Settings (useSettings.ts)
- Stored in localStorage key `"konomi-settings"`
- `DEFAULTS` is exported — import it when you need default values
- `resetSettings(keys?)` — resets specific keys or all to DEFAULTS
- Fields: `recentDays` (7), `pageSize` (20), `similarityThreshold` (12), `similarPageSize` (10), `theme` ('dark'), `language` ('system'), `useAdvancedSimilarityThresholds` (false), `visualSimilarityThreshold` (12), `promptSimilarityThreshold` (0.6), `galleryColumns` ('auto'), `thumbnailQuality` ('normal'), `enableVirtualization` (false)

## Persisted UI State (localStorage)
- `"konomi-settings"` — useSettings managed
- `"konomi-selected-folders"` — Set of visible folder IDs
- `"konomi-sidebar-width"` — gallery sidebar width (saved in mouseup + beforeunload)
- `"konomi-gen-panel-width"` — generation view left panel width (saved in mouseup + beforeunload)
- `"konomi-nai-gen-settings"` — outputFolder, model, width, height, steps, scale, cfgRescale, varietyPlus, sampler, noiseSchedule
- `"konomi-import-checks"` — generation view import checkbox states
- `"konomi-last-gen-params"` — last submitted generation params (seedInput, etc.); restored on mount
- `"konomi-auto-gen-policy-agreed"` — user acknowledged auto-generation warning
- `"konomi-custom-sizes"` — custom generation size presets
- `"konomi-folder-order"` — folder drag order (array of folder IDs)
- `"konomi-category-order"` — category drag order (array of category IDs)
- `"konomi-right-panel-width"` — generation view right panel width
- `"konomi-tour-completed"` — feature tour completion state
- `"konomi-initial-language-selection-completed"` — first-run language screen completion state
- `"konomi-log-level"` — renderer log level
- `"konomi-info-panel-collapsed"` — image detail info panel section collapsed states
- `"konomi-folder-collapse-state"` — collapsed folder IDs in the sidebar folder tree (array)
- `"konomi-subfolder-visibility"` — per-folder hidden subfolder paths (`{ [folderId]: string[] }`)
- `"konomi-subfolder-visibility-case-repaired"` — folder IDs whose stored subfolder overrides have been through the one-shot case repair onto the on-disk spellings
- `"konomi-keybindings"` — customized keyboard shortcuts (removed on "reset all")
- `"konomi-announcement-<id>"` — `"true"` once that announcement is acknowledged
- Window bounds: `window-bounds.json` in userData (main process, saved on `close` event)

## Category Feature
- `Category` model + `ImageCategory` junction table (many-to-many with Image)
- `src/core/services/category-service.ts` — `createCategoryService`: full CRUD + `seedBuiltins`, `addImagesByPrompt`
- Builtins: "즐겨찾기" (isFavorite filter), "랜덤 픽" (`ORDER BY RANDOM()` / `RAND()` → one page of pageSize)
- "랜덤 픽" re-roll: `randomSeed` state in `useBrowseScope` (bumped by `handleRandomRefresh`) is part of the gallery query, so a new seed re-fetches
- `window.category` API: list, create, delete, rename, addImage, removeImage, addImages, removeImages, addByPrompt, imageIds, forImage, commonForImages, setColor

## Generation Mode
- `activePanel: "gallery" | "generator" | "settings" | "tagSearch" | "debug"` (`ActivePanel` in `useAppShellState.ts`)
- `src/web/components/generation-view.tsx` — resizable params panel + result, with an optional resizable right side panel (settings / prompt groups / reference)
- `src/core/services/nai-gen-service.ts` — `createNaiGenService`: NAI API via `novelai-sdk-unofficial` (`generateStream`; intermediate previews go to `onPreview`, which the caller pushes as `nai:generatePreview`) → final PNG saved to outputFolder
- Supports: i2i (image-to-image), vibe transfer (controlnet), precise references, character prompts
- DB: `NaiConfig` model — **only `id` + `apiKey`** (all other params in localStorage)
- `useNaiGenSettings` hook manages `outputFolder` in localStorage `"konomi-nai-gen-settings"`; `generation-view.tsx` persists the generation params into the same key

## NAI V4 Generation Fidelity
- `v4_prompt` structure: `{ caption: { base_caption, char_captions }, use_coords, use_order: true, legacy_uc: false }`
- `v4_negative_prompt`: same structure with `use_order: false, legacy_uc: false`
- Global mode: `use_coords: false`, centers `{ x: 0.5, y: 0.5 }` for all characters
- Positioned mode: `use_coords: true`, centers from the `colMap` / `rowMap` grid (A1–E5) in `nai-gen-service.ts`
- `colMap` columns A→E = `[0.1, 0.3, 0.5, 0.7, 0.9]`, `rowMap` rows 1→5 = same
- `useCoords` = true only when at least one character that is sent (non-blank prompt) has a valid grid key (not `"global"`); `nai-gen-service` drops a blank character together with its negative prompt and position, so a dropped character neither shifts the others' `centers` nor turns `useCoords` on
- `characterPositions` parsed from `v4_prompt.use_coords` + `char_captions[i].centers[0]` in `nai.ts`
- Reverse map: `colRevMap` + `rowRevMap` in `nai.ts`; `centerToPosition()` converts `{x,y}` → grid key
- `"생성 모드로 보내기"` imports `characterPositions` alongside character prompts

## Generation UX
- **Duplicate generation block**: `lastParamsKeyRef` stores JSON of last submitted params; if same params re-submitted without `force`, shows `dupAlert` modal with "취소" / "그래도 생성" buttons; the key holds the prompts as sent (wildcards picked, groups expanded)
- **Recent image drag import**: `RecentThumb` is draggable via `text/x-konomi-path` dataTransfer; drop zone in generation-view handles `"path"` kind `DropItem` → reads metadata via `window.image.readNaiMeta`
- `DropItem` type has three variants: `"file"`, `"image"`, `"path"`
- **Seed control**: `seedMode: "random" | "fixed"` + `seedInput` state; seed button on result image shows copy/import dropdown
- **Seed import / restore**: a seed is valid when `parseSeedInputValue` accepts it (digits only, `0..4294967295`). `handleImportMetadata` (gallery image, dropped file, recent-image drag) sets `seedInput` only from a valid metadata seed; an empty or invalid one keeps the current seed. The `konomi-last-gen-params` restore and save both go through `getStoredSeedInput` (invalid → `""`)
- **Auto-generation mode**: `autoGenCount` (n shots), `autoGenDelay` (seconds between), `autoGenSeedMode`, `autoGenInfinite` (∞ loop); requires policy agreement (`autoGenPolicyAgreed`) before first run; `autoGenProgress` tracks `{ current, total | null }`
- **Dimension swap button**: swaps width/height values in generation size inputs

## Explicit Refresh (no real-time watcher)
- No real-time `fs.watch` based watcher for image files — OS-level event reliability cannot be
  guaranteed on NAS / SMB / slow IO. (The server's `data-root-watcher` only watches
  `KONOMI_DATA_ROOT` for newly added volume directories.)
- **External file changes**: surfaced only when the user clicks the
  sidebar `RefreshCw` button (sidebar folders section header → `onRescanAll`
  prop → `runScan({ refreshPage: true })`). Disabled while
  `scanning || checkingDuplicates || isAnalyzing`.
- **Per-folder / per-subfolder rescan**: each folder and subfolder row exposes
  a hover `RefreshCw` button plus a right-click context-menu entry
  (`sidebar.folders.rescan` / `sidebar.folders.rescanSubfolder`). Subfolder
  rescan passes `subPaths: [path]` to `image:scan`; `scanService.scanAll`
  expands the resolved folders into `ScanTarget[]` (one directory subtree
  each) and a `partial` target only walks/prunes rows under its own root and
  skips the folder scan fingerprint (`Folder.lastScanFileCount`: it neither
  writes it nor uses it as its progress denominator — it counts its subtree).
  Requested `subPaths` are deduplicated by
  `normalizePathKey` first, and subtrees nested inside another requested subtree
  are dropped, so nothing is walked twice.
  `folder-service.getSubfolderPaths` reports the on-disk spelling (it folds case
  only to *group* rows, never to build the result) — every consumer either walks
  the path, prefix-matches `Image.path` with it, or compares it to a scan event,
  and none of those work on a spelling the library invented.
  `duplicateService.findDuplicates` drops already-indexed files from its
  "incoming" set via `normalizePathKey`; without that a rescan reports each
  indexed file as its own duplicate, and resolving that group unlinks the real
  file (`resolve` deletes every incoming path when `keep: "existing"`).
  A subtree that no longer exists on disk becomes a `missing` target: nothing is
  walked, but the target still runs so its stale rows get pruned. A subtree that
  merely failed to read (permissions, transient IO) is skipped instead, so a bad
  readdir never wipes rows.
- `image:scanFolder` carries an optional `subPath` for subtree-scoped scans;
  the renderer keys subfolder spinners on `subfolderKey(path)`.
- `image:scanSkipped { subPaths, reason }` reports requested subtrees the scan
  did not cover. `reason: "unreadable"` covers both those rejected up front and
  those that became unreadable between target resolution and the sync loop;
  pushed rather than returned because a cancelled scan and every web client
  never read the return value. `reason: "busy"` is the server's single-flight
  rejection (`busySubPaths` in the `/api/images/scan` response), which
  `browser-api` replays onto the same listeners — the subtree is readable, it
  just lost the scan lock, and the two render as different messages.
  `reason: "outside"` is a subtree under no folder the scan resolved (its folder
  is removed while the request is in flight, or `folderIds` leaves it out).
  The web sender broadcasts, so `useScanning` drops any subPath this session did
  not itself request.
- **In-app generated files**: NAI generation calls
  `imageService.registerExternalPath(outPath)` directly after writing the
  file. That resolves the folder root, runs `readMeta` + upsert + search-stat
  mutation and returns the row; the caller (`utility.ts` / server `routes/nai.ts`)
  emits `image:batch` (the full row, `isNew: true`) so the
  gallery's new-images banner picks it up without a rescan — watcher-free.
- **Boot sync**: one full `scan` on startup is the guaranteed
  synchronization channel. There is no separate verification pass before it:
  `syncFolder` already stops at stat + mtime for
  unchanged files. Nor is there a counting walk for folders whose last
  whole-folder scan completed with a non-zero count: their stored count is the
  progress denominator, so the boot scan walks each folder once.
- **Duplicate detection**: only fires via `scan({ detectDuplicates: true })`
  (`image:watchDuplicate` event channel). No real-time duplicate
  detection.

## Header
- Status text is `absolute left-full ml-3` within a `relative` parent div
- Prevents flex layout shifts; `tabular-nums` for stable number widths
- Cancel X button is shown with the status text whenever it is active (scan, duplicate check, analysis, metadata rescan, similarity or search-stat progress); it calls `onCancelScan`, and `image:cancelScan` stops every library task
- Until a phase or progress event arrives, a running scan's status reads `header.progress.phase.loadingLibrary` (the phase `scanAll` reports first) instead of `header.progress.working`; `cancelling` and `checkingDuplicates` still come first
- Scan progress below the total: `scanImages` / `scanFolders` (`done/total`), progress bar, ETA. Once `done >= total` with `done > 0` (a folder that outgrew its stored count keeps `done === total`) the header shows the processed count instead — `scanImagesCount` / `scanFoldersCount` in the wide layout, the bare number in the compact one — with no denominator, bar or ETA; a `{ done: 0, total: 0 }` event shows no count. It takes the phase label's slot, so rescan / hash / similarity / search-stat progress still win. Cleared by the next event below the total, when `scanning` turns false, and on utility reset
- When `scanning` turns false and the last event had `done >= total > 0` (on success, the settle event), the bar is drawn full for `SCAN_COMPLETE_BAR_MS` (300 ms) unless other progress owns it. It keys on `scanning`, not on the event, so a cancelled or failed scan that had already reached its total also gets it; a scan that stopped below its total clears at once. A utility reset during the scan, the next scan, and unmount prevent or clear it

## Image Detail (image-detail.tsx)
- CSS `hidden` class to hide (not unmount) when closed — prevents DOM recreation on reopen; `animate-in fade-in-0 duration-150` on open
- `displaySrc` initially null; set after double `requestAnimationFrame` to ensure panel paints first
- InfoPanel uses `useDeferredValue(image)` to defer heavy token rendering; shows spinner while pending (never stale data)
- Similar images panel: anchor image pinned at top, others sorted by hybrid score; paginated by `similarPageSize`; page resets on image change
- Each similar thumbnail tooltip shows similarity percentage and reason (visual/prompt/both)

## Server-side Pagination
- `window.image.listPage(query: ImageListQuery)` → `ImageListResult { rows, totalCount, page, pageSize, totalPages }`
- All filtering/sorting done in DB: search, sort, folder, category, recentDays, resolution/model/seed/excludeTag filters
- `randomSeed` is sent with the query (a new seed re-fetches "랜덤 픽"); the repo does not seed with it — the random pick is `ORDER BY RANDOM()` / `RAND()` in SQL
- `useGalleryImages` holds the page (`galleryPage`) and resets it to 1 whenever the list query changes
- `ImageGallery`'s toolbar shows "초기화" button (clear search) when `searchQuery` is truthy; it calls `onSearchChange("")`

## Search Autocomplete
- `window.image.suggestTags({ prefix, limit?, exclude? })` → `{ tag, count }[]` — backed by `ImageSearchStat` (not live full-table scan)
- `window.promptBuilder.suggestTags(...)` → suggestions from bundled `prompts.db` prompt corpus (separate from image search stats)
- Backend aggregates tokens from all `promptTokens`, `negativePromptTokens`, `characterPromptTokens` fields
- Frontend in `gallery-search-section.tsx`: parses active token at cursor, debounce 140ms, request deduplication via seq counter
- Separators: `,` `|` newline and full-width variants (U+FF0C, U+FF5C)
- Keyboard: Arrow keys select suggestion, Enter (on a selected suggestion) or Tab inserts; Escape dismisses
- `konomi:search-input-append-tag` custom event: context menu on token chips appends tag to search input
- **Exact match first**: SQL `CASE WHEN normalizedKey = ? THEN 0 ELSE 1 END` ranks exact match at top; frontend does NOT filter out exact matches (don't add `item.tag !== activeToken` filters)
- **Space/underscore equivalence**: prefix normalized with `.replace(/_/g, " ")`; `normalizedKeySql` includes `REPLACE(key, '_', ' ')`; `normalizeSearchGroups` generates both space and underscore variants as OR alternatives per term
- Contains matching turns on for longer prefixes

## Token Components
- **TokenChip** — single token editor; popover positioned with fixed layout + viewport edge clamping
  - Weight range 0–3.0; expression types: numerical (`1.5::text::`) vs keyword (`{text}` / `[text]`)
  - Keyboard: Alt+Up/Down toggle expression; Ctrl+Up/Down step weight ±0.1; **Enter applies edit and focuses current chip** (does NOT advance); Escape cancel
  - `onInlineEditOpenChange` reason: `"cancel"` | `"stay"` — `"stay"` skips `focusInput("end")` in PromptInput
  - Context menu (readonly): "검색어에 태그 추가" / "생성모드에 태그 추가" via custom event
- **WildcardChip** (`wildcard-chip.tsx`) — wildcard token editor; `%{opt1|opt2}` syntax
  - `WildcardToken = { kind: "wildcard", options: string[] }` in `src/web/lib/token.ts`
  - Popover lists options as read-only rows (delete button each) plus an add-option input; the chip shows a static `Dices` icon and the options preview (`token.resolved` would replace it, but nothing sets it)
  - Sortable via dnd-kit. `resolveWildcardsInString` picks one random option per `%{...}` (split on `|` at brace depth 0, trimmed, empties dropped; the pick is resolved again; an unclosed `%{` stays literal)
  - `generation-view.tsx` `resolveGenerationPrompts` runs on every Generate click and auto-generate shot: the template's wildcards first, then `@{...}` expansion, where each group's own expansion gets a wildcard pass; the expanded text is never re-scanned, so a literal `%` before `{` stays literal. A character whose prompt resolves to blank is dropped with its negative and position; core `nai-gen-service` drops a blank character the same way. `konomi-last-gen-params` keeps the template
- **TokenContainer** — wraps chips with dnd-kit drag-and-drop reorder + multi-token clipboard copy
  - Copy clipboard: extracts `data-token-raw` from selection-intersecting chips, joins with `, `
- **PromptInput** — raw-first prompt editor with optional Block mode chip editing
  - Raw mode (default): textarea editing, `@{...}` group autocomplete, overlay highlighting for emphasis/groups/malformed syntax via `prompt-emphasis-syntax.ts`; `@{group-name:tag1|tag2}` inline overrides bypass stored group contents
  - Block mode (opt-in toggle): chip editing, drag reordering, prompt-group tokens, wildcards; between-chip cursor disabled behind feature flag
  - Drag-and-drop token import via `application/x-konomi-token` payload
  - Paste support: parses pasted prompts as tokens; Backspace at empty removes last token
  - **Undo**: `undoStackRef` (50 entries); `emit()` pushes on token change; Ctrl+Z in draft input: clears draft if non-empty, otherwise pops stack
  - **emit() onChange contract**: `onChange` is called immediately whenever the serialized prompt (tokens + trimmed draft) changes, draft typing included. `pendingControlledValueRef` holds the value just emitted so the sync effect does not misinterpret the parent's echo as an external change
  - **Sync effect guard**: the `[isRawMode, value, serialized]` effects skip the reset when `value === serialized` or `value === pendingControlledValueRef.current`
  - **GenerationView**: `promptGroups` memoized with `useMemo` — pass to `groups` prop instead of inline `categories.flatMap(...)`

## Advanced Search Filters
- `AdvancedFilter` type: `{ type: "resolution"; width; height }` | `{ type: "model"; value }` | `{ type: "seed"; value }` | `{ type: "excludeTag"; value }`
- `window.image.getSearchPresetStats()` → `{ availableResolutions, availableModels }` (aggregated from DB)
- `advanced-search-modal.tsx`: resolution buttons + manual input; model autocomplete with keyboard navigation; seed number input; exclude tag input
- Active filters highlighted blue; passed to `ImageListQuery` as `resolutionFilters`, `modelFilters`, `seedFilters`, and `excludeTags`

## App Info Dialog
- `window.appInfo.get()` → `AppInfo { appName, appVersion, electronVersion, chromeVersion, nodeVersion, platform, arch, serverRuntime?, database? }`. In the web build `browser-api` fills `platform` / `arch` / `serverRuntime` / `database` from the server's `GET /api/app-info` (the browser's own `navigator.platform` says nothing about the library) and leaves the Electron fields empty; the dialog's environment line is `… · Electron · Node · Chrome · Platform` on Electron and `… · Server Bun x · Platform linux (x64) · DB SQLite` on the web, leaving out parts the server did not report
- `window.appInfo.getDbFileSize()` → `Promise<number | null>` — returns konomi.db file size in bytes
- `window.appInfo.getLocale()` → system UI language string (used to resolve `system` i18n language)
- `window.appInfo.getPromptsDbSchemaVersion()` → prompt-tag DB schema version (displayed in settings)
- Triggered via info button in header; shows versions, links, open source licenses dialog; feature-tour relaunch entry point

## i18n
- i18next initialized and resources registered in `src/web/lib/i18n.ts`, imported by both entries (`src/app/renderer/src/main.tsx`, `src/web/main.tsx`)
- `system` language resolved through `window.appInfo.getLocale()`, `<html lang>` kept in sync
- Stored language/theme preferences applied before `App` mounts (in `bootstrap-app.tsx`)
- First-run: `InitialLanguageScreen` shown before `FeatureTour`

## Preload API Notable Details
- `window.image.scan(...)` accepts `{ detectDuplicates?, folderIds?, orderedFolderIds?, subPaths? }` — `orderedFolderIds` honors renderer drag order
- `window.image.listMatchingIds(...)` — returns the ids of the full filtered match set for bulk-selection workflows (not page-limited)
- `window.image.listByIds(...)` — rehydrates arbitrary image sets (e.g. similarity drawers)
- `window.image.readMetaFromBuffer(...)` — metadata import from dropped file buffers without saving first
- `window.nai.onGeneratePreview(...)` — streams intermediate preview data URLs during generation
- `window.nai.validateApiKey(...)` — checks API key against NovelAI's subscription endpoint before saving (`GET https://image.novelai.net/user/subscription`, `SUBSCRIPTION_URL` in `nai-gen-service.ts`; `window.nai.getSubscription()` reads the same URL — `api.novelai.net` answers third-party `/user/*` calls with 400)
- `window.promptBuilder.suggestTags(...)` — suggestions + bucketed usage stats from bundled prompt corpus

## Push Events (active)
- `image:batch` — rows written by a scan, a metadata rescan or NAI `registerExternalPath`. Typed `ImageBatchRow[]` (`{ id, path, folderId, isNew? }`, `src/web/api/data-types.ts`). A scan (`scan-service` `flushBatch`) sends exactly `{ id, path, folderId, isNew }` — `upsertBatch` returns only `{ id, path, folderId }`; the rescan (`isNew: false`) and NAI (`isNew: true`) emitters send whole rows, which still fit. `KonomiEventMap` / `ImageBatchEvent` in `event-sender.ts` do not describe it (re-exported from the `src/core/index.ts` barrel, but nothing uses them to type `image:batch`)
- `image:removed` — ids of rows removed by an in-app delete or a duplicate resolution (a scan's stale-row prune does not emit it)
- `image:scanProgress` — overall scan progress `{ done, total }`, one running count per `scanAll`. `total` is composed before the sync, per target: a whole-folder target takes `Folder.lastScanFileCount` (written only after an uncancelled whole-folder walk — `syncFolder` Phase 4); a partial target, or a folder whose stored count is null or 0, is walked once to count (`countImageFiles`); `detectDuplicates` reuses its pre-scan count. The stored count can be stale, so during the sync `total = max(total, done)`, a root skipped as unreadable gives back its share, and on success the last event has `done === total` (`scanAll` and `scanOne`). It never passes 100% or goes back. While `done >= total` `header.tsx` drops the denominator, bar and ETA and shows the processed count (see Header), so a folder that outgrew its stored count still shows a number for the remainder
- `image:scanFolder` — per-folder scan activity (`{ folderId, folderName?, subPath?, active }`)
- `image:scanSkipped` — requested subtrees the scan did not cover (`{ subPaths, reason: "unreadable" | "busy" | "outside" }`)
- `image:hashProgress` — pHash computation progress
- `image:similarityProgress` — similarity analysis progress
- `image:searchStatsProgress` — search stat rebuild progress
- `image:watchDuplicate` — duplicate detected by `scan({ detectDuplicates: true })` (emitted only during that scan; despite the name, nothing watches the filesystem)
- `nai:generatePreview` — intermediate generation preview data URL
- `image:scanSettled` — Electron only. Sent by **main** (`ipc.ts`, not the utility) to the requesting webContents after `image:scan` returns, payload = the preload's `requestId`. Consumed inside preload `scan()` only; not exposed on `window.image` and unrelated to the server's `image:scanComplete` / `image:scanActive`
- `image:analysisActive` — `{ active, cancelled }` when a `maintenance-service` run starts/ends (utility and server; the server's WebSocket hello frame also sends `{ active }`)
- `image:scanPhase` — `{ phase: "loadingLibrary" | "scanningFiles" | "checkingDuplicates" | "syncing" }` from `scanAll`'s `onPhase` (utility and server `image:scan` handlers)
- `image:dupCheckProgress` — `{ done, total }` duplicate pre-scan hashing progress (utility and server)
- `image:rescanMetadataProgress` — `{ done, total }` metadata rescan progress, `{ done: 0, total: 0 }` when it ends (utility and server)
- `db:migrationProgress` — `{ done, total, migrationName }` — Electron utility only, during `db:runMigrations`
- `utility:reset` — no payload — Electron main (`bridge.ts`) when the utility process exits
- `app:updateAvailable` (`{ version, releaseUrl? }`), `app:updateProgress` (`{ percent, bytesPerSecond }`), `app:updateDownloaded` (`{ version }`) — Electron main (`lib/updater.ts`)
- `image:scanActive` — `{ active, scanId }` — server only, from `setScanActive` (every scan path) and the hello frame. `scanId` names the running scan, or the last one while none runs: `setScanActive(true)` takes the next id, seeded from `Date.now()` so ids keep growing across a restart. The `/api/images/scan` reply carries the `scanId` to wait for (its own scan when `started`, the running one when `alreadyRunning`); `browser-api` resolves once the socket shows that scan finished — `{ active: false }` with that id or a later one, or `{ active: true }` with a later one — whichever of the reply and the frames arrives last, taking `cancelled` from that scan's `image:scanComplete`
- `image:scanComplete` — `{ cancelled, error? }` — server only, after a `/api/images/scan` scan or a `data-root-watcher` scan
- `image:rescanMetadataComplete` — `{ count }` — server only, when the fire-and-forget metadata rescan ends
- `folder:listChanged` — `{ added, removed }` — server only, from `data-root-watcher` after it registers folders (`removed: 0`) and from `DELETE /api/folders/:id` (`added: 0, removed: 1`)

## Patterns
- `image:batch` consumer: `useImageEventSubscriptions` (`useImageWatchBootstrap.ts`) reads only `id`, `folderId`, `isNew`. It drops batches while `scanningRef` / `rescanningRef` is set (the scan's own completion refreshes the page); otherwise it passes `isNew === true` ids in visible folders to `addPendingNewIds` (the "새 이미지" banner), schedules a search-stat refresh (180 ms) and a 1 s debounced subfolder refresh. Rows are never merged into gallery state
- `selectedImage` sync: `useImageActions` derives it with `useMemo([images, selectedImageSnapshot])` from the current page's row, keeping the detail view current
- **localStorage persistence for draggable widths**: save in `mouseup` handler (synchronous) + `beforeunload` fallback; do NOT rely on `useEffect` (fires async after paint, may miss app close)
- **Window bounds**: always hook `mainWindow.on("close")` to flush debounced save immediately
- CSP: `src/app/renderer/index.html` img-src must include `konomi:`
- Deferred image src: double RAF pattern ensures panel paints before image fetch starts
- `electron.app` is undefined in utility process — use `process.env.KONOMI_USER_DATA` and `process.env.NODE_ENV` instead

## Web Server (`src/server`)

### Overview
- Fastify + WebSocket server for self-hosted deployments (NAS, home server)
- Reuses `@konomi/core` services directly — same business logic as Electron utility process
- DB, chosen by `KONOMI_DB` (`src/server/lib/db-mode.ts`, resolved at the top of `index.ts` before `createServices`): `sqlite` (unset or empty) — core's own SQLite path (`<KONOMI_USER_DATA>/konomi.db`, WAL, writer/reader clients, the same migration runner and `prisma/migrations/sqlite`) with the server's `bun:sqlite` driver injected through `setSqliteDriver`; `mariadb` / `external` — MariaDB/MySQL via `@prisma/adapter-mariadb` and `setDBProvider(..., "mysql")`. Any other value (`auto` included — the Docker entrypoint resolves that) logs an error and exits 1. The SQLite path runs synchronously on the server's main thread (Electron runs it in the utility process)
- Server-only runtime packages (`fastify`, `@fastify/*`, `mariadb`, `@prisma/adapter-mariadb`, `prisma-adapter-bun-sqlite` — pinned to an exact version: a single-maintainer 0.x package) are declared in `src/server/package.json`. The root `dependencies` list only what the Electron app loads: electron-builder packs everything reachable from them into `app.asar`, and electron-vite externalizes them.
  bun hoists workspace dependencies into the root `node_modules` (pinned by `bunfig.toml`, `linker = "hoisted"`), also in Docker's root `bun install --production`; that is where the server and core's dynamic `import("mariadb")` (`src/core/lib/db.ts`) find them. Do not declare `mariadb` in `src/core/package.json` (core's dependencies are packed).
- Push events delivered via WebSocket (`{ event, data }` JSON frames) instead of Electron IPC
- Serves the web SPA from `<repoRoot>/out/web` (the `bun run build:web` output; `repoRoot` is resolved from `src/server/index.ts`, not the cwd) through `registerSpa` (`src/server/lib/spa.ts`): an unmatched request gets `index.html`, except under `/api` and `/ws` (the bare path, `/…` or `?…`), which get a JSON 404 `{ error: "Not found" }`. `@fastify/static` runs with `wildcard: false`, so its file routes are fixed at startup: restart the server after re-running `build:web`. The Docker image copies the build to the same path (`/app/out/web`); `src/app/electron-builder.yml` excludes `out/web/**` from the Electron installer. During development, `bun run dev:web` (Vite on port 5174) proxies `/api` and `/ws` to `localhost:3000`

### Key Files
- `src/server/index.ts` — server entry: resolves `KONOMI_DB`, sets the dev defaults (per mode `KONOMI_MIGRATIONS_PATH`), injects the SQLite driver or the MariaDB provider into core, then Fastify setup, WebSocket hub, route registration. Startup logs `Database: <mode> (<file> | <host:port/db>)`; MariaDB mode runs `ensureDatabase` before the migrations, both run `dbReady()` after them
- `src/server/db.ts` — `getDB` / `disconnectDB` by mode (`setDbMode`, set by `index.ts`): SQLite delegates to core's `getDB` / `disconnectDB` (core owns the file, the reader and the WAL checkpoint; core's client is passed through under the MariaDB client's type — every caller hands it to core repos); MariaDB keeps its own PrismaClient singleton (`DATABASE_URL` env var, default `mysql://root:mariadb@127.0.0.1:3306/konomi`). When the variable is unset the module writes the default back to `process.env.DATABASE_URL` at load, so core `runMigrations` (which reads the env) migrates the database `ensureDatabase` created. It imports no Bun-only module, so the Node vitest suite can load it
- `src/server/lib/bun-sqlite-driver.ts` — `bunSqliteDriver` (`SqliteDriver` for core): raw connections over `bun:sqlite` + `PrismaBunSqlite` adapters. Matches better-sqlite3 where they differ: turns `foreign_keys` on (better-sqlite3 is built with `SQLITE_DEFAULT_FOREIGN_KEYS=1`), and `close()` finalizes the prepared statements still alive (tracked with `WeakRef`) — Bun's `close()` otherwise leaves the connection open until GC, which keeps the file locked on Windows and the `-wal` on disk. Imported only by `index.ts` (and the bun tests)
- `src/server/lib/db-mode.ts` — `resolveDbMode` (`KONOMI_DB` → `sqlite` | `mariadb`) and `describeDatabase` (the startup log's location, never the password)
- `src/server/lib/spa.ts` — `registerSpa(app, webDistDir)`: `@fastify/static` (`wildcard: false`) for the built SPA plus the not-found handler — `index.html` for client routes, JSON 404 under `/api` and `/ws`
- `src/server/sender.ts` — `createWebSocketSender`: broadcasts push events to all connected WebSocket clients
- `src/server/services.ts` — wires core services with Prisma repos + adapters; `bootstrap()` seeds builtins, loads ignored duplicate paths and auto-registers directories under `KONOMI_DATA_ROOT` that are not yet folders; `runInitialScan()` runs the startup scan. Passes `keepRowsWhenRootEmpty: true` to the scan service (see Docker Volume–Based Folder Management)
- `src/server/lib/data-root.ts` — `KONOMI_DATA_ROOT` scanning + path validation
- `src/server/lib/data-root-watcher.ts` — watches `KONOMI_DATA_ROOT` itself (`fs.watch` + 60s poll) for new volume directories, registers them and scans the newly registered folders; it never removes folders and does not watch image files. On Docker Desktop bind mounts `fs.watch` sees no events, so only the poll picks up a new mount

### Routes
- `src/server/routes/folder.ts` — folder CRUD, available directories, duplicate detection/resolution
- `src/server/routes/image.ts` — image listing/pagination, scan, favorites, delete, hashing/similarity, metadata rescan
- `src/server/routes/image-file.ts` — image file serving + metadata reading (replaces `konomi://` protocol)
- `src/server/routes/category.ts` — category CRUD, image-category association
- `src/server/routes/prompt.ts` — prompt builder category/group/token CRUD, tag suggestions
- `src/server/routes/nai.ts` — NAI API key validation, config, image generation
- `src/server/routes/app-info.ts` — `GET /api/app-info`: the server's runtime (`Bun x.y.z`), `process.platform` / `process.arch` and DB mode, for the web App Info dialog

### Docker Volume–Based Folder Management
- `KONOMI_DATA_ROOT` (default `/images`) — the single directory where image folders must live
- Docker users mount volumes into this path: `-v /mnt/nas/photos:/images/photos`
- `GET /api/folders/available` — lists 1-depth subdirectories under `KONOMI_DATA_ROOT` (hidden dirs excluded)
- `POST /api/folders` — validates that the path is under `KONOMI_DATA_ROOT` before creating
- Web UI: sidebar "+" button opens `AvailableFoldersDialog`, a read-only list of the detected directories — registered ones with a checkmark, the rest pending until the next reconcile auto-registers them
- Folders are never removed automatically. `/images` always exists in the container (image directory + mount point), so a volume whose host source is briefly unavailable looks exactly like a removed one, and removing the folder would delete its rows with their favorites and category memberships. A folder whose root cannot be opened is skipped by the scan (rows kept). A root that exists but is empty — what a bind mount shows when its host source is gone — keeps its rows too: the server creates the scan service with `keepRowsWhenRootEmpty: true` (whole-folder walks only; a requested `subPath` still prunes; the desktop app leaves it off)
- `DELETE /api/folders/:id` removes a folder only when its directory is confirmed gone (`stat` → ENOENT/ENOTDIR); otherwise 409, since the next reconcile would register the still-present directory again as a new, empty-of-metadata folder. The web sidebar shows "delete" in the folder context menu only (the hover trash button stays Electron-only)
- Paths the client sends are checked with `isUnderDataRoot` before any file access: `/api/files/image*`, `/api/folders` (create), `/api/folders/subdirectories`, `/api/folders/duplicates`, and the writers `/api/images/delete`, `/api/folders/duplicates/resolve` (every incoming and existing path), `/api/nai/generate` (`outputFolder`) — 403 otherwise. There is no authentication: exposing the server beyond a trusted LAN needs a reverse proxy that authenticates
- `browser-api` errors carry the server's `{ error }` text (`API <url>: <status> <error>`), which the UI's error toasts show
- No filesystem browser or arbitrary path input needed — Docker isolation handles security

### Docker Image (`Dockerfile`, `docker/entrypoint.sh`, `docker-compose.yml`)
- Builder `node:22-trixie`, runtime `oven/bun:1-debian` (also trixie). Keep the two on the same Debian release: the native addons are linked against the builder's glibc / libpng / libwebp / libturbojpeg and must load against the runtime's packages. Bun refuses a glibc addon on musl, so an Alpine runtime cannot load them; a load failure is only a `Native addon unavailable` warning, and the callers fall back quietly (thumbnails served as originals, no WebP metadata, JS pHash)
- `KONOMI_DB` (Dockerfile `ENV KONOMI_DB=auto`) is resolved by the entrypoint, which exports the result (`sqlite` | `mariadb` | `external`) to the app. `auto`: `/config/konomi.db` only → `sqlite`; built-in MariaDB data only (`/config/mysql/mysql`, the same marker as the data-directory initialization; an empty `/config/mysql/` does not count) → `mariadb`; neither (new install) → `sqlite`; both → refuse to start with a message to set `sqlite` or `mariadb`. An explicit value is followed as is; data of the other kind only gets a warning and is left untouched. There is no migration between the two: switching starts an empty library
- MariaDB comes from `mariadb-server-core` + `mariadb-client-core` (no `mariadb-admin`: the entrypoint pings and shuts down with `mariadb -e`) and is started only in `mariadb` mode. Data in `/config/mysql`; `mariadb-upgrade` runs on every boot so a data directory from an older MariaDB is upgraded. The packages stay in the image (an existing `/config` keeps using them)
- The SQLite runtime must survive the Prisma pruning: the SQLite client imports `@prisma/client/runtime/query_compiler_fast_bg.sqlite.*`, so the Dockerfile deletes only the other providers' query compilers. The `better-sqlite3` / `@prisma/adapter-better-sqlite3` stubs stay (core's default driver imports them statically; the server never instantiates it)
- Every operator setting is declared as `ENV` in the Dockerfile — required ones (`PUID`, `PGID`) as empty values — because container UIs such as Synology Container Manager pre-fill their environment list from the image's `ENV` (and ports from `EXPOSE`). A setting left out of `ENV` is invisible there. A new setting goes into the Dockerfile `ENV`, `docker-compose.yml`, the README's Docker table (`README.md`, `README.ko.md`) and `docker/README.md` together
- `docker/README.md` is the Docker Hub Overview page (English, marked beta): `docker-publish.yml` pushes it with each released image (`peter-evans/dockerhub-description`, `DOCKERHUB_TOKEN` with the "Read, Write, Delete" scope; Docker Hub caps it at 25,000 bytes and the short description at 100). `.dockerignore` excludes `*.md`, so it is not in the image
- Entrypoint-only settings: `UMASK` (default `022`, applied to the app), `KONOMI_DB_BUFFER_POOL_SIZE` (default `128M`, `--innodb-buffer-pool-size`; validated in every mode, used only when the built-in MariaDB runs). The entrypoint prints a note when `DATABASE_URL` points to another server but the mode is `sqlite` or `mariadb`, or when the mode is `external` but `DATABASE_URL` is local. Invalid values stop the container with a message
- The entrypoint must start as root (`--user` is refused) and requires `PUID`/`PGID` (empty counts as unset). In `mariadb` mode it starts MariaDB first; then it runs the app as `PUID:PGID` via `gosu` in the background, and stays as the supervisor: tini forwards `docker stop`'s SIGTERM to it, it forwards that to the app, waits for the app's own shutdown (SQLite: WAL checkpoint and close), then shuts MariaDB down if it started it. `exec`-ing the app instead would leave MariaDB to be SIGKILLed on every stop. compose sets `stop_grace_period: 30s`
- `/config` (except `/config/mysql`) is re-owned to `PUID:PGID` on boot, touching only entries with another owner — the SQLite files included. `/config` must be on a local disk: SQLite's locking is not reliable on NFS/SMB
- The production `node_modules` comes from `bun install --production`: a package the server loads at runtime must be in a workspace's `dependencies` (`novelai-sdk-unofficial` is in `src/server/package.json` for that reason; Electron bundles it from the root devDependencies)

### Environment Variables
| Variable | Default | Description |
|---|---|---|
| `KONOMI_PORT` | `3000` | Server listen port |
| `KONOMI_HOST` | `0.0.0.0` | Server listen host |
| `KONOMI_DB` | `sqlite` (app) / `auto` (Docker) | `sqlite` \| `mariadb` \| `external` for the app (unset or empty = `sqlite`; `external` behaves like `mariadb`); anything else exits 1. The Docker image's `auto` is resolved by the entrypoint (see Docker Image) |
| `DATABASE_URL` | `mysql://root:mariadb@127.0.0.1:3306/konomi` | MariaDB connection string (`mariadb` / `external` modes; the Docker image sets the built-in MariaDB's user) |
| `KONOMI_USER_DATA` | `<repoRoot>/database/server` | Data directory (used by core modules); holds `konomi.db` in SQLite mode. The dev default is not `<repoRoot>/database`, whose `konomi.db` is the Prisma CLI's (`db:migrate` / `db:generate`) |
| `KONOMI_MIGRATIONS_PATH` | `<repoRoot>/prisma/migrations/sqlite` or `…/mariadb` by mode | SQL migration files directory |
| `KONOMI_PREBUILDS_PATH` | `<repoRoot>/prebuilds` | Native addon prebuilds directory (`konomi-image`, `webp-alpha`) |
| `KONOMI_LOG_LEVEL` | `debug` when `NODE_ENV=development`, else `info` | Minimum log level (`debug` / `info` / `warn` / `error`) for core's logger; also read by the Electron main and utility processes |
| `KONOMI_WORKER_THREADS` | `max(4, min(cpus - 1, 8))` | Size of the metadata (`naiPool`) and pHash (`pHashPool`) worker pools (`worker-pool.defaultPoolSize`); ignored unless a positive integer. Read once at module load. The server logs the effective value in its "listening" line |
| `KONOMI_PROMPTS_DB_PATH` | `<KONOMI_USER_DATA>/prompts.db` (server dev: `<repoRoot>/database/prompts.db`) | Prompt-tag suggestion DB. In Electron the utility process honors it too (it inherits the env); main's bundled-DB sync and schema-version read always use `<userData>/prompts.db`. The Docker image sets it to `/app/resources/prompts.db`: the bundled DB switched from WAL to a rollback journal at build time, because a read-only WAL database cannot be opened from a directory the app user cannot write |
| `KONOMI_DATA_ROOT` | `/images` | Root directory for image folders (Docker volume mount point) |

### Web vs Electron Differences
| Concern | Electron (`src/app`) | Web (`src/server`) |
|---|---|---|
| DB | SQLite (better-sqlite3), in the utility process | SQLite (`bun:sqlite`, on the main thread) or MariaDB/MySQL, by `KONOMI_DB` |
| Push events | IPC (`webContents.send`) | WebSocket broadcast |
| Image serving | `konomi://` protocol | `GET /api/files/image?path=` |
| Folder selection | `dialog.showOpenDialog()` | auto-registered from `KONOMI_DATA_ROOT` (`AvailableFoldersDialog` lists them) |
| Path security | DB folder roots + transient paths | `KONOMI_DATA_ROOT` + Docker volume isolation |
