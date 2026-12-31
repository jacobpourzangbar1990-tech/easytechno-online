-- EasyTechno V34: permanent NEW receipt links until manually revoked.
-- For an EXISTING installed payment portal only. Back up before executing.
-- Does not change existing link rows, receipts, operators, invoice data or sync RPC.
BEGIN;
ALTER TABLE et_payment_private.links ALTER COLUMN expires_at SET DEFAULT 'infinity'::timestamptz;

create or replace function public.et_portal_create(p_token text,p_doc jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid:=et_payment_private.require_operator(); k uuid; doc jsonb;
begin
 if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' or p_doc is null or jsonb_typeof(p_doc)<>'object' or octet_length(p_doc::text)>6000 then raise exception 'Invalid link'; end if;
 if coalesce(p_doc->>'kind','') not in ('invoice','service','quote','statement') or length(coalesce(p_doc->>'number','')) not between 1 and 160 or length(coalesce(p_doc->>'name','')) not between 1 and 120 or length(coalesce(p_doc->>'party_key','')) not between 1 and 300 or length(coalesce(p_doc->>'document_id','')) not between 1 and 200 or coalesce(p_doc->>'amount','') !~ '^[0-9]{1,14}$' or coalesce(p_doc->>'date','') !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then raise exception 'Invalid document'; end if;
 if jsonb_typeof(p_doc->'bank') is distinct from 'object' then raise exception 'Invalid bank'; end if;
 -- Explicit allowlist: do not store a full invoice, phone, ledger or arbitrary payload.
 doc:=jsonb_build_object('kind',p_doc->>'kind','number',p_doc->>'number','name',p_doc->>'name','party_key',p_doc->>'party_key','document_id',p_doc->>'document_id','amount',(p_doc->>'amount')::bigint,'date',p_doc->>'date','bank',jsonb_build_object('bank',left(p_doc->'bank'->>'bank',80),'holder',left(p_doc->'bank'->>'holder',120),'card',left(p_doc->'bank'->>'card',16),'iban',left(p_doc->'bank'->>'iban',26),'account',left(p_doc->'bank'->>'account',40)));
 if (select count(*) from et_payment_private.links where owner=u and created_at>now()-interval '1 day')>=100 then raise exception 'Daily link limit'; end if;
 insert into et_payment_private.links(owner,token_hash,document,expires_at) values(u,encode(sha256(convert_to(p_token,'UTF8')),'hex'),doc,'infinity'::timestamptz) returning id into k;
 return jsonb_build_object('id',k,'permanent',true,'expires_at','infinity','expires_in_days',null::integer);
end;$$;

REVOKE ALL ON FUNCTION public.et_portal_create(text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.et_portal_create(text,jsonb) TO authenticated;
COMMIT;
NOTIFY pgrst,'reload schema';
-- Read-only confirmation; default should contain infinity.
SELECT column_default FROM information_schema.columns
WHERE table_schema='et_payment_private' AND table_name='links' AND column_name='expires_at';
