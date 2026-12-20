-- ابتدا کاربر خود را از Authentication > Users بسازید.
-- ALL four occurrences of OWNER-UUID... must be replaced with that user's actual UUID.
-- Run on a NEW dedicated Supabase project. Do not run with the placeholder.
begin;
create table if not exists public.easytechno_state (
  id integer primary key check(id=1),
  revision bigint not null check(revision>0),
  payload jsonb not null check(payload->>'format'='easytechno-cloud-v1'),
  updated_at timestamptz not null default now()
);
create table if not exists public.easytechno_checkpoints (
  checkpoint_id bigint generated always as identity primary key,
  revision bigint not null,
  payload jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.easytechno_state enable row level security;
alter table public.easytechno_checkpoints enable row level security;
revoke all on table public.easytechno_state, public.easytechno_checkpoints from anon, authenticated;
grant select,insert,update on public.easytechno_state to authenticated;
grant select,insert,delete on public.easytechno_checkpoints to authenticated;
grant usage,select on sequence public.easytechno_checkpoints_checkpoint_id_seq to authenticated;
drop policy if exists owner_state on public.easytechno_state;
create policy owner_state on public.easytechno_state for all to authenticated
  using ((select auth.uid()) = 'OWNER-UUID-REPLACE-HERE'::uuid)
  with check ((select auth.uid()) = 'OWNER-UUID-REPLACE-HERE'::uuid);
drop policy if exists owner_checkpoints on public.easytechno_checkpoints;
create policy owner_checkpoints on public.easytechno_checkpoints for all to authenticated
  using ((select auth.uid()) = 'OWNER-UUID-REPLACE-HERE'::uuid)
  with check ((select auth.uid()) = 'OWNER-UUID-REPLACE-HERE'::uuid);
create or replace function public.easytechno_save(p_expected bigint,p_payload jsonb,p_checkpoint boolean default false)
returns table(new_revision bigint, saved_at timestamptz)
language plpgsql security invoker set search_path = ''
as $$
declare oldrow public.easytechno_state%rowtype;
begin
  if p_payload is null or p_payload->>'format' is distinct from 'easytechno-cloud-v1'
    or jsonb_typeof(p_payload->'storage') is distinct from 'object'
    or jsonb_typeof(p_payload->'documents') is distinct from 'array'
    or octet_length(p_payload::text)>26000000 then
    raise exception 'invalid payload or size limit';
  end if;
  select * into oldrow from public.easytechno_state where id=1 for update;
  if not found then
    if p_expected<>0 then raise exception 'revision conflict' using errcode='40001'; end if;
    insert into public.easytechno_state(id,revision,payload) values(1,1,p_payload)
    returning revision,updated_at into new_revision,saved_at;
  else
    if oldrow.revision<>p_expected then raise exception 'revision conflict' using errcode='40001'; end if;
    if p_checkpoint then
      insert into public.easytechno_checkpoints(revision,payload) values(oldrow.revision,oldrow.payload);
      delete from public.easytechno_checkpoints where checkpoint_id not in
         (select checkpoint_id from public.easytechno_checkpoints order by checkpoint_id desc limit 5);
    end if;
    update public.easytechno_state set revision=oldrow.revision+1,payload=p_payload,updated_at=now() where id=1
      returning revision,updated_at into new_revision,saved_at;
  end if;
  return next;
end;
$$;
revoke all on function public.easytechno_save(bigint,jsonb,boolean) from public,anon;
grant execute on function public.easytechno_save(bigint,jsonb,boolean) to authenticated;
commit;
