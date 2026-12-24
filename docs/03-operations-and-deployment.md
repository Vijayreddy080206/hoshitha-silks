# Hoshitha Boutique — Operations, Deployment & Recovery Runbook

## 1. Environment Variables
Copy `web/.env.example` to `web/.env.local` (never commit `.env.local`).

### Required in Production
- `BETTER_AUTH_URL`: public `https://` origin (e.g. `https://hoshitha.in`)
- `BETTER_AUTH_SECRET`: cryptographically random string, **≥ 32 characters**
- `DATABASE_URL`: managed PostgreSQL connection string (Neon, Supabase, RDS, etc.)
- `SKIP_AUTO_MIGRATE=true` when running `npm --prefix web run db:migrate` as a deploy step
- `STAFF_PHONES` and/or `STAFF_EMAILS`: comma-separated **verified** identities allowed into `/admin`
- `SMS_PROVIDER` (`msg91` or `twilio`) + provider keys
- `EMAIL_PROVIDER=resend` + `RESEND_API_KEY` + `EMAIL_FROM`
- `CRON_SECRET`: random string ≥ 16 chars for `POST /api/internal/dispatch-messages`

### Optional / External Integrations Pending Credentials
- **Razorpay (UPI, cards, net banking):** `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
  - Webhook endpoint: `POST /api/webhooks/razorpay`
  - Events to subscribe: `payment.captured`, `payment.failed`, `refund.processed`
- **Reverse proxy IP header:** `TRUSTED_PROXY_IP_HEADER` (only set when the proxy strips client-supplied headers, e.g. `cf-connecting-ip`)
- **Object storage (S3 / R2 / Blob):** replace `localPhotoStorage` in `web/src/backend/storage/photos.ts` before deploying to stateless/serverless hosts

## 2. Deployment & Database Migrations
1. Back up the database first (`pg_dump` or Neon/Supabase snapshot).
2. Run standalone migrations (serialized with PostgreSQL advisory lock):
   ```bash
   DATABASE_URL="postgres://..." npm --prefix web run db:migrate
   ```
3. Build and start with `SKIP_AUTO_MIGRATE=true`:
   ```bash
   npm --prefix web run build
   SKIP_AUTO_MIGRATE=true npm --prefix web run start
   ```
4. Schedule the notification outbox worker every 1–5 minutes:
   ```bash
   curl -X POST https://your-domain.in/api/internal/dispatch-messages \
     -H "Authorization: Bearer $CRON_SECRET"
   ```

## 3. Backups & Restoration Drill
### Local (Embedded PGlite + Uploads)
1. Stop the site (`Ctrl+C`).
2. Copy the entire `web/.data/` folder (`pglite/` and `uploads/`).
3. Restore by replacing `web/.data/` while stopped, then restarting.

### Production (PostgreSQL)
```bash
# Backup
pg_dump "$DATABASE_URL" -Fc -f hoshitha-$(date +%F).dump

# Restore to a clean staging database to verify
pg_restore --no-owner --clean --if-exists -d "$STAGING_DATABASE_URL" hoshitha-YYYY-MM-DD.dump
```
Always test restores periodically against a non-production database before trusting backups.

## 4. Rollback Procedure
1. Roll back application deployment to the previous immutable release/commit.
2. All schema migrations in `src/database/migrations/` are additive/non-destructive (`0005` widens `integer` → `bigint`, adds check constraints, indexes, and new tables), so prior app builds stay compatible in almost all cases.
3. Only restore a `pg_dump` snapshot if a data corruption event occurred (never run destructive `DROP` scripts in production).

## 5. Health & Monitoring
- **Liveness / DB readiness:** `GET /api/health` returns `200 {"ok":true}` or `503 {"ok":false}` (does not leak internal engine details).
- **Structured logs:** JSON lines emitted via `src/backend/logger.ts` with automatic redaction of secrets, passwords, tokens, OTP codes, cookies, and API keys.
- **Notification queue health:** shown in `/admin` Overview when messages are retrying or exhausted, and returned from `POST /api/internal/dispatch-messages`.

## 6. Known Limitations Before Launch
- `web/src/shared/site.ts` still contains placeholder WhatsApp (`919999999999`) and email (`hello@hoshitha.example`).
- `web/src/backend/storage/photos.ts` writes to local disk (`web/.data/uploads`). Serverless / multi-instance deployments require an object storage adapter (S3 / R2 / Vercel Blob).
- Online payments (Razorpay), SMS (MSG91/Twilio), email (Resend), and live courier tracking APIs require real merchant/provider credentials.
- `next` in `package.json` is currently `16.5.0`; upgrade to `16.5.3` when convenient (see final audit notes).
- `drizzle-kit` has a transitive dev-only moderate `esbuild <= 0.24.2` advisory (`npm audit`).
