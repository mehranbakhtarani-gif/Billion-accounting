# Billion — Supabase architecture and migration

Target Supabase project: **Billion** (`pnzxxdaxvjfacztussxl`, region `eu-west-1`). The previous Holoo pro Supabase project is not the target for this repository.

## Active application path

- Browser client: `src/lib/supabaseClient.ts` (publishable key only).
- Passwordless session and enrollment: `src/lib/supabaseEnrollment.ts`.
- Company-scoped accounting records: `public.billion_records`.
- Company membership: `public.billion_company_members`.
- Device registry and one-time invitations: `public.billion_company_devices`, `public.billion_company_invites`.
- Atomic batch write RPC: `billion_apply_record_batch`.
- Device heartbeat RPC: `billion_touch_device`.
- Realtime subscription: Supabase Realtime on `billion_records`.
- Offline snapshots and outbox: local IndexedDB. Supabase is the cloud authority after enrollment.

## Database migration order

The repository contains five baseline migrations already applied to the project. Two additional enrollment migrations are staged on `feature/mehran-only-device-otp` and must be applied only during the coordinated release:

1. `20261123001513_billion_core_schema_secure_enrollment.sql`
2. `20261123001517_billion_inventory_lots_fifo_records.sql`
3. `20261123001518_billion_device_aware_operation_log.sql`
4. `20261123001546_billion_harden_enrollment_rpc.sql`
5. `20261123001607_billion_invoker_rls_accounting_writes.sql` (applied)
6. `20261130100000_mehran_only_device_otp.sql` (staged; not applied)
7. `20261130110000_six_digit_device_invite_codes.sql` (staged; not applied)

The baseline is additive and leaves the legacy `holoo_apex_*` tables untouched. It creates one-company, membership, device, invite, record and operation-log structures. The later migrations add the FIFO record types, device sequencing, atomic idempotent batch writes and invoker-based RLS policies.

## One-time setup still required

1. Supabase Authentication → Sign In / Providers → enable **Anonymous Sign-Ins**. This is required by `signInAnonymously()` in the PWA. Verify this setting before end-to-end enrollment; the project-management API does not expose its current value.
2. The first installation uses a one-time bootstrap token. Only its SHA-256 hash is stored in the non-exposed `billion_private.bootstrap_credentials` schema; the raw token is never committed to GitHub or put in a Vite variable. The currently stored credential has expired and must be re-provisioned after the staged enrollment migration is applied.
3. After bootstrap, the owner creates one-time invitations, each valid for 24 hours. The raw invitation is shown once; only its hash is stored.
4. The database enforces a maximum of three active devices. Device IDs are metadata, not credentials. Device invitations are six-digit, single-use, and expire after 24 hours; the first device is Mehran and only it may issue invitations.

## Security model

- The PWA contains only a publishable key. Service-role credentials are used only by the deployed `billion-enrollment` Edge Function.
- The Edge Function requires a valid Supabase JWT (`verify_jwt=true`) and checks the caller identity before enrollment.
- Reads and writes are scoped by RLS membership. Accounting batch writes and device heartbeat use `SECURITY INVOKER`; bootstrap/invite-consumption RPCs are restricted to `service_role`.
- Invitation and bootstrap secrets are stored as SHA-256 hashes and are single-use. Invite expiry is 24 hours.
- Inventory lot movements are append-only at the database policy and RPC layers.

## Current validation status

- The five baseline migrations are applied to project `pnzxxdaxvjfacztussxl`; the two Mehran-only six-digit enrollment migrations are staged but not applied.
- The deployed `billion-enrollment` function is still the previous version; the updated Edge Function must be deployed together with the updated PWA and migrations.
- The active application branch has no Firebase SDK dependency in `package.json`; a CI guard now rejects Firebase/Firestore references under `src`, `package.json`, or `.env.example`.
- `bootstrap_credentials` currently has one expired credential; a new one-time bootstrap token must be provisioned after the enrollment migration is applied.
- No Billion company, Auth user, or Billion accounting record exists yet. Verify Anonymous Auth, then complete bootstrap, three-device enrollment, invoice/voucher/inventory synchronization, and offline/reconnect tests before production use.
- Legacy `holoo_apex_*` tables and the old `holoo-apex-api` function are intentionally preserved pending a separate dependency/data-retention review.
