# CommuteNG Backend

Express.js API backend for CommuteNG.

## Stack
- **Runtime:** Node.js 22 (TypeScript, `tsx watch` for dev)
- **Framework:** Express.js
- **Database:** PostgreSQL via Supabase (Pool from `pg`)
- **Validation:** Zod
- **Auth:** JWT + bcrypt

## Build & Run
- **Development:** `npm run dev` (uses `tsx watch`, port 3001)
- **Build:** `npm run build` (runs `tsc` → `dist/`)
- **Production:** `npm start` (runs `node dist/server.js`)
- **Linting:** `npm run lint` (ESLint 9 flat config)

## Architecture
- `src/server.ts` — Entry point, mounts all routes under `/api/`.
- `src/routes/` — Express handlers by domain: `auth.ts`, `users.ts`, `commutes.ts`, `rides.ts`, `notifications.ts`, `chat.ts`, `verification.ts`.
- `src/services/` — Business logic and DB access. Routes delegate here.
- `src/middleware/auth.ts` — `authenticateToken` (JWT Bearer), `optionalAuth`.
- `src/middleware/errorHandler.ts` — Global error formatting.
- `src/config/database.ts` — PostgreSQL pool init, schema creation, migrations.
- `src/config/index.ts` — Env var loading (`SUPABASE_DATABASE_URL`, `JWT_SECRET`, SMTP settings).
- `src/config/auth.ts` — JWT sign/verify helpers.

## Patterns
- **Validation:** Zod schemas for all incoming request bodies/query params.
- **Error Handling:** Throw errors in services; `errorHandler.ts` formats JSON responses.
- **DB Access:** `getDb().prepare(sql).run/get/all(params)` — async wrapper around `pg` Pool.
- **Parameterized queries:** Use `?` or `@named` params (auto-converted to `$1`, `$2`…).

## Environment
Copy `.env.example` to `.env`. Required:
- `SUPABASE_DATABASE_URL` — PostgreSQL connection string
- `JWT_SECRET` — token signing key
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` — outbound email via our own SMTP engine (`src/services/emailService.ts`). Leave `SMTP_HOST` empty in dev to use the `_debug_otp` fallback.
- `FRONTEND_BASE_URL` — for password-reset links

## Common Pitfalls
- **Database:** This is PostgreSQL, not SQLite. The `pg` Pool is async — all DB calls are `await`.
- **Tests:** The suite TRUNCATEs every table, so `TEST_DATABASE_URL` must be a **local** database (localhost / 127.0.0.1 / ::1). `src/__tests__/setup.ts` refuses to start against any other host — managed DBs (Tiger, Supabase) are rejected by design. Default: `postgresql://…@localhost:5433/commute_ng_test` (compose Postgres).
- **Schema migrations:** Inline `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` in `database.ts` — additive only.
- **Security:** `.env` contains real credentials. Never commit secrets. `.env` is excluded via `.gitignore` at both root and backend level.
