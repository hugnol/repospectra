# @fixture/home-tracker

## System

- **ID:** `@fixture/home-tracker`
- **Description:** Home Tracker is a self-hosted household inventory app for tracking supplies, chores, and warranties. Contact <email> or see ~/private/notes. Token: [REDACTED] and API_KEY=[REDACTED]
- **Repository:** `node-home-tracker` (root `.`)
- **Components:** 3
- **Languages:** `sql` (1 files), `typescript` (4 files)
- **Package managers:** `pnpm@9.15.0`
- **Build systems:** `turbo`
- **Frameworks:** `hono` (^5.0.0), `vitest` (^3.0.0)
- **Databases:** `sqlite` (orm `drizzle`)

## Component: @fixture/home-tracker (`.`)

- **Kind:** `workspace-root`
- **Ecosystem:** `node`
- **Language:** `typescript`
- **Path:** `.`
- **Routes:** 0
- **Environment:** `LOG_LEVEL`, `ROOT_TOKEN` (sensitive)
- **Scripts:** `build` (commands in JSON)
- **Docs:** `README.md`, `docs/guide.md`
- **Dev dependencies:** 1 (see JSON)

## Component: @fixture/server (`apps/server`)

- **Kind:** `application`
- **Ecosystem:** `node`
- **Language:** `typescript`
- **Path:** `apps/server`
- **Entrypoints:** `src/index.ts`
- **Frameworks:** `hono` (^5.0.0), `vitest` (^3.0.0)
- **Routes:** 3
  - `GET /api/health` — source `apps/server/src/index.ts:5`, framework `hono`, confidence `medium`
  - `POST /api/items` — source `apps/server/src/index.ts:6`, framework `hono`, confidence `medium`
  - `GET /api/items/:param` — source `apps/server/src/index.ts:7`, framework `hono`, confidence `low`
- **Environment:** `BUN_PORT`, `DATABASE_URL` (sensitive), `JWT_SECRET` (sensitive), `PORT`, `VITE_MODE`
- **Scripts:** `deploy`, `dev`, `start` (commands in JSON)
- **Docs:** `apps/server/README.md`
- **Runtime dependencies:** `hono` (^5.0.0), `zod` (^4.0.0)
- **Internal dependencies:** `@fixture/db` (workspace:*)
- **Dev dependencies:** 1 (see JSON)

## Component: @fixture/db (`packages/db`)

- **Kind:** `library`
- **Ecosystem:** `node`
- **Language:** `typescript`
- **Path:** `packages/db`
- **Entrypoints:** `src/index.ts`
- **Routes:** 0
- **Database:** engine `sqlite`, orm `drizzle`, migrations `drizzle`, 3 tables (`audit_log`, `session`, `user`)
- **Docs:** `packages/db/README.md`
- **Runtime dependencies:** `better-sqlite3` (^11.0.0), `drizzle-orm` (^0.40.0)
- **Dev dependencies:** 1 (see JSON)

## Graph

- `apps/server` → `packages/db` (`workspace`)
