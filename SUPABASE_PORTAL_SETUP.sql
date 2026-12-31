-- EasyTechno v34 optional isolated receipt portal. Run as project owner, then
-- explicitly authorize your own existing auth user using the separate command in INSTALL_FA.
-- No access to or changes to the existing easytechno_state table or save RPC.
begin;
create schema if not exists et_payment_private;
revoke all on schema et_payment_private from public, anon, authenticated;
create table if not exists et_payment_private.operators (
 uid uuid primary key references auth.users(id) on delete cascade
);
create table if not exists et_payment_private.links (
 id uuid primary key default gen_random_uuid(), owner uuid not null references auth.users(id) on delete cascade,
 token_hash text not null unique, document jsonb not null, created_at timestamptz not null default now(),
 expires_at timestamptz not null default 'infinity'::timestamptz, revoked boolean not null default false
);
create table if not exists et_payment_private.receipts (
 id uuid primary key default gen_random_uuid(), link_id uuid not null references et_payment_private.links(id),
 owner uuid not null references auth.users(id) on delete cascade, created_at timestamptz not null default now(),
 amount bigint not null check(amount>0 and amount<=10000000000000), paid_date text not null, reference text not null,
 image text not null, image_hash text not null, status text not null default 'pending' check(status in ('pending','processing','approved','rejected')),
 approved_amount bigint, approved_date text, approved_at timestamptz,
 unique(owner,image_hash)
);
-- Existing finite-expiry rows and revoked links are intentionally unchanged.
alter table et_payment_private.links alter column expires_at set default 'infinity'::timestamptz;
alter table et_payment_private.operators enable row level security;
alter table et_payment_private.links enable row level security;
alter table et_payment_private.receipts enable row level security;
revoke all on all tables in schema et_payment_private from public, anon, authenticated;
create index if not exists et_portal_receipts_owner_status on et_payment_private.receipts(owner,status,created_at desc);
create index if not exists et_portal_receipts_link on et_payment_private.receipts(link_id);
create index if not exists et_portal_links_owner on et_payment_private.links(owner,created_at desc);

create or replace function et_payment_private.require_operator() returns uuid
language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid();
begin
 if u is null or not exists(select 1 from et_payment_private.operators o where o.uid=u) then raise exception 'Operator not authorized' using errcode='42501'; end if;
 return u;
end;$$;
revoke all on function et_payment_private.require_operator() from public,anon,authenticated;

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

create or replace function public.et_portal_public_get(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare l et_payment_private.links%rowtype; statuses jsonb;
begin
 if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then raise exception 'Link unavailable'; end if;
 select * into l from et_payment_private.links where token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex') and not revoked and expires_at>now() and exists(select 1 from et_payment_private.operators o where o.uid=links.owner);
 if not found then raise exception 'Link unavailable'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('status',r.status,'amount',case when r.status='approved' then r.approved_amount else r.amount end,'date',case when r.status='approved' then r.approved_date else r.paid_date end,'created_at',r.created_at) order by r.created_at desc),'[]'::jsonb) into statuses from et_payment_private.receipts r where r.link_id=l.id;
 return jsonb_build_object('document',l.document-'party_key'-'document_id','expires_at',l.expires_at,'receipts',statuses);
end;$$;

create or replace function public.et_portal_public_submit(p_token text,p_amount bigint,p_date text,p_reference text,p_image text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare l et_payment_private.links%rowtype; rid uuid; h text;
begin
 if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' or p_amount is null or p_amount<=0 or p_amount>10000000000000 or p_date is null or p_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' or p_reference is null or p_reference !~ '^[0-9A-Za-z-]{3,64}$' or p_image is null or length(p_image)>800000 or length(p_image)<64 or length(p_image)%4<>0 or p_image !~ '^/9j/[A-Za-z0-9+/]+={0,2}$' then raise exception 'Invalid receipt'; end if;
 select * into l from et_payment_private.links where token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex') and not revoked and expires_at>now() for update;
 if not found then raise exception 'Link unavailable'; end if;
 -- Lock owner row to serialize receipt quota and duplicate checks across links.
 perform 1 from et_payment_private.operators where uid=l.owner for update;
 if not found then raise exception 'Link unavailable'; end if;
 if (select count(*) from et_payment_private.receipts where link_id=l.id)>=5 or (select count(*) from et_payment_private.receipts where owner=l.owner and created_at>now()-interval '1 day')>=100 or (select count(*) from et_payment_private.receipts where owner=l.owner and status in ('pending','processing'))>=100 then raise exception 'Receipt limit reached'; end if;
 h:=encode(sha256(convert_to(p_image,'UTF8')),'hex');
 if exists(select 1 from et_payment_private.receipts where owner=l.owner and (image_hash=h or (reference=p_reference and amount=p_amount and paid_date=p_date and status<>'rejected'))) then raise exception 'Duplicate receipt'; end if;
 insert into et_payment_private.receipts(link_id,owner,amount,paid_date,reference,image,image_hash) values(l.id,l.owner,p_amount,p_date,p_reference,p_image,h) returning id into rid;
 return jsonb_build_object('id',rid,'status','pending');
end;$$;

create or replace function public.et_portal_inbox() returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid:=et_payment_private.require_operator(); n int; items jsonb;
begin
 select count(*) into n from et_payment_private.receipts where owner=u and status in ('pending','processing');
 select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc),'[]'::jsonb) into items from (select r.id,r.amount,r.paid_date,r.reference,r.status,r.approved_amount,r.approved_date,r.created_at,l.document from et_payment_private.receipts r join et_payment_private.links l on l.id=r.link_id where r.owner=u order by (r.status in ('pending','processing')) desc,r.created_at desc limit 100) x;
 return jsonb_build_object('count',n,'items',items);
