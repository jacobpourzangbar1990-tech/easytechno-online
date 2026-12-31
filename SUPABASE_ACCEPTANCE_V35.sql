-- Additive migration; requires the existing V30 receipt portal operator table.
begin;
create schema if not exists et_accept_private;
revoke all on schema et_accept_private from public,anon,authenticated;
create table if not exists et_accept_private.profiles(
 owner uuid not null, party text not null, profile jsonb not null,
 updated_at timestamptz not null default now(), primary key(owner,party));
create table if not exists et_accept_private.documents(
 id uuid primary key default gen_random_uuid(), owner uuid not null, party text not null,
 snapshot jsonb not null, profile jsonb not null, phone text not null,
 token_hash text unique not null, code_hash text, doc_hash text not null,
 created_at timestamptz not null default clock_timestamp(), expires_at timestamptz not null default clock_timestamp()+interval '5 minutes',
 attempts integer not null default 0, status text not null default 'pending'
 check(status in ('pending','accepted','rejected','revoked','locked')),
 delivery text not null default 'uncertain', provider_ref text,
 verified_at timestamptz, signature text, consent text);
create table if not exists et_accept_private.messages(
 id uuid primary key default gen_random_uuid(), owner uuid not null, party text not null,
 phone text not null, stage text not null, body text not null,
 created_at timestamptz not null default clock_timestamp(), delivery text not null default 'uncertain', provider_ref text);
