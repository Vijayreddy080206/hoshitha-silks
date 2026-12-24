# Hoshitha Boutique — Operations, Deployment & Recovery Runbook

## 1. Environment Variables
Copy `web/.env.example` to `web/.env.local` (never commit `.env.local`).

### Required in Production
- `BETTER_AUTH_URL`: public `https://` origin (e.g. `https://hoshitha.in`)
- `BETTER_AUTH_SECRET`: cryptographically random string, **≥ 32 characters**
- `DATABASE_URL`: managed PostgreSQL 17 connection string (Neon, Supabase, RDS, etc.)
- `SKIP_AUTO_MIGRATE=true` when running `npm --prefix web run db:migrate` as a deploy step
- `STAFF_PHONES` and/or `STAFF_EMAILS`: comma-separated **verified** identities allowed into `/admin`
- `SMS_PROVIDER` (`msg91` or `twilio`) + provider keys (`MSG91_AUTH_KEY`, templates, or Twilio creds)
- `EMAIL_PROVIDER=resend` + `RESEND_API_KEY` + verified domain `EMAIL_FROM`
- `CRON_SECRET`: random string ≥ 16 chars (32+ recommended) for `POST /api/internal/dispatch-messages` and `GET /api/internal/health`

### Optional / External Integrations Pending Credentials
| Integration | Required Env Vars | Live Status |
|---|---|---|
| PostgreSQL 17 | `DATABASE_URL`, `DATABASE_POOL_MAX` | Schema & verifier script ready; awaiting hosted DB |
| Razorpay (UPI/cards/netbanking) | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Boundary verified (fail-closed `503`); awaiting keys |
| MSG91 / Twilio SMS | `SMS_PROVIDER`, `MSG91_*` or `TWILIO_*` | Timeouts & error handling verified; awaiting keys |
| Resend Email | `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM` | Timeouts & sandbox-sender warning ready; awaiting keys |
| Object Storage (S3/R2/Blob) | Adapter swap in `web/src/backend/storage/photos.ts` | `PhotoStorage` interface complete (`save`/`read`/`exists`/`remove`/`usageBytes`); awaiting bucket |
| Reverse Proxy IP Trust | `TRUSTED_PROXY_IP_HEADER` (single-value header, e.g. `cf-connecting-ip`) | Rightmost-hop / single-value policy ready; **never** pass unstripped XFF to Better Auth |
| GST Tax Invoice | `SELLER_GSTIN` | Inclusive invoice calculator verified; verify HSN/rates with CA |
| Store Contact Details | `web/src/shared/site.ts` | Still contains placeholder WhatsApp & email |

## 2. Deployment & Database Migrations
1. Back up the database first (`pg_dump -Fc` or managed PITR snapshot).
2. Run standalone migrations (serialized with a dedicated-client PostgreSQL advisory lock):
   ```bash
   DATABASE_URL="postgres://..." npm --prefix web run db:migrate
   ```
3. Build and start with `SKIP_AUTO_MIGRATE=true`:
   ```bash
   npm --prefix web run build
   SKIP_AUTO_MIGRATE=true npm --prefix web run start
   ```
4. Schedule the notification outbox & maintenance worker every 1–5 minutes:
   ```bash
   curl -fsS -X POST https://your-domain.in/api/internal/dispatch-messages \
     -H "Authorization: Bearer $CRON_SECRET"
   ```
   This atomically dispatches due notifications AND prunes `rate_limit` rows older than 24h.

## 3. Backups, Retention, Encryption & Restoration Drill
### Policy (Recommended for Production)
- **Schedule:** Automated daily full PostgreSQL backup + continuous WAL / Point-in-Time Recovery (PITR) on managed Postgres (Neon / Supabase / RDS).
- **Retention:** 7 daily, 4 weekly, 12 monthly encrypted snapshots (plus accounting retention for order history).
- **Encryption:** AES-256 at rest on backup storage, TLS in transit; keep encryption keys outside the repo.
- **Integrity check:** Monthly automated restore drill into an isolated staging DB.

### Local Backup & Restore Drill (Embedded PGlite + Uploads)
1. Stop the site (`Ctrl+C`).
2. Copy the entire `web/.data/` folder (`pglite/` and `uploads/`) to encrypted backup storage.
3. Restore by copying back to `web/.data/` while stopped, then starting and checking `/api/health`.

### Production PostgreSQL Backup & Restore
```bash
# Backup (compressed custom format)
pg_dump "$DATABASE_URL" -Fc --no-owner --no-acl -f "hoshitha-$(date +%F).dump"

# Verify archive integrity without modifying any DB
pg_restore --list "hoshitha-YYYY-MM-DD.dump" | head -n 40

# Restore into a separate isolated staging DB
pg_restore --no-owner --no-acl --clean --if-exists -d "$STAGING_DATABASE_URL" "hoshitha-YYYY-MM-DD.dump"
```
Post-restore verification checks:
1. Row counts match source for `user`, `product`, `order`, `order_item`, `order_message`, `audit_log`.
2. Monetary sum check: `SELECT sum(total_paise) FROM "order"` matches source exactly.
3. Integrity check: `SELECT count(*) FROM "order" WHERE total_paise != subtotal_paise + extras_paise + shipping_paise` returns `0`.
4. Smoke check: `GET /api/health` returns `200 {"ok":true}`.

## 4. Rollback & Incident Response
1. **Application rollback:** Redeploy previous immutable build/commit. All migrations through `0005` are non-destructive and additive (`integer → bigint` acquires `ACCESS EXCLUSIVE` briefly during migration; new checks/indexes/tables). Note: prior app builds assume values fit within `int4`.
2. **Irreversible migrations:** Never issue destructive `DROP`/`TRUNCATE` in place. Use expand/contract (add new column → backfill → switch reads/writes → drop later in a separate release).
3. **Database corruption / bad write:** Freeze traffic (maintenance page), capture a forensic `pg_dump`, restore from the latest clean PITR timestamp into a new database, verify checks above, then swap `DATABASE_URL`.
4. **Incident triage endpoints:**
   - Public liveness: `GET /api/health` → `200 {"ok":true}` or `503 {"ok":false}`
   - Authenticated diagnostics: `GET /api/internal/health` (`Authorization: Bearer $CRON_SECRET`) → DB status, outbox queue counts (`pending`/`sending`/`retrying`/`exhausted`), storage usage vs quota, integration config flags.
   - Structured logs: JSON lines from `src/backend/logger.ts` with automatic redaction of secrets, passwords, tokens, OTP codes, cookies, and API keys. Key stdout log events to alert on: `internal.health_failed`, `worker.unauthorized`, `worker.dispatch_failed`, `auth.blocked_admin_path`, `webhook.razorpay_invalid_signature`, `webhook.razorpay_failed`, `email.using_sandbox_sender`. Payment reconciliation mismatches/warnings (`payment.reconciliation_*`, `payment.partial_refund`) are persisted in the **`audit_log`** database table.

## 5. Known Remaining Dependencies
- **Dev-only advisory:** `drizzle-kit@0.31.11` depends transitively on `@esbuild-kit/esm-loader → esbuild <= 0.24.2` (moderate dev-server advisory GHSA-67mh-4wv8-2f99; no non-breaking upgrade exists yet). Not used in production runtime.
- **Next.js:** Upgraded to `16.5.3` (matching `eslint-config-next@16.5.3`).
- **Real PostgreSQL 17 CI verification:** Automated in `.github/workflows/ci.yml` via `scripts/verify-postgres.ts` and `npm run db:migrate`.