end;$$;
create or replace function public.et_portal_receipt(p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid:=et_payment_private.require_operator(); result jsonb;
begin
 select jsonb_build_object('id',r.id,'image',r.image,'amount',r.amount,'paid_date',r.paid_date,'reference',r.reference,'status',r.status,'approved_amount',r.approved_amount,'approved_date',r.approved_date,'document',l.document) into result from et_payment_private.receipts r join et_payment_private.links l on l.id=r.link_id where r.owner=u and r.id=p_id;
 if not found then raise exception 'Receipt unavailable'; end if; return result;
end;$$;
create or replace function public.et_portal_claim(p_id uuid,p_amount bigint,p_date text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid:=et_payment_private.require_operator(); r et_payment_private.receipts%rowtype;
begin
 if p_amount is null or p_amount<=0 or p_amount>10000000000000 or p_date is null or p_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then raise exception 'Invalid payment'; end if;
 select * into r from et_payment_private.receipts where owner=u and id=p_id for update;
 if not found or r.status not in ('pending','processing') then raise exception 'Receipt unavailable'; end if;
 if r.status='processing' and (r.approved_amount<>p_amount or r.approved_date<>p_date) then raise exception 'Review already started with different terms'; end if;
 update et_payment_private.receipts set status='processing',approved_amount=p_amount,approved_date=p_date where id=p_id;
 return jsonb_build_object('status','processing');
end;$$;
create or replace function public.et_portal_finish(p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid:=et_payment_private.require_operator(); r et_payment_private.receipts%rowtype;
begin
 select * into r from et_payment_private.receipts where owner=u and id=p_id for update;
 if not found or r.status not in ('processing','approved') then raise exception 'Receipt unavailable'; end if;
 if r.status='processing' then update et_payment_private.receipts set status='approved',approved_at=now() where id=p_id; end if;
 return jsonb_build_object('status','approved');
end;$$;
create or replace function public.et_portal_reject(p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid:=et_payment_private.require_operator();
begin
 update et_payment_private.receipts set status='rejected' where owner=u and id=p_id and status='pending';
 if not found then raise exception 'Only pending receipts may be rejected'; end if;
 return jsonb_build_object('status','rejected');
end;$$;
create or replace function public.et_portal_links() returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid:=et_payment_private.require_operator(); a jsonb;
begin
 select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc),'[]'::jsonb) into a from (select id,document-'party_key'-'document_id' as document,created_at,expires_at,revoked from et_payment_private.links where owner=u order by created_at desc limit 100)x;return a;
end;$$;
create or replace function public.et_portal_revoke(p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid:=et_payment_private.require_operator();
begin update et_payment_private.links set revoked=true where owner=u and id=p_id;if not found then raise exception 'Link unavailable';end if;return jsonb_build_object('revoked',true);end;$$;
create or replace function public.et_portal_count() returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid:=et_payment_private.require_operator(); n int;
begin select count(*) into n from et_payment_private.receipts where owner=u and status in ('pending','processing');return jsonb_build_object('count',n);end;$$;
-- All functions default to no public execute. Only the two capability endpoints
-- are exposed to anon, and every operator function checks the explicit allowlist.
do $$ declare f text; begin
 foreach f in array array['et_portal_create(text,jsonb)','et_portal_public_get(text)','et_portal_public_submit(text,bigint,text,text,text)','et_portal_inbox()','et_portal_count()','et_portal_receipt(uuid)','et_portal_claim(uuid,bigint,text)','et_portal_finish(uuid)','et_portal_reject(uuid)','et_portal_links()','et_portal_revoke(uuid)'] loop
 execute 'revoke all on function public.'||f||' from public,anon,authenticated';
 execute 'grant execute on function public.'||f||' to authenticated';
 end loop;
end $$;
grant execute on function public.et_portal_public_get(text),public.et_portal_public_submit(text,bigint,text,text,text) to anon;
commit;
notify pgrst,'reload schema';