alter table et_accept_private.profiles enable row level security;
alter table et_accept_private.documents enable row level security;
alter table et_accept_private.messages enable row level security;
revoke all on all tables in schema et_accept_private from public,anon,authenticated;
create index if not exists et_accept_doc_owner on et_accept_private.documents(owner,party,created_at desc);
create index if not exists et_accept_msgs_owner on et_accept_private.messages(owner,party,created_at desc);
-- All calls MUST come from the Edge Function with service_role; no browser direct access.
create or replace function public.et_accept_v35(p_action text,p_owner uuid,p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d et_accept_private.documents%rowtype; x jsonb; r jsonb; ident uuid; ph text; kparty text:=p->>'party'; stamp timestamptz:=clock_timestamp();
begin
 if p_action in ('view','verify') then
  select * into d from et_accept_private.documents where token_hash=p->>'token_hash' for update;
  stamp:=clock_timestamp();
  if not found or not exists(select 1 from et_payment_private.operators where uid=d.owner) then return jsonb_build_object('status','unavailable'); end if;
  if d.expires_at<=stamp or d.status not in ('pending') then return jsonb_build_object('status',case when d.status='pending' then 'expired' else d.status end); end if;
  if p_action='view' then return jsonb_build_object('status','pending','snapshot',d.snapshot,'profile',d.profile-'nationalId'-'secondPhone'-'phone','expires_at',d.expires_at); end if;
  if d.attempts>=5 then return jsonb_build_object('status','locked'); end if;
  if d.code_hash is distinct from p->>'code_hash' then
   update et_accept_private.documents set attempts=attempts+1,status=case when attempts+1>=5 then 'locked' else 'pending' end,code_hash=case when attempts+1>=5 then null else code_hash end where id=d.id;
   return jsonb_build_object('status',case when d.attempts+1>=5 then 'locked' else 'wrong' end);
  end if;
  if p->>'decision' not in ('accepted','rejected') then raise exception 'invalid decision'; end if;
  if p->>'decision'='accepted' and (coalesce(p->>'signature','') !~ '^data:image/png;base64,[A-Za-z0-9+/]+={0,2}$' or length(p->>'signature') not between 100 and 160000 or p->>'consent' is distinct from 'مفاد این نسخه از سند، مبلغ، اقلام و شرایط پرداخت را مطالعه کردم و تأیید می‌کنم؛ با ذخیره امضا و سابقه تأیید موافقم.') then raise exception 'invalid signature or consent'; end if;
  update et_accept_private.documents set status=p->>'decision',verified_at=stamp,code_hash=null, signature=case when p->>'decision'='accepted' then p->>'signature' end,consent=case when p->>'decision'='accepted' then p->>'consent' end where id=d.id;
  return jsonb_build_object('status',p->>'decision','id',d.id,'verified_at',stamp);
 end if;
 if p_owner is null or not exists(select 1 from et_payment_private.operators where uid=p_owner) then raise exception 'unauthorized'; end if;
 if p_action='health' then return jsonb_build_object('ready',true); end if;
 if p_action='export' then
  select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into x from (select party,profile,updated_at from et_accept_private.profiles where owner=p_owner order by party limit 20 offset greatest(0,least(100000,coalesce((p->>'offset')::int,0)))) q;
  select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into r from (select id,party,snapshot,profile,phone,doc_hash,created_at,expires_at,status,delivery,provider_ref,verified_at,signature,consent from et_accept_private.documents where owner=p_owner order by created_at desc,id desc limit 20 offset greatest(0,least(100000,coalesce((p->>'offset')::int,0)))) q;
  return jsonb_build_object('profiles',x,'documents',r,'messages',(select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) from (select id,party,phone,stage,body,created_at,delivery,provider_ref from et_accept_private.messages where owner=p_owner order by created_at desc,id desc limit 20 offset greatest(0,least(100000,coalesce((p->>'offset')::int,0)))) q));
 end if;
 if p_action in ('issue','profile_save','profile_get','history','proof','reminder') and length(coalesce(kparty,'')) not between 1 and 300 then raise exception 'invalid party'; end if;
 if p_action='profile_get' then
  select profile into x from et_accept_private.profiles where owner=p_owner and profiles.party=kparty; return coalesce(x,'{}'::jsonb);
 elsif p_action='profile_save' then
  x:=p->'profile';
  if jsonb_typeof(x) is distinct from 'object' or octet_length(x::text)>3000 or coalesce(x->>'postal','') !~ '^([0-9]{10})?$' or coalesce(x->>'phone','') !~ '^(09[0-9]{9})?$' or coalesce(x->>'nationalId','') !~ '^([0-9]{10})?$' then raise exception 'invalid profile'; end if;
  insert into et_accept_private.profiles(owner,party,profile) values(p_owner,kparty,x) on conflict on constraint profiles_pkey do update set profile=excluded.profile,updated_at=stamp; return x;
 elsif p_action='issue' then
  x:=p->'snapshot'; ph:=p->>'phone';
  if jsonb_typeof(x) is distinct from 'object' or octet_length(x::text)>100000 or coalesce(x->>'kind','') not in ('invoice','service','statement') or coalesce(x->>'amount','') !~ '^[0-9]{1,14}$' or (x->>'amount')::numeric<=0 or coalesce(x->>'name','')='' or length(coalesce(x->>'id','')) not between 1 and 300 or ph !~ '^09[0-9]{9}$' or coalesce(p->>'token_hash','') !~ '^[a-f0-9]{64}$' or coalesce(p->>'code_hash','') !~ '^[a-f0-9]{64}$' or coalesce(p->>'doc_hash','') !~ '^[a-f0-9]{64}$' then raise exception 'invalid document'; end if;
  perform 1 from et_payment_private.operators where uid=p_owner for update;
  if (select count(*) from et_accept_private.documents where owner=p_owner and created_at>stamp-interval '1 day')>=100 or (select count(*) from et_accept_private.documents where owner=p_owner and phone=ph and created_at>stamp-interval '1 hour')>=5 or exists(select 1 from et_accept_private.documents where owner=p_owner and phone=ph and created_at>stamp-interval '60 seconds') then raise exception 'SMS rate limit'; end if;
  select profile into r from et_accept_private.profiles where owner=p_owner and profiles.party=kparty;
  -- Supersede only pending links for same document; accepted history never modified.
  update et_accept_private.documents set status='revoked',code_hash=null where owner=p_owner and documents.party=kparty and snapshot->>'kind'=x->>'kind' and snapshot->>'id'=x->>'id' and status='pending';
  insert into et_accept_private.documents(owner,party,snapshot,profile,phone,token_hash,code_hash,doc_hash) values(p_owner,kparty,x,coalesce(r,'{}'::jsonb),ph,p->>'token_hash',p->>'code_hash',p->>'doc_hash') returning id into ident;
  return jsonb_build_object('id',ident);
 elsif p_action='proof' then
  select to_jsonb(q) into x from (select id,snapshot,profile,phone,doc_hash,created_at,expires_at,status,delivery,provider_ref,verified_at,signature,consent from et_accept_private.documents where owner=p_owner and documents.party=kparty and status='accepted' and snapshot=p->'snapshot' order by verified_at desc limit 1) q;
  return coalesce(x,'null'::jsonb);
 elsif p_action='history' then
  select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc),'[]'::jsonb) into x from (select id,snapshot,profile,phone,doc_hash,created_at,expires_at,status,delivery,provider_ref,verified_at,signature,consent from et_accept_private.documents where owner=p_owner and documents.party=kparty order by created_at desc,id desc limit 50 offset greatest(0,least(100000,coalesce((p->>'offset')::int,0)))) q;
  select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc),'[]'::jsonb) into r from (select id,phone,stage,body,created_at,delivery,provider_ref from et_accept_private.messages where owner=p_owner and messages.party=kparty order by created_at desc,id desc limit 50 offset greatest(0,least(100000,coalesce((p->>'offset')::int,0)))) q;
  return jsonb_build_object('documents',x,'messages',r);
 elsif p_action='reminder' then
  ph:=p->>'phone';
  if coalesce(ph,'') !~ '^09[0-9]{9}$' or coalesce(p->>'stage','') not in ('before','due','late','final') or length(coalesce(p->>'body','')) not between 1 and 800 then raise exception 'invalid message'; end if;
  perform 1 from et_payment_private.operators where uid=p_owner for update;
  if (select count(*) from et_accept_private.messages where owner=p_owner and created_at>stamp-interval '1 day')>=100 or exists(select 1 from et_accept_private.messages where owner=p_owner and phone=ph and created_at>stamp-interval '12 hours') then raise exception 'duplicate or rate limit'; end if;
  insert into et_accept_private.messages(owner,party,phone,stage,body) values(p_owner,kparty,ph,p->>'stage',p->>'body') returning id into ident;
  return jsonb_build_object('id',ident);
 elsif p_action='delivery' then
  if p->>'delivery' not in ('submitted','uncertain') then raise exception 'invalid delivery'; end if;
  if p->>'type'='document' then update et_accept_private.documents set delivery=p->>'delivery',provider_ref=left(p->>'provider_ref',100) where owner=p_owner and id=(p->>'id')::uuid;
  else update et_accept_private.messages set delivery=p->>'delivery',provider_ref=left(p->>'provider_ref',100) where owner=p_owner and id=(p->>'id')::uuid; end if;
  return jsonb_build_object('delivery',p->>'delivery');
 elsif p_action='revoke' then
  update et_accept_private.documents set status='revoked',code_hash=null where owner=p_owner and id=(p->>'id')::uuid and status='pending'; return jsonb_build_object('revoked',found);
 end if;
 raise exception 'invalid action';
end;$$;
revoke all on function public.et_accept_v35(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.et_accept_v35(text,uuid,jsonb) to service_role;
commit;
