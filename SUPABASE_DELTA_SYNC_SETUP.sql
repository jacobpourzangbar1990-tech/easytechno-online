-- EasyTechno V32: optional smaller uploads using the existing revision-checked save RPC.
-- Run in the SQL Editor of the SAME Supabase project, after a verified backup.
-- No existing table, policy, data, or RPC is changed. No secret keys are needed.
BEGIN;
-- Fail before installation if the original endpoint is not compatible.
DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='easytechno_save'
      AND p.pronargs=3
      AND p.proargnames @> ARRAY['p_expected','p_payload','p_checkpoint','new_revision']::text[]
  ) THEN
    RAISE EXCEPTION 'Original EasyTechno save RPC signature not found; no changes installed';
  END IF;
END;
$preflight$;
CREATE OR REPLACE FUNCTION public.easytechno_save_delta_v1(p_expected bigint, p_patch jsonb)
RETURNS TABLE(new_revision bigint)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_state public.easytechno_state%ROWTYPE;
  v_payload jsonb;
  v_storage jsonb;
  v_docs jsonb;
  v_doc jsonb;
  v_key text;
  v_id text;
  v_private_mode text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501';
  END IF;
  IF p_expected IS NULL OR p_expected < 1 OR p_patch IS NULL OR jsonb_typeof(p_patch) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_patch->'storageSet') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_patch->'storageDelete') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_patch->'documentsSet') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_patch->'documentsDelete') IS DISTINCT FROM 'array'
     OR coalesce(p_patch->>'privateMode','') NOT IN ('keep','set','delete') THEN
    RAISE EXCEPTION 'Invalid delta format' USING ERRCODE='22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_patch) k WHERE k NOT IN ('storageSet','storageDelete','documentsSet','documentsDelete','privateMode','privateBackup')) THEN
    RAISE EXCEPTION 'Unknown delta field' USING ERRCODE='22023';
  END IF;
  SELECT s.* INTO v_state FROM public.easytechno_state AS s WHERE s.id=1;
  IF NOT FOUND OR v_state.revision IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'Revision conflict; refresh before retrying' USING ERRCODE='40001';
  END IF;
  v_payload := v_state.payload::jsonb;
  IF v_payload->>'format' IS DISTINCT FROM 'easytechno-cloud-v1'
     OR jsonb_typeof(v_payload->'storage') IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_payload->'documents') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid existing snapshot' USING ERRCODE='22023';
  END IF;
  v_storage := v_payload->'storage';
  FOR v_key IN SELECT jsonb_array_elements_text(p_patch->'storageDelete') LOOP
    IF v_key IS NULL OR v_key !~* '^(shop|products|reminder|account)' OR v_key ~ '^shop(AutoBackupConfig|FinanceArchiveLast|AccordionState)' THEN
      RAISE EXCEPTION 'Invalid storage key' USING ERRCODE='22023';
    END IF;
    v_storage := v_storage - v_key;
  END LOOP;
  FOR v_key IN SELECT jsonb_object_keys(p_patch->'storageSet') LOOP
    IF v_key !~* '^(shop|products|reminder|account)' OR v_key ~ '^shop(AutoBackupConfig|FinanceArchiveLast|AccordionState)'
       OR jsonb_typeof(p_patch->'storageSet'->v_key) IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'Invalid storage value' USING ERRCODE='22023';
    END IF;
  END LOOP;
  v_storage := v_storage || (p_patch->'storageSet');
  v_payload := jsonb_set(v_payload, '{storage}', v_storage);
  v_docs := v_payload->'documents';
  FOR v_id IN SELECT jsonb_array_elements_text(p_patch->'documentsDelete') LOOP
    IF coalesce(v_id,'')='' THEN RAISE EXCEPTION 'Invalid document id' USING ERRCODE='22023'; END IF;
    SELECT coalesce(jsonb_agg(d ORDER BY n),'[]'::jsonb) INTO v_docs
      FROM jsonb_array_elements(v_docs) WITH ORDINALITY a(d,n) WHERE d->>'id' IS DISTINCT FROM v_id;
  END LOOP;
  FOR v_doc IN SELECT jsonb_array_elements(p_patch->'documentsSet') LOOP
    v_id := v_doc->>'id';
    IF jsonb_typeof(v_doc) IS DISTINCT FROM 'object' OR coalesce(v_id,'')='' OR coalesce(v_doc->>'owner','')=''
       OR jsonb_typeof(v_doc->'data') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'Invalid document' USING ERRCODE='22023';
    END IF;
    SELECT coalesce(jsonb_agg(d ORDER BY n),'[]'::jsonb) INTO v_docs
      FROM jsonb_array_elements(v_docs) WITH ORDINALITY a(d,n) WHERE d->>'id' IS DISTINCT FROM v_id;
    v_docs := v_docs || jsonb_build_array(v_doc);
  END LOOP;
  v_payload := jsonb_set(v_payload,'{documents}',v_docs);
  v_private_mode := p_patch->>'privateMode';
  IF v_private_mode='delete' THEN v_payload := v_payload - 'privateBackup';
  ELSIF v_private_mode='set' THEN
    IF jsonb_typeof(p_patch->'privateBackup') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Invalid private backup' USING ERRCODE='22023';
    END IF;
    v_payload := jsonb_set(v_payload,'{privateBackup}',p_patch->'privateBackup',true);
  END IF;
  IF octet_length(v_payload::text)>27262976 THEN
    RAISE EXCEPTION 'Snapshot too large' USING ERRCODE='22023';
  END IF;
  -- The established RPC retains full authority and its compare-and-swap revision check.
  -- A concurrent save between the read and this call must be rejected by that RPC.
  v_state.payload := v_payload;
  RETURN QUERY SELECT r.new_revision::bigint
    FROM public.easytechno_save(p_expected=>v_state.revision, p_payload=>v_state.payload, p_checkpoint=>false) AS r;
END;
$function$;
REVOKE ALL ON FUNCTION public.easytechno_save_delta_v1(bigint,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.easytechno_save_delta_v1(bigint,jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
-- Read-only verification (does not send, edit, or delete the user's records).
SELECT routine_name, security_type
FROM information_schema.routines
WHERE routine_schema='public' AND routine_name='easytechno_save_delta_v1';
