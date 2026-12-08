-- PARTY-2: roles and contacts on the single counterparty record (step 2 of
-- docs/generalization/PARTY-unification-plan.md). Additive and backward compatible: new columns with
-- defaults and two new tables. Nothing reads or writes them yet; no existing row changes meaning.
--
-- Del's decisions (2026-12-08, plan §4): the record is "Tərəfdaş" (public.partners); a consignment shop,
-- a founder, a carrier and a customs broker are roles on the same record, like customer and supplier.
--
-- 1. public.partners gets
--      is_consignee, is_owner, is_carrier, is_broker   roles (false by default; PARTY-3 fills them)
--      merged_into_id                                  the partner a merged-away record went into (PARTY-5)
--      director_name, default_price_tier, custom_fields identity fields that today live on customers only
--      updated_at                                      kept by a trigger on every update
-- 2. public.party_contacts: many phones, e-mails and people per partner (one primary per kind).
--      RLS like public.partners: who may see partners sees their contacts; who may edit partners edits them.
-- 3. public.party_migration_log: what the later data steps (PARTY-3..5) change, so each can be undone.
--      Admins read it; only SECURITY DEFINER functions write it (no insert/update/delete grant).
-- Safe to re-run.

-- ─── 1. Partner roles and identity columns ──────────────────────────────────

ALTER TABLE public.partners ADD COLUMN IF NOT EXISTS is_consignee boolean NOT NULL DEFAULT false;
ALTER TABLE public.partners ADD COLUMN IF NOT EXISTS is_owner boolean NOT NULL DEFAULT false;
ALTER TABLE public.partners ADD COLUMN IF NOT EXISTS is_carrier boolean NOT NULL DEFAULT false;
ALTER TABLE public.partners ADD COLUMN IF NOT EXISTS is_broker boolean NOT NULL DEFAULT false;
ALTER TABLE public.partners ADD COLUMN IF NOT EXISTS merged_into_id uuid;
ALTER TABLE public.partners ADD COLUMN IF NOT EXISTS director_name text;
ALTER TABLE public.partners ADD COLUMN IF NOT EXISTS default_price_tier text;
ALTER TABLE public.partners ADD COLUMN IF NOT EXISTS custom_fields jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.partners ADD COLUMN IF NOT EXISTS updated_at timestamptz;

DO $party2$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'partners_merged_into_id_fkey') THEN
    ALTER TABLE public.partners
      ADD CONSTRAINT partners_merged_into_id_fkey FOREIGN KEY (merged_into_id) REFERENCES public.partners(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'partners_merged_into_not_self') THEN
    ALTER TABLE public.partners ADD CONSTRAINT partners_merged_into_not_self CHECK (merged_into_id IS DISTINCT FROM id);
  END IF;
  -- The same rules as the customers columns they will take over.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'partners_default_price_tier_check') THEN
    ALTER TABLE public.partners ADD CONSTRAINT partners_default_price_tier_check
      CHECK (default_price_tier IS NULL OR default_price_tier IN ('retail', 'wholesale', 'distributor'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'partners_director_name_len') THEN
    ALTER TABLE public.partners ADD CONSTRAINT partners_director_name_len
      CHECK (director_name IS NULL OR char_length(director_name) <= 120);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'partners_custom_fields_object') THEN
    ALTER TABLE public.partners ADD CONSTRAINT partners_custom_fields_object CHECK (jsonb_typeof(custom_fields) = 'object');
  END IF;
END
$party2$;

CREATE INDEX IF NOT EXISTS idx_partners_merged_into ON public.partners(merged_into_id) WHERE merged_into_id IS NOT NULL;

COMMENT ON COLUMN public.partners.is_consignee IS 'PARTY-2: role, a shop that holds our goods on consignment (consignment_partners).';
COMMENT ON COLUMN public.partners.is_owner IS 'PARTY-2: role, a founder (owner funds, owner_transactions.owner_id).';
COMMENT ON COLUMN public.partners.is_carrier IS 'PARTY-2: role, a carrier (import_shipments.carrier_id).';
COMMENT ON COLUMN public.partners.is_broker IS 'PARTY-2: role, a customs broker (import cost lines).';
COMMENT ON COLUMN public.partners.merged_into_id IS 'PARTY-2: the partner this deleted record was merged into (PARTY-5).';

