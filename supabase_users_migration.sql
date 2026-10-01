-- ============================================================
-- Gestor de Compras Kantine — migração para public.users
-- ============================================================
-- Execute uma vez no Supabase SQL Editor, depois de supabase_setup.sql.
--
-- auth.users continua sendo a fonte técnica de autenticação e senhas.
-- public.users é a tabela dedicada da aplicação para gestão de pessoas,
-- perfis, status e auditoria. Os dois registros usam o mesmo UUID.
-- ============================================================

create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null default '',
  email text not null default '',
  role text not null default 'manager'
    check (role in ('admin', 'manager', 'coordinator')),
  is_active boolean not null default true,
  must_change_password boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_login_at timestamptz
);

create unique index if not exists users_email_lower_unique
  on public.users (lower(email));

-- Compatibilidade para a tabela já criada com apenas admin/manager.
alter table public.users drop constraint if exists users_role_check;
alter table public.users add constraint users_role_check
  check (role in ('admin', 'manager', 'coordinator'));
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('admin', 'manager', 'coordinator'));

-- Migra perfis já existentes sem apagar nada.
insert into public.users (id, name, email, role, is_active, must_change_password, created_at, updated_at, last_login_at)
select
  p.id,
  p.name,
  p.email,
  p.role,
  p.is_active,
  p.must_change_password,
  p.created_at,
  p.updated_at,
  p.last_login_at
from public.profiles p
on conflict (id) do update set
  name = excluded.name,
  email = excluded.email,
  -- public.users é a fonte oficial após a migração; não reverta sua role.
  is_active = excluded.is_active,
  must_change_password = excluded.must_change_password,
  updated_at = excluded.updated_at,
  last_login_at = excluded.last_login_at;

-- Garante que todo Auth User existente tenha um usuário de aplicação.
insert into public.users (id, name, email, role, is_active, must_change_password)
select
  u.id,
  coalesce(u.raw_user_meta_data ->> 'name', u.raw_user_meta_data ->> 'full_name', ''),
  coalesce(u.email, ''),
  case when lower(coalesce(u.email, '')) = 'contato@mogsis.com.br' then 'admin' else 'manager' end,
  true,
  true
from auth.users u
where not exists (select 1 from public.users x where x.id = u.id);

update public.users
set role = 'admin',
    is_active = true,
    must_change_password = true,
    updated_at = now()
where lower(email) = 'contato@mogsis.com.br';

-- Mantém profiles legado preenchido para compatibilidade com consultas antigas.
insert into public.profiles (id, name, email, role, is_active, must_change_password, created_at, updated_at, last_login_at)
select id, name, email, role, is_active, must_change_password, created_at, updated_at, last_login_at
from public.users
on conflict (id) do update set
  name = excluded.name,
  email = excluded.email,
  role = excluded.role,
  is_active = excluded.is_active,
  must_change_password = excluded.must_change_password,
  updated_at = excluded.updated_at,
  last_login_at = excluded.last_login_at;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists users_set_updated_at on public.users;
create trigger users_set_updated_at
  before update on public.users
  for each row execute procedure public.set_updated_at();

create or replace function public.current_profile_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select u.role
  from public.users u
  where u.id = (select auth.uid())
    and u.is_active = true
  limit 1;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  requested_role text;
  requested_name text;
begin
  requested_role := case
    when lower(coalesce(new.email, '')) = 'contato@mogsis.com.br' then 'admin'
    when new.raw_app_meta_data ->> 'role' in ('admin', 'manager', 'coordinator') then new.raw_app_meta_data ->> 'role'
    else 'manager'
  end;
  requested_name := coalesce(new.raw_user_meta_data ->> 'name', new.raw_user_meta_data ->> 'full_name', '');

  insert into public.users (id, name, email, role, is_active, must_change_password)
  values (new.id, requested_name, coalesce(new.email, ''), requested_role, true, true)
  on conflict (id) do update set
    name = case when public.users.name = '' then excluded.name else public.users.name end,
    email = excluded.email,
    role = case when lower(excluded.email) = 'contato@mogsis.com.br' then 'admin' else public.users.role end,
    updated_at = now();

  insert into public.profiles (id, name, email, role, is_active, must_change_password)
  values (new.id, requested_name, coalesce(new.email, ''), requested_role, true, true)
  on conflict (id) do update set
    name = case when public.profiles.name = '' then excluded.name else public.profiles.name end,
    email = excluded.email,
    role = case when lower(excluded.email) = 'contato@mogsis.com.br' then 'admin' else public.profiles.role end,
    updated_at = now();

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute procedure public.handle_new_user();

create or replace function public.complete_password_change()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.users
  set must_change_password = false, updated_at = now()
  where id = (select auth.uid());

  update public.profiles
  set must_change_password = false, updated_at = now()
  where id = (select auth.uid());
end;
$$;

create or replace function public.admin_mark_password_reset(target_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Apenas administradores podem resetar senhas';
  end if;

  update public.users
  set must_change_password = true, updated_at = now()
  where id = target_user_id;

  update public.profiles
  set must_change_password = true, updated_at = now()
  where id = target_user_id;
end;
$$;

revoke all on table public.users from anon;
grant select, insert, update, delete on table public.users to authenticated;
grant all on table public.users to service_role;
alter table public.users enable row level security;

drop policy if exists users_select_own_or_admin on public.users;
create policy users_select_own_or_admin
  on public.users for select to authenticated
  using ((select auth.uid()) = id or (select public.is_admin()));

drop policy if exists users_update_admin on public.users;
create policy users_update_admin
  on public.users for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists users_insert_admin on public.users;
create policy users_insert_admin
  on public.users for insert to authenticated
  with check ((select public.is_admin()));

drop policy if exists users_delete_admin on public.users;
create policy users_delete_admin
  on public.users for delete to authenticated
  using ((select public.is_admin()));

-- Conferência final:
select id, email, role, is_active, must_change_password
from public.users
order by created_at;