-- updated_at: set on every update (a new trigger; nothing else in the row changes).
CREATE OR REPLACE FUNCTION public.party_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.party_touch_updated_at() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_partners_updated_at ON public.partners;
CREATE TRIGGER trg_partners_updated_at
  BEFORE UPDATE ON public.partners
  FOR EACH ROW EXECUTE FUNCTION public.party_touch_updated_at();

-- ─── 2. Contacts ────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.party_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL REFERENCES public.partners(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('phone', 'email', 'person', 'other')),
  value text NOT NULL CHECK (btrim(value) <> ''),
  label text,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_party_contacts_partner ON public.party_contacts(partner_id);
-- One primary contact of each kind per partner.
CREATE UNIQUE INDEX IF NOT EXISTS idx_party_contacts_one_primary
  ON public.party_contacts(partner_id, kind) WHERE is_primary;

DROP TRIGGER IF EXISTS trg_party_contacts_updated_at ON public.party_contacts;
CREATE TRIGGER trg_party_contacts_updated_at
  BEFORE UPDATE ON public.party_contacts
  FOR EACH ROW EXECUTE FUNCTION public.party_touch_updated_at();

COMMENT ON TABLE public.party_contacts IS 'PARTY-2: phones, e-mails and contact people of a partner (Tərəfdaş).';

ALTER TABLE public.party_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.party_contacts FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.party_contacts TO authenticated;
GRANT ALL ON TABLE public.party_contacts TO service_role;

DROP POLICY IF EXISTS party_contacts_select ON public.party_contacts;
CREATE POLICY party_contacts_select ON public.party_contacts FOR SELECT TO authenticated
  USING (
    require_permission('can_view_customers') OR require_permission('can_view_suppliers')
    OR require_permission('can_view_sales') OR require_permission('can_view_purchases')
    OR require_permission('can_create_invoice') OR require_permission('can_create_purchase')
    OR require_permission('can_view_finance') OR require_permission('can_manage_finance')
    OR require_permission('can_view_consignments')
  );
DROP POLICY IF EXISTS party_contacts_insert ON public.party_contacts;
CREATE POLICY party_contacts_insert ON public.party_contacts FOR INSERT TO authenticated
  WITH CHECK (require_permission('can_manage_customers') OR require_permission('can_manage_suppliers') OR require_permission('can_manage_finance'));
DROP POLICY IF EXISTS party_contacts_update ON public.party_contacts;
CREATE POLICY party_contacts_update ON public.party_contacts FOR UPDATE TO authenticated
  USING (require_permission('can_manage_customers') OR require_permission('can_manage_suppliers') OR require_permission('can_manage_finance'))
  WITH CHECK (require_permission('can_manage_customers') OR require_permission('can_manage_suppliers') OR require_permission('can_manage_finance'));
DROP POLICY IF EXISTS party_contacts_delete ON public.party_contacts;
CREATE POLICY party_contacts_delete ON public.party_contacts FOR DELETE TO authenticated
  USING (require_permission('can_manage_customers') OR require_permission('can_manage_suppliers') OR require_permission('can_manage_finance'));

-- ─── 3. Migration log (for the dry-run / undo of PARTY-3..5) ────────────────

CREATE TABLE IF NOT EXISTS public.party_migration_log (
  id bigserial PRIMARY KEY,
  step text NOT NULL,
  run_id uuid NOT NULL,
  table_name text NOT NULL,
  row_id uuid,
  column_name text,
  old_value jsonb,
  new_value jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  undone_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_party_migration_log_run ON public.party_migration_log(run_id);
CREATE INDEX IF NOT EXISTS idx_party_migration_log_row ON public.party_migration_log(table_name, row_id);

COMMENT ON TABLE public.party_migration_log IS
  'PARTY-2: every change of the counterparty data steps (PARTY-3..5), by run, so a run can be undone. Written by SECURITY DEFINER functions only.';

ALTER TABLE public.party_migration_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.party_migration_log FROM anon, authenticated;
GRANT SELECT ON TABLE public.party_migration_log TO authenticated;
GRANT ALL ON TABLE public.party_migration_log TO service_role;
REVOKE ALL ON SEQUENCE public.party_migration_log_id_seq FROM anon, authenticated;
GRANT ALL ON SEQUENCE public.party_migration_log_id_seq TO service_role;

DROP POLICY IF EXISTS party_migration_log_select ON public.party_migration_log;
CREATE POLICY party_migration_log_select ON public.party_migration_log FOR SELECT TO authenticated
  USING (public._guard_is_admin());
