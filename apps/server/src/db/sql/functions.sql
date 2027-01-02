-- Functions for RLS context, system-task leases, audit probes and event partitions
-- (docs/06 §2.3, §2.8, §2.12). Re-applied after every migration run, so everything is
-- CREATE OR REPLACE. Owned by cc_migrator; the runtime account cc_app only gets EXECUTE on the
-- app_* / sys_* entry points listed at the end.

-- ---------- triggers ----------

create or replace function cc_reject_change() returns trigger
language plpgsql as $$
begin
  raise exception 'table % is append-only', tg_table_name using errcode = '42501';
end $$;

-- tg_argv[0]: column holding the workspace id; the rest: columns the system keeps for itself, an
-- update of nothing else is not a change people made (06 §2.1)
create or replace function cc_audit_probe() returns trigger
language plpgsql as $$
declare
  r jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  own text[] := tg_argv[1:] || '{rev,updated_at}';
begin
  if tg_op = 'UPDATE' and tg_nargs > 1 and to_jsonb(old) - own = r - own then
    return null;
  end if;
  insert into audit_probe (workspace_id, table_name, row_id, actor_user_id)
  values ((r ->> tg_argv[0])::uuid, tg_table_name, (r ->> 'id')::uuid,
          nullif(current_setting('app.current_user_id', true), '')::uuid);
  return null;
end $$;

-- A project is read only while it is in app.visible_project_ids (06 §2.3, security.sql), which is
-- resolved when a transaction starts: whoever creates one sees it for the rest of the transaction
-- (reading it back, adding its repos and settings). tg_argv[0]: column holding the project id.
create or replace function cc_project_visible_to_creator() returns trigger
language plpgsql as $$
declare
  id uuid := (to_jsonb(new) ->> tg_argv[0])::uuid;
  cur uuid[] := coalesce(nullif(current_setting('app.visible_project_ids', true), '')::uuid[], '{}');
begin
  if not id = any(cur) then
    perform set_config('app.visible_project_ids', (cur || id)::text, true);
  end if;
  return new;
end $$;

-- ---------- entering a workspace ----------

-- Projects the user may see in the workspace (06 §2.3): every live project when a workspace-wide
-- allow binding grants core:* or core:projects:view_all, otherwise the projects bound to the user or
-- granted (read / write) by a department they are in. Deny-Overrides: a deny on the project that takes
-- away seeing its tickets (core:*, core:tickets:view, or a whole role that has them) hides it either
-- way; a deny of another single key (say core:releases:run) leaves it visible. A workspace-wide deny
-- of core:* or core:projects:view_all cancels seeing every project. Role permissions go through
-- app_role_permissions (generated builtin-roles.sql), so built-in roles follow the code.
create or replace function app_resolve_visibility(p_user uuid, p_workspace uuid) returns uuid[]
language sql stable security definer set search_path = public, pg_temp as $$
  with b as (
    select b.scope_type, b.scope_id, b.effect,
           coalesce(app_role_permissions(r.is_builtin, r.key, r.permissions),
                    array[b.permission_key]) as perms
    from role_bindings b
    left join roles r on r.id = b.role_id and r.workspace_id = b.workspace_id and r.deleted_at is null
    where b.workspace_id = p_workspace and b.user_id = p_user and b.deleted_at is null
      and (b.expires_at is null or b.expires_at > now())
  )
  -- Soft-deleted projects remain in visible_project_ids for authorized members so closed tickets,
  -- operation logs and 操作记录 recycle-bin restores stay reachable under RLS; active queries filter
  -- `deleted_at is null`.
  select coalesce(array_agg(p.id order by p.id), '{}')
  from projects p
  where p.workspace_id = p_workspace
    and not exists (select 1 from b where b.effect = 'deny' and b.scope_type = 'project'
                    and b.scope_id = p.id
                    and b.perms && array['core:*', 'core:tickets:view'])
    and (
      (exists (select 1 from b where b.effect = 'allow' and b.scope_type = 'workspace'
               and (b.perms && array['core:*', 'core:projects:view_all']))
       and not exists (select 1 from b where b.effect = 'deny' and b.scope_type = 'workspace'
                       and (b.perms && array['core:*', 'core:projects:view_all'])))
      or exists (select 1 from b where b.effect = 'allow' and b.scope_type = 'project'
                 and b.scope_id = p.id)
      -- a department the user is in grants the project read or write (default_package, P10)
      or exists (
        select 1 from org_unit_members m
        join org_units u on u.workspace_id = m.workspace_id and u.id = m.org_unit_id
                        and u.deleted_at is null
        cross join lateral jsonb_array_elements(
          case when jsonb_typeof(u.default_package->'projects') = 'array'
               then u.default_package->'projects' else '[]'::jsonb end) e
        where m.workspace_id = p_workspace and m.user_id = p_user and m.deleted_at is null
          and (m.expires_at is null or m.expires_at > now())
          and e->>'project_id' = p.id::text and e->>'access' in ('read', 'write')
      )
    )
$$;

-- What another member of the current workspace sees (the successor of a deactivation must see the
-- projects handed over, 06 §2.3). Only within the workspace the transaction entered.
create or replace function app_visible_to(p_user uuid) returns uuid[]
language sql stable security definer set search_path = public, pg_temp as $$
  select app_resolve_visibility(p_user, ws)
  from (select nullif(current_setting('app.current_workspace_id', true), '')::uuid as ws) w
  where ws is not null
$$;

-- Start of every user transaction: check membership, then pin workspace, user and visible projects
-- for this transaction only (set_config(..., true)).
create or replace function app_enter(p_user uuid, p_workspace uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (
    select 1 from workspace_members m
    where m.workspace_id = p_workspace and m.user_id = p_user and m.status = 'active'
      and m.deleted_at is null and (m.expires_at is null or m.expires_at > now())
  ) then
    raise exception 'not an active member of this workspace' using errcode = '42501';
  end if;
  perform set_config('app.current_workspace_id', p_workspace::text, true);
  perform set_config('app.current_user_id', p_user::text, true);
  perform set_config('app.visible_project_ids', app_resolve_visibility(p_user, p_workspace)::text, true);
end $$;

-- 登录钥匙（docs/10 §9.3）：按摘要找是哪把，顺手记下用过了。作废的、过期的、太久没用的、主人停用了的都当不认识；
-- 主人还在不在这个空间由 app_enter 查。一分钟内只记一次，免得每个请求都写这一行。
create or replace function app_use_access_key(p_hash text, p_idle_days int)
returns table (id uuid, user_id uuid, workspace_id uuid)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  k access_keys;
begin
  select a.* into k from access_keys a join users u on u.id = a.user_id
  where a.token_hash = p_hash and a.deleted_at is null and a.expires_at > now()
    and coalesce(a.last_used_at, a.created_at) > now() - make_interval(days => p_idle_days)
    and u.status = 'active';
  if k.id is null then
    return;
  end if;
  update access_keys a set last_used_at = now()
  where a.id = k.id and (a.last_used_at is null or a.last_used_at < now() - interval '1 minute');
  return query select k.id, k.user_id, k.workspace_id;
end $$;

-- Creates a workspace with its creator as the first member and enters it.
create or replace function app_create_workspace(p_user uuid, p_kind text, p_slug text, p_name text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ws uuid;
begin
  insert into workspaces (kind, slug, name) values (p_kind, p_slug, p_name) returning id into ws;
  perform set_config('app.current_workspace_id', ws::text, true);
  perform set_config('app.current_user_id', p_user::text, true);
  perform set_config('app.visible_project_ids', '{}', true);
  insert into workspace_members (workspace_id, user_id) values (ws, p_user);
  return ws;
end $$;

-- ---------- executors (06 §2.3 B-class handshake, §5.3a) ----------

create or replace function cc_sha256_hex(p text) returns text
language sql immutable as $$ select encode(sha256(convert_to(p, 'UTF8')), 'hex') $$;

-- Enrollment: a valid one-time token (cc_run_live_*, 15 minutes) enters the runner's workspace and
-- locks its row; the caller then records the long-term secret and the public key in the same
-- transaction (with events) and clears the token, so a token works once.
create or replace function app_enroll_runner(p_token text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
begin
  select id, workspace_id into r from runners
  where enroll_token_hash = cc_sha256_hex(p_token) and status = 'pending'
    and enroll_expires_at > now() and deleted_at is null
  for update;
  if r.id is null then
    raise exception 'invalid or expired enrollment token' using errcode = '28000';
  end if;
  perform set_config('app.current_workspace_id', r.workspace_id::text, true);
  perform set_config('app.current_user_id', '', true);
  perform set_config('app.visible_project_ids', '{}', true);
  return r.id;
end $$;

-- Start of every runner request: the long-term secret decides the workspace. Runner writes go to
-- the project of the node run they hold, so every project of the workspace is visible here.
create or replace function app_enter_runner(p_runner uuid, p_secret text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ws uuid;
begin
  select workspace_id into ws from runners
  where id = p_runner and auth_token_hash = cc_sha256_hex(p_secret) and status = 'online'
    and deleted_at is null;
  if ws is null then
    raise exception 'runner not recognised' using errcode = '28000';
  end if;
  perform set_config('app.current_workspace_id', ws::text, true);
  perform set_config('app.current_user_id', '', true);
  perform set_config('app.visible_project_ids',
    (select coalesce(array_agg(p.id), '{}') from projects p where p.workspace_id = ws)::text, true);
  return ws;
end $$;

-- ---------- invitations (06 §2.3 B-class handshake, §10.1) ----------

-- What an invitation shows before it is accepted; null when it is unknown, used up or expired.
-- p_hash is the sha256 of the link token or of the normalised short code. The holder of a live
-- invitation sees the workspace, the preset role / department / projects and the bound address,
-- nothing about its members; an unknown, used or expired one shows nothing at all.
drop function if exists app_preview_invitation(text);
create function app_preview_invitation(p_hash text)
returns table (workspace_id uuid, workspace_name text, workspace_kind text, owner_name text,
               inviter_name text, role_key text, role_name text, org_unit_name text,
               project_names text[], invited_email text, expires_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select w.id, w.name, w.kind,
         (select u.display_name from role_bindings b join roles r on r.id = b.role_id
            join users u on u.id = b.user_id
          where b.workspace_id = w.id and r.is_owner and b.deleted_at is null
          order by b.created_at limit 1),
         inv.display_name, r.key, case when r.is_builtin then null else r.name end,
         (select o.name from org_units o
          where o.workspace_id = w.id and o.id = i.preset_org_unit_id and o.deleted_at is null),
         coalesce((select array_agg(p.name order by p.name) from projects p
                   where p.workspace_id = w.id and p.id = any(i.preset_project_ids)
                     and p.deleted_at is null), '{}'),
         i.invited_email, i.expires_at
  from workspace_invitations i
  join workspaces w on w.id = i.workspace_id
  join users inv on inv.id = i.created_by
  join roles r on r.id = i.preset_role_id
  where (i.token_hash = p_hash or i.short_code_hash = p_hash)
    and i.accepted_at is null and i.revoked_at is null and i.deleted_at is null
    and i.expires_at > now()
$$;

-- Accepting: the user is not a member yet, so this definer function checks the invitation (and its
-- e-mail when bound), adds the membership and the preset role / project bindings, marks it used and
-- enters the workspace. The caller records the events in the same transaction.
-- Puts a person into a workspace (an accepted invitation, a same-domain join): active membership,
-- the role at workspace level (null: the built-in member role) and, when given and still there, the
-- department, as primary unless they have one. Called only from the definer functions below.
create or replace function app_admit_member(p_ws uuid, p_user uuid, p_role uuid, p_org_unit uuid)
returns void language plpgsql set search_path = public, pg_temp as $$
declare
  r uuid := p_role;
begin
  if r is null or not exists (
    select 1 from roles x where x.workspace_id = p_ws and x.id = r and x.deleted_at is null
  ) then
    select x.id into r from roles x
    where x.workspace_id = p_ws and x.is_builtin and x.key = 'member' and x.deleted_at is null;
  end if;
  insert into workspace_members (workspace_id, user_id) values (p_ws, p_user)
  on conflict (workspace_id, user_id) do update
    set status = 'active', deleted_at = null, rev = workspace_members.rev + 1, updated_at = now();
  insert into role_bindings (workspace_id, user_id, role_id, scope_type)
  values (p_ws, p_user, r, 'workspace');
  if p_org_unit is not null and exists (
    select 1 from org_units u where u.workspace_id = p_ws and u.id = p_org_unit and u.deleted_at is null
  ) then
    insert into org_unit_members (workspace_id, org_unit_id, user_id, is_primary)
    values (p_ws, p_org_unit, p_user, not exists (
      select 1 from org_unit_members m where m.workspace_id = p_ws and m.user_id = p_user
        and m.is_primary and m.deleted_at is null))
    on conflict do nothing;
  end if;
end $$;

create or replace function app_accept_invitation(p_user uuid, p_hash text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  i record;
  email text;
  p uuid;
begin
  select * into i from workspace_invitations
  where (token_hash = p_hash or short_code_hash = p_hash)
    and accepted_at is null and revoked_at is null and deleted_at is null and expires_at > now()
  for update;
  if i.id is null then
    raise exception 'invitation unknown, used or expired' using errcode = 'P0002';
  end if;
  select u.email into email from users u where u.id = p_user;
  if i.invited_email is not null and lower(i.invited_email) <> lower(email) then
    raise exception 'invitation is for another address' using errcode = '42501';
  end if;
  -- already in: the invitation stays unused for whoever it was meant for
  if exists (
    select 1 from workspace_members m where m.workspace_id = i.workspace_id and m.user_id = p_user
      and m.status = 'active' and m.deleted_at is null
      and (m.expires_at is null or m.expires_at > now())
  ) then
    raise exception 'already a member' using errcode = 'CC409';
  end if;
  perform set_config('app.current_workspace_id', i.workspace_id::text, true);
  perform set_config('app.current_user_id', p_user::text, true);
  -- a department invitation link: joins that department
  perform app_admit_member(i.workspace_id, p_user, i.preset_role_id, i.preset_org_unit_id);
  foreach p in array i.preset_project_ids loop
    insert into role_bindings (workspace_id, user_id, role_id, scope_type, scope_id)
    values (i.workspace_id, p_user, i.preset_role_id, 'project', p);
  end loop;
  update workspace_invitations
    set accepted_at = now(), accepted_by = p_user, rev = rev + 1, updated_at = now()
  where id = i.id;
  perform set_config('app.visible_project_ids', app_resolve_visibility(p_user, i.workspace_id)::text, true);
  return i.workspace_id;
end $$;

-- The workspaces a user belongs to, with their unread notifications (the account menu, 06 §10.1).
create or replace function app_my_workspaces(p_user uuid)
returns table (id uuid, kind text, name text, slug text, unread int)
language sql stable security definer set search_path = public, pg_temp as $$
  select w.id, w.kind, w.name, w.slug,
         (select count(*)::int from notifications n
          where n.workspace_id = w.id and n.user_id = p_user and n.read_at is null
            and n.deleted_at is null)
  from workspace_members m join workspaces w on w.id = m.workspace_id
  where m.user_id = p_user and m.status = 'active' and m.deleted_at is null
    and (m.expires_at is null or m.expires_at > now())
  order by w.kind desc, w.created_at
$$;

-- What a ticket asked people for is done: those notices are read for everyone who was asked. People
-- read only their own notices (RLS), and who did it is often someone else, so the crossing is here,
-- within the caller's workspace. p_about: the part of the dedupe key after the event.
drop function if exists app_settle_ticket_notices(uuid, text[], text);
create or replace function app_settle_notices(p_ref_type text, p_ref uuid, p_events text[], p_about text)
returns setof notifications
language sql volatile security definer set search_path = public, pg_temp as $$
  update notifications
     set read_at = now(), rev = rev + 1, updated_at = now()
   where workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
     and ref_type = p_ref_type and ref_id = p_ref and event_type = any(p_events)
     and (p_about is null or starts_with(dedupe_key, event_type || ':' || p_about))
     and read_at is null and deleted_at is null
  returning *
$$;
revoke all on function app_settle_notices(text, uuid, text[], text) from public;
grant execute on function app_settle_notices(text, uuid, text[], text) to cc_app;

-- 本人记下的一条已经是全队的了：同意的常常是别人，而个人的记忆只有本人读得到，所以在这里跨过去删掉（06 §16.20.1 第 20 条）
create or replace function app_memory_shared(p_lesson uuid) returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  update memory_items
     set status = 'deleted', deleted_at = now(), rev = rev + 1, updated_at = now()
   where workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
     and lesson_id = p_lesson and deleted_at is null
$$;
revoke all on function app_memory_shared(uuid) from public;
grant execute on function app_memory_shared(uuid) to cc_app;

-- ---------- 同域同事自动加入 (M3o, 06 §10.1) ----------

-- At sign-up (or asking again): a person whose address is proven joins the workspace that verified
-- the domain of the address and switched auto-join on — at once, or as a request an admin agrees to.
-- Nothing when no such workspace, already a member; a request still waiting is answered as it is, a
-- refusal within p_retry_days likewise (the caller says so). Sets the workspace context for the
-- caller's bookkeeping.
create or replace function app_domain_join(p_user uuid, p_request_days int, p_retry_days int)
returns table (r_join uuid, r_workspace uuid, r_status text)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u record;
  d record;
  j record;
  st text;
  jid uuid;
begin
  select * into u from users x where x.id = p_user and x.status = 'active';
  if u.id is null or u.email_verified_at is null then return; end if;
  select * into d from workspace_domains w
  where w.domain = lower(split_part(u.email, '@', 2)) and w.status = 'verified' and w.auto_join
    and w.deleted_at is null;
  if d.id is null then return; end if;
  if exists (
    select 1 from workspace_members m where m.workspace_id = d.workspace_id and m.user_id = p_user
      and m.status = 'active' and m.deleted_at is null
      and (m.expires_at is null or m.expires_at > now())
  ) then return; end if;
  perform pg_advisory_xact_lock(hashtext('cc:domain_join'), hashtext(d.workspace_id::text || p_user::text));
  select * into j from workspace_domain_joins x
  where x.workspace_id = d.workspace_id and x.user_id = p_user and x.deleted_at is null
    and (x.status = 'pending'
      or (x.status = 'rejected' and x.decided_at > now() - make_interval(days => p_retry_days)))
  order by x.created_at desc limit 1;
  perform set_config('app.current_workspace_id', d.workspace_id::text, true);
  perform set_config('app.current_user_id', p_user::text, true);
  if j.id is not null then
    if j.status = 'rejected' or j.created_at > now() - make_interval(days => p_request_days) then
      return query select j.id, d.workspace_id, j.status;
      return;
    end if;
    update workspace_domain_joins set status = 'expired', rev = rev + 1, updated_at = now()
    where id = j.id;
  end if;
  if d.join_mode = 'direct' then
    perform app_admit_member(d.workspace_id, p_user, d.join_role_id, d.join_org_unit_id);
    perform set_config('app.visible_project_ids', app_resolve_visibility(p_user, d.workspace_id)::text, true);
    st := 'joined';
  else
    st := 'pending';
  end if;
  insert into workspace_domain_joins (workspace_id, user_id, domain_id, status)
  values (d.workspace_id, p_user, d.id, st) returning id into jid;
  return query select jid, d.workspace_id, st;
end $$;

-- An admin agrees to or refuses a request still waiting, in the workspace of the caller's context
-- (the caller checked the admin). Agreeing admits with the domain's role and department as they are
-- now. Returns the person.
create or replace function app_decide_domain_join(p_join uuid, p_actor uuid, p_approve boolean, p_request_days int)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ws uuid := nullif(current_setting('app.current_workspace_id', true), '')::uuid;
  j record;
  d record;
begin
  select * into j from workspace_domain_joins x
  where x.id = p_join and x.workspace_id = ws and x.status = 'pending' and x.deleted_at is null
    and x.created_at > now() - make_interval(days => p_request_days)
  for update;
  if j.id is null then
    raise exception 'no such request waiting' using errcode = 'P0002';
  end if;
  if p_approve then
    select * into d from workspace_domains w where w.workspace_id = ws and w.id = j.domain_id;
    perform app_admit_member(ws, j.user_id, d.join_role_id, d.join_org_unit_id);
  end if;
  update workspace_domain_joins
    set status = case when p_approve then 'joined' else 'rejected' end,
        decided_by = p_actor, decided_at = now(), rev = rev + 1, updated_at = now()
  where id = j.id;
  return j.user_id;
end $$;

-- The person takes back the request still waiting; sets that workspace as the context.
create or replace function app_withdraw_domain_join(p_user uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  j record;
begin
  select * into j from workspace_domain_joins x
  where x.user_id = p_user and x.status = 'pending' and x.deleted_at is null
  order by x.created_at desc limit 1 for update;
  if j.id is null then
    raise exception 'no request waiting' using errcode = 'P0002';
  end if;
  perform set_config('app.current_workspace_id', j.workspace_id::text, true);
  perform set_config('app.current_user_id', p_user::text, true);
  update workspace_domain_joins set status = 'withdrawn', rev = rev + 1, updated_at = now()
  where id = j.id;
  return j.id;
end $$;

-- The person's latest same-domain join, for the pages after sign-up: the workspace as the person may
-- see it before being in it (name, size), the role and department it gives. The admin's name only
-- once joined. A request past p_request_days reads as expired.
create or replace function app_my_domain_join(p_user uuid, p_request_days int, p_join uuid)
returns table (
  id uuid, workspace_id uuid, workspace_name text, domain text, status text, member_count int,
  admin_name text, admin_count int, role_key text, role_name text, org_unit_name text,
  created_at timestamptz, decided_at timestamptz
)
language sql stable security definer set search_path = public, pg_temp as $$
  with j as (
    select x.* from workspace_domain_joins x
    where x.user_id = p_user and x.deleted_at is null and (p_join is null or x.id = p_join)
    order by x.created_at desc limit 1
  ), admins as (
    select distinct b.user_id from j
    join role_bindings b on b.workspace_id = j.workspace_id and b.scope_type = 'workspace'
      and b.effect = 'allow' and b.deleted_at is null
    join roles r on r.workspace_id = b.workspace_id and r.id = b.role_id and r.deleted_at is null
    join workspace_members m on m.workspace_id = b.workspace_id and m.user_id = b.user_id
      and m.status = 'active' and m.deleted_at is null
    where app_role_permissions(r.is_builtin, r.key, r.permissions)
      && array['core:*', 'core:workspace:manage']::text[]
  )
  select j.id, j.workspace_id, w.name, d.domain,
    case when j.status = 'pending' and j.created_at <= now() - make_interval(days => p_request_days)
      then 'expired' else j.status end,
    (select count(*)::int from workspace_members m where m.workspace_id = j.workspace_id
       and m.status = 'active' and m.deleted_at is null and m.account_type = 'human'),
    case when j.status = 'joined' then
      (select u.display_name from admins a join users u on u.id = a.user_id order by u.display_name limit 1)
    end,
    case when j.status = 'joined' then (select count(*)::int from admins) else 0 end,
    coalesce(jr.key, 'member'), jr.name, ou.name, j.created_at, j.decided_at
  from j
  join workspaces w on w.id = j.workspace_id
  join workspace_domains d on d.workspace_id = j.workspace_id and d.id = j.domain_id
  left join roles jr on jr.workspace_id = d.workspace_id and jr.id = d.join_role_id and jr.deleted_at is null
  left join org_units ou on ou.workspace_id = d.workspace_id and ou.id = d.join_org_unit_id
    and ou.deleted_at is null
$$;

-- ---------- change stream relay (06 §3.7, §2.13) ----------

-- After commit, gives pending changes their per-workspace sequence numbers in commit order of
-- discovery and returns the workspaces that got new ones (the caller NOTIFYs listeners). One
-- workspace at a time under its advisory lock, so two relays never hand out the same number.
create or replace function sys_assign_stream_seq(p_limit int) returns setof uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ws uuid;
  base bigint;
begin
  for ws in select distinct c.workspace_id from change_stream c where c.stream_seq is null limit p_limit loop
    perform pg_advisory_xact_lock(hashtext('cc:stream'), hashtext(ws::text));
    select coalesce(max(stream_seq), 0) into base from change_stream where workspace_id = ws;
    with pending as (
      select id, row_number() over (order by created_at, id) as n
      from change_stream where workspace_id = ws and stream_seq is null
    )
    update change_stream c set stream_seq = base + pending.n
    from pending where c.id = pending.id;
    return next ws;
  end loop;
end $$;

-- 用户级事件流（06 §16.3 user_changes）：和上面一样提交后再编号，按人编；返回拿到新号的人，调用方逐个 NOTIFY。
create or replace function sys_assign_user_seq(p_limit int) returns table (workspace_id uuid, user_id uuid)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  r record;
  base bigint;
begin
  for r in select distinct c.workspace_id, c.user_id from user_changes c where c.user_seq is null limit p_limit loop
    perform pg_advisory_xact_lock(hashtext('cc:user_stream'), hashtext(r.workspace_id::text || r.user_id::text));
    select coalesce(max(user_seq), 0) into base from user_changes c
      where c.workspace_id = r.workspace_id and c.user_id = r.user_id;
    with pending as (
      select id, row_number() over (order by created_at, id) as n
      from user_changes c where c.workspace_id = r.workspace_id and c.user_id = r.user_id and c.user_seq is null
    )
    update user_changes c set user_seq = base + pending.n
    from pending where c.id = pending.id;
    workspace_id := r.workspace_id;
    user_id := r.user_id;
    return next;
  end loop;
end $$;

-- ---------- system tasks: claim with a committed lease, then work inside one workspace ----------

-- Called as a single statement (autocommit), so the lease is committed before any work starts.
-- Returns ids and tokens only, never business content.
create or replace function sys_claim_work(p_kinds text[], p_limit int, p_owner text, p_lease_seconds int)
returns table (workspace_id uuid, work_item_id uuid, lease_token uuid, fence int)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
  with due as (
    select w.id from work_items w
    where w.status = 'queued' and w.run_after <= now() and w.kind = any(p_kinds)
    order by w.run_after
    limit p_limit
    for update skip locked
  )
  update work_items w
  set status = 'leased', lease_token = gen_random_uuid(), lease_owner = p_owner,
      lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      fence = w.fence + 1, attempts = w.attempts + 1, updated_at = now()
  from due
  where w.id = due.id
  returning w.workspace_id, w.id, w.lease_token, w.fence;
end $$;

-- false means the lease is gone: the worker must stop.
create or replace function sys_renew_lease(p_item uuid, p_token uuid, p_seconds int) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update work_items
  set lease_expires_at = now() + make_interval(secs => p_seconds), updated_at = now()
  where id = p_item and lease_token = p_token and status = 'leased' and lease_expires_at > now();
  return found;
end $$;

-- lease_reaper (06 §2.12): takes over items whose lease expired, with a fresh committed lease, so the
-- reaper can decide inside the item's workspace whether to resume from a checkpoint or mark it
-- interrupted (06 §5.8). Same shape and rules as sys_claim_work.
create or replace function sys_claim_expired(p_limit int, p_owner text, p_lease_seconds int)
returns table (workspace_id uuid, work_item_id uuid, lease_token uuid, fence int)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
  with expired as (
    select w.id from work_items w
    where w.status = 'leased' and w.lease_expires_at <= now()
    order by w.lease_expires_at
    limit p_limit
    for update skip locked
  )
  update work_items w
  set lease_token = gen_random_uuid(), lease_owner = p_owner,
      lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      fence = w.fence + 1, updated_at = now()
  from expired
  where w.id = expired.id
  returning w.workspace_id, w.id, w.lease_token, w.fence;
end $$;

-- Evidence past its keeping time (06 §2.10): marks the rows purged_by_ttl in every workspace and
-- returns the files no active row still points at, for the caller to delete from disk.
create or replace function sys_purge_evidence(p_kind text, p_days int, p_limit int)
returns table (workspace_id uuid, sha256 text, content_type text)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
  with due as (
    select e.id from evidences e
    where e.kind = p_kind and e.storage_state = 'active'
      and e.created_at < now() - make_interval(days => p_days)
    order by e.created_at
    limit p_limit
    for update skip locked
  ), gone as (
    update evidences e set storage_state = 'purged_by_ttl', updated_at = now()
    from due where e.id = due.id
    returning e.workspace_id, e.sha256, e.content_type
  )
  select distinct g.workspace_id, g.sha256, g.content_type from gone g
  where not exists (
    select 1 from evidences x
    where x.workspace_id = g.workspace_id and x.sha256 = g.sha256 and x.storage_state = 'active'
      -- the statement sees the rows as they were before the update above
      and x.id not in (select d.id from due d)
  ) and not exists (
    select 1 from request_files f
    where f.workspace_id = g.workspace_id and f.sha256 = g.sha256 and f.deleted_at is null
  );
end $$;

-- Files uploaded for a request nobody made (06 §16.20.1 第 31 条): request_files still without a request
-- after p_hours. Marks them deleted and returns the files nothing else points at.
create or replace function sys_purge_unused_request_files(p_hours int, p_limit int)
returns table (workspace_id uuid, sha256 text, content_type text)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
  with due as (
    select f.id from request_files f
    where f.request_id is null and f.deleted_at is null
      and f.created_at < now() - make_interval(hours => p_hours)
    order by f.created_at
    limit p_limit
    for update skip locked
  ), gone as (
    update request_files f set deleted_at = now(), updated_at = now()
    from due where f.id = due.id
    returning f.workspace_id, f.sha256, f.content_type
  )
  select distinct g.workspace_id, g.sha256, g.content_type from gone g
  where not exists (
    select 1 from evidences x
    where x.workspace_id = g.workspace_id and x.sha256 = g.sha256 and x.storage_state = 'active'
  ) and not exists (
    select 1 from request_files f
    where f.workspace_id = g.workspace_id and f.sha256 = g.sha256 and f.deleted_at is null
      -- the statement sees the rows as they were before the update above
      and f.id not in (select d.id from due d)
  );
end $$;

-- Screenshots, videos and browser replays past the keeping time a project turned on (06 §2.10, 设置 →
-- 项目 → 截图和录像保留): only projects with evidence_purge, only during their purge hour in the
-- workspace's timezone; counted from the ticket's closed_at (open tickets keep everything) or from
-- when it was captured. Same marking and returned files as sys_purge_evidence.
create or replace function sys_purge_project_evidence(p_limit int)
returns table (workspace_id uuid, sha256 text, content_type text)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
  with due as (
    select e.id from evidences e
    join projects p on p.id = e.project_id
    join workspaces w on w.id = e.workspace_id
    left join rounds r on r.id = e.round_id
    left join tickets t on t.id = r.ticket_id
    where e.kind in ('screenshot', 'video', 'replay') and e.storage_state = 'active'
      and p.evidence_purge and p.deleted_at is null
      and extract(hour from now() at time zone w.timezone) = p.evidence_purge_hour
      and (case p.evidence_keep_from when 'captured' then e.created_at else t.closed_at end)
        < now() - make_interval(days => p.evidence_keep_days)
    order by e.created_at
    limit p_limit
    for update of e skip locked
  ), gone as (
    update evidences e set storage_state = 'purged_by_ttl', updated_at = now()
    from due where e.id = due.id
    returning e.workspace_id, e.sha256, e.content_type
  )
  select distinct g.workspace_id, g.sha256, g.content_type from gone g
  where not exists (
    select 1 from evidences x
    where x.workspace_id = g.workspace_id and x.sha256 = g.sha256 and x.storage_state = 'active'
      and x.id not in (select d.id from due d)
  ) and not exists (
    select 1 from request_files f
    where f.workspace_id = g.workspace_id and f.sha256 = g.sha256 and f.deleted_at is null
  );
end $$;

-- One queued item of a kind per workspace (ops watch 06 §13.5, daily digest §2.9): new workspaces and
-- ones whose item went missing are picked up here. Returns how many were queued.
drop function if exists sys_ensure_ops_watch(text);
create or replace function sys_ensure_workspace_item(p_kind text) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  n int;
begin
  insert into work_items (workspace_id, kind, singleton_key, payload, run_after)
  select w.id, p_kind, p_kind, '{}'::jsonb, now()
    from workspaces w
   where not exists (
     select 1 from work_items i
      where i.workspace_id = w.id and i.singleton_key = p_kind and i.status in ('queued', 'leased'))
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- Start of a system transaction for a claimed item: the lease decides the workspace.
create or replace function app_enter_lease(p_item uuid, p_token uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ws uuid;
begin
  select w.workspace_id into ws from work_items w
  where w.id = p_item and w.lease_token = p_token and w.status = 'leased' and w.lease_expires_at > now();
  if ws is null then
    raise exception 'lease lost' using errcode = 'CC001';
  end if;
  perform set_config('app.current_workspace_id', ws::text, true);
  perform set_config('app.current_user_id', '', true);
  perform set_config('app.visible_project_ids',
    (select coalesce(array_agg(p.id), '{}') from projects p where p.workspace_id = ws)::text, true);
  return ws;
end $$;

-- For the rest of the transaction every project of the workspace it entered is visible; what was visible
-- comes back as the answer, for the caller to set again. Which project a collected report belongs to is
-- decided over the rules of all projects, also when the person who set it off sees only some (06 §4.8).
create or replace function app_see_all_projects() returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  was text := coalesce(current_setting('app.visible_project_ids', true), '{}');
  ws uuid := nullif(current_setting('app.current_workspace_id', true), '')::uuid;
begin
  perform set_config('app.visible_project_ids',
    (select coalesce(array_agg(p.id), '{}') from projects p where p.workspace_id = ws)::text, true);
  return was;
end $$;

-- ---------- event partitions ----------

-- Monthly partitions from last month to p_months ahead; the runtime account never touches them directly.
create or replace function cc_events_ensure_partitions(p_months int) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  m date;
  name text;
begin
  for i in -1 .. p_months loop
    m := (date_trunc('month', now()) + make_interval(months => i))::date;
    name := format('events_y%sm%s', to_char(m, 'YYYY'), to_char(m, 'MM'));
    execute format('create table if not exists %I partition of events for values from (%L) to (%L)',
                   name, m, (m + interval '1 month')::date);
    execute format('revoke all on %I from cc_app', name);
  end loop;
end $$;

-- ---------- AI usage outside tickets (06 §12, official Token cost plugin) ----------

-- What the AI colleague's answers ('assistant') and learning from send-backs ('learning', 06 §16.20.1
-- 第 26 条) counted in the transaction's workspace since p_since, by day (in p_timezone) and model: sums only, never a question, an answer or who asked. Conversations are
-- readable by their own person only (cc_tenant), so a plugin's credential reads them through here.
drop function if exists app_assistant_usage(timestamptz, text);
create function app_assistant_usage(p_since timestamptz, p_timezone text)
returns table (day date, source text, model text, input bigint, output bigint, cache_read bigint)
language sql stable security definer set search_path = public, pg_temp as $$
  select (m.at at time zone p_timezone)::date, 'assistant', coalesce(m.message->>'model', ''),
         sum(coalesce((m.message->'usage'->>'input')::bigint, 0))::bigint,
         sum(coalesce((m.message->'usage'->>'output')::bigint, 0))::bigint,
         sum(coalesce((m.message->'usage'->>'cacheRead')::bigint, 0))::bigint
  from (
    select e.record->'model'->0 as message,
           to_timestamp((e.record->'model'->0->>'timestamp')::float8 / 1000) as at
    from ai_record_entries e
    where e.workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
      and e.record->>'kind' = 'pi.assistant'
      and json_typeof(e.record->'model'->0->'usage') = 'object'
      -- 工作流 AI 步开的任务会话记在那一步上（app_ai_step_usage），不算 AI 同事的回答
      and not exists (
        select 1 from ai_sessions s join ai_tasks t on t.id = s.task_id
        where s.workspace_id = e.workspace_id and s.durable_session_id = e.durable_session_id
          and t.workflow_instance_id is not null)
  ) m
  where m.at >= p_since
  group by 1, 3
  union all
  select (w.updated_at at time zone p_timezone)::date, 'learning',
         coalesce(w.payload->'usage'->>'model', ''),
         sum((w.payload->'usage'->>'input')::bigint)::bigint,
         sum((w.payload->'usage'->>'output')::bigint)::bigint,
         sum((w.payload->'usage'->>'cache_read')::bigint)::bigint
  from work_items w
  where w.workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
    and w.kind = 'lesson_draft' and w.updated_at >= p_since and w.payload ? 'usage'
  group by 1, 3
$$;

-- 这些 AI 会话从 p_since 以来模型回答的合计（读 pi 的回答记录只在这一处）：次数、出错或中断的次数、各项 token、
-- 最近一次回答用的模型、按需读过的 Skill（read_skill 的参数）。按调用者的权限读（security invoker）：直接调用
-- 时只读得到自己看得见的会话，下面的 app_ai_step_usage 以定义者身份调用它
drop function if exists app_ai_usage(uuid[], timestamptz);
create function app_ai_usage(p_sessions uuid[], p_since timestamptz)
returns table (requests int, failed int, input bigint, output bigint, cache_read bigint,
  cache_write bigint, model text, skills_read text[])
language sql stable set search_path = public, pg_temp as $$
  with m as (
    select e.record->'model'->0 as message
    from ai_record_entries e
    join ai_sessions s on s.workspace_id = e.workspace_id and s.durable_session_id = e.durable_session_id
    where e.workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
      and s.id = any(p_sessions)
      and e.record->>'kind' = 'pi.assistant'
      and to_timestamp((e.record->'model'->0->>'timestamp')::float8 / 1000) >= p_since
  )
  select count(*)::int,
         (count(*) filter (where m.message->>'stopReason' in ('error', 'aborted')))::int,
         coalesce(sum((m.message->'usage'->>'input')::bigint), 0)::bigint,
         coalesce(sum((m.message->'usage'->>'output')::bigint), 0)::bigint,
         coalesce(sum((m.message->'usage'->>'cacheRead')::bigint), 0)::bigint,
         coalesce(sum((m.message->'usage'->>'cacheWrite')::bigint), 0)::bigint,
         (select x.message->>'model' from m x
           order by (x.message->>'timestamp')::float8 desc limit 1),
         coalesce((select array_agg(distinct c->'arguments'->>'skill') from m x,
                     json_array_elements(x.message->'content') c
                   where c->>'type' = 'toolCall' and c->>'name' = 'read_skill'), '{}')
  from m
$$;

-- 工作流 AI 步的用量（AC6-7a，§2.4「运行情况」、Token 费用插件按单明细）：这张单的任务会话从这一步开始以来的模型回答
-- 合计，和这一步按需读过的 Skill。会话只有主人看得见，结束这一步的不一定是主人（执行器租约、检查运行器），所以
-- 经这里只读合计，读不到说了什么。写验收测试和改代码是两步，各算各的：前一步的会话交完还会收个尾
drop function if exists app_ai_step_usage(uuid, timestamptz);
drop function if exists app_ai_step_usage(uuid, text, timestamptz);
create function app_ai_step_usage(p_ticket uuid, p_kind text, p_since timestamptz)
returns table (requests int, failed int, input bigint, output bigint, cache_read bigint, model text,
  skills_read text[])
language sql stable security definer set search_path = public, pg_temp as $$
  select u.requests, u.failed, u.input, u.output, u.cache_read, u.model, u.skills_read
  from app_ai_usage(array(
    select s.id from ai_sessions s
    join ai_tasks t on t.id = s.task_id and t.workflow_instance_id is not null and t.kind = p_kind
    where s.workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
      and s.kind = 'task' and s.work_item_id = p_ticket
  ), p_since) u
$$;

-- 每份 Skill 有几个定时照它做、最近一次到点是什么时候（06 §16.20.1 第 8 条）。定时只有本人看得到，所以在这里跨过去，
-- 只给个数和时间，不给是谁的、做什么
create or replace function app_skill_schedules() returns table (skill_id uuid, n int, last_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.skill_id, (count(*) filter (where s.deleted_at is null))::int, max(f.planned_at)
  from schedules s
  left join lateral (
    select planned_at from schedule_fires
    where schedule_id = s.id and inbox_id is not null
    order by planned_at desc limit 1
  ) f on true
  where s.workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
    and s.skill_id is not null
  group by s.skill_id
$$;

-- ---------- 集团 (M3q, 06 §10.1): what a group admin may read across the group's workspaces ----------
-- A group admin is no member of most of these workspaces, so the crossing is here: each function
-- checks the caller first and returns numbers and names only, never rows of a workspace.

-- The admins of a workspace: active members bound workspace-wide to a role that may manage it.
create or replace function app_workspace_admins(p_ws uuid) returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select distinct b.user_id
  from role_bindings b
  join roles r on r.workspace_id = b.workspace_id and r.id = b.role_id and r.deleted_at is null
  join workspace_members m on m.workspace_id = b.workspace_id and m.user_id = b.user_id
    and m.status = 'active' and m.deleted_at is null and (m.expires_at is null or m.expires_at > now())
  where b.workspace_id = p_ws and b.scope_type = 'workspace' and b.effect = 'allow'
    and b.deleted_at is null
    and app_role_permissions(r.is_builtin, r.key, r.permissions)
      && array['core:*', 'core:workspace:manage']::text[]
$$;

-- The person's oldest workspace in the group they are an active member of; null: none.
create or replace function app_org_member_ws(p_org uuid, p_user uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select w.id from workspaces w
  join workspace_members m on m.workspace_id = w.id and m.user_id = p_user and m.status = 'active'
    and m.deleted_at is null and (m.expires_at is null or m.expires_at > now())
  where w.organization_id = p_org
  order by w.created_at limit 1
$$;

-- A group admin now: accepted, and still a member of one of the group's workspaces.
create or replace function app_org_is_admin(p_org uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from organization_admins a
    where a.organization_id = p_org and a.user_id = p_user and a.status = 'active'
  ) and app_org_member_ws(p_org, p_user) is not null
$$;

create or replace function app_org_check_admin(p_org uuid, p_user uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not app_org_is_admin(p_org, p_user) then
    raise exception 'not an admin of this group' using errcode = '42501';
  end if;
end $$;

-- 各空间汇总: per workspace in the group, numbers only. Fixed = first approved review in
-- [p_since, p_until), its time from the ticket's creation; open = not approved or done yet; an
-- executor is online with a heartbeat in the last minute.
create or replace function app_org_summary(p_org uuid, p_user uuid, p_since timestamptz, p_until timestamptz)
returns table (
  workspace_id uuid, name text, admin_name text, admin_count int, member_count int, open_count int,
  fixed_count int, fix_seconds double precision, runners_online int, runners_total int,
  last_active_at timestamptz
)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  perform app_org_check_admin(p_org, p_user);
  return query
  select w.id, w.name,
    (select u.display_name from app_workspace_admins(w.id) a(uid) join users u on u.id = a.uid
       order by u.display_name limit 1),
    (select count(*)::int from app_workspace_admins(w.id)),
    (select count(*)::int from workspace_members m where m.workspace_id = w.id
       and m.status = 'active' and m.deleted_at is null and m.account_type = 'human'),
    (select count(*)::int from tickets t where t.workspace_id = w.id and t.deleted_at is null
       and t.status in ('pending', 'fixing', 'needs_help', 'in_review', 'rework')),
    f.n, f.secs,
    (select count(*)::int from runners r where r.workspace_id = w.id and r.deleted_at is null
       and r.status = 'online' and r.last_heartbeat_at > now() - interval '1 minute'),
    (select count(*)::int from runners r where r.workspace_id = w.id and r.deleted_at is null
       and r.status = 'online'),
    (select max(t.updated_at) from tickets t where t.workspace_id = w.id and t.deleted_at is null)
  from workspaces w
  cross join lateral (
    select count(*)::int as n, avg(extract(epoch from (a.at - t.created_at)))::double precision as secs
    from (
      select ro.ticket_id, min(rv.created_at) as at
      from reviews rv
      join rounds ro on ro.workspace_id = rv.workspace_id and ro.id = rv.round_id
      where rv.workspace_id = w.id and rv.result = 'approved' and rv.deleted_at is null
      group by ro.ticket_id
    ) a
    join tickets t on t.workspace_id = w.id and t.id = a.ticket_id and t.deleted_at is null
    where a.at >= p_since and a.at < p_until
  ) f
  where w.organization_id = p_org
  order by w.created_at;
end $$;

-- People across the group's workspaces, each counted once.
create or replace function app_org_member_total(p_org uuid, p_user uuid) returns int
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform app_org_check_admin(p_org, p_user);
  return (
    select count(distinct m.user_id)::int from workspace_members m
    join workspaces w on w.id = m.workspace_id and w.organization_id = p_org
    where m.status = 'active' and m.deleted_at is null and m.account_type = 'human'
  );
end $$;

-- The group's admins (pending ones too) as the group admins see them; one whose workspaces all left
-- the group no longer shows.
create or replace function app_org_admins(p_org uuid, p_user uuid)
returns table (
  id uuid, user_id uuid, display_name text, email text, workspace_name text, status text,
  invited_by_name text, created_at timestamptz, accepted_at timestamptz
)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  perform app_org_check_admin(p_org, p_user);
  return query
  select a.id, a.user_id, u.display_name, u.email,
    (select w.name from workspaces w where w.id = coalesce(app_org_member_ws(p_org, a.user_id), a.from_workspace_id)),
    a.status, ib.display_name, a.created_at, a.accepted_at
  from organization_admins a
  join users u on u.id = a.user_id
  left join users ib on ib.id = a.invited_by
  where a.organization_id = p_org and a.status in ('pending', 'active')
    and app_org_member_ws(p_org, a.user_id) is not null
  order by a.created_at;
end $$;

-- 添加集团管理员: the account of p_email if it is an active member of one of the group's workspaces.
create or replace function app_org_admin_candidate(p_org uuid, p_user uuid, p_email text)
returns table (user_id uuid, workspace_id uuid)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  perform app_org_check_admin(p_org, p_user);
  return query
  select u.id, app_org_member_ws(p_org, u.id) from users u
  where lower(u.email) = lower(p_email) and u.status = 'active'
    and app_org_member_ws(p_org, u.id) is not null;
end $$;

-- 邀请空间加入: the enterprise workspace named p_name that p_email administers, not in a group;
-- inserts the invitation (or answers the one already waiting) and takes that workspace as the
-- context, for telling its admins. Null when nothing matches both.
create or replace function app_org_invite(p_org uuid, p_user uuid, p_name text, p_email text, p_days int)
returns table (invite_id uuid, workspace_id uuid, fresh boolean)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ws uuid;
  inv uuid;
begin
  perform app_org_check_admin(p_org, p_user);
  select w.id into ws from workspaces w
  join users u on lower(u.email) = lower(p_email) and u.status = 'active'
  where w.kind = 'organization' and w.name = p_name and w.organization_id is null
    and u.id in (select app_workspace_admins(w.id))
  order by w.created_at limit 1;
  if ws is null then return; end if;
  perform set_config('app.current_workspace_id', ws::text, true);
  perform set_config('app.current_user_id', p_user::text, true);
  update organization_invites i set status = 'withdrawn', rev = rev + 1, updated_at = now()
  where i.organization_id = p_org and i.workspace_id = ws and i.status = 'pending' and i.expires_at <= now();
  select i.id into inv from organization_invites i
  where i.organization_id = p_org and i.workspace_id = ws and i.status = 'pending';
  if inv is not null then
    return query select inv, ws, false;
    return;
  end if;
  insert into organization_invites (organization_id, workspace_id, status, invited_by, expires_at)
  values (p_org, ws, 'pending', p_user, now() + make_interval(days => p_days)) returning id into inv;
  return query select inv, ws, true;
end $$;

-- The invitations the group is waiting on, with the workspace names the inviter typed in.
create or replace function app_org_pending_invites(p_org uuid, p_user uuid)
returns table (id uuid, workspace_name text, created_at timestamptz, expires_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  perform app_org_check_admin(p_org, p_user);
  return query
  select i.id, w.name, i.created_at, i.expires_at from organization_invites i
  join workspaces w on w.id = i.workspace_id
  where i.organization_id = p_org and i.status = 'pending' and i.expires_at > now()
  order by i.created_at;
end $$;

-- 所属集团, for a workspace invited to or in the group: the names of the group's workspaces.
create or replace function app_org_workspace_names(p_org uuid, p_ws uuid) returns setof text
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from workspaces w where w.id = p_ws and w.organization_id = p_org)
     and not exists (select 1 from organization_invites i where i.organization_id = p_org
       and i.workspace_id = p_ws and i.status = 'pending') then
    raise exception 'not invited to this group' using errcode = '42501';
  end if;
  return query select w.name from workspaces w where w.organization_id = p_org order by w.created_at;
end $$;

-- Takes a workspace of the group (or one it invited) as the context, for telling the people there:
-- only for a group admin, or an admin of a workspace in or invited to the group.
create or replace function app_org_enter(p_org uuid, p_actor uuid, p_ws uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  linked boolean;
begin
  linked := exists (select 1 from workspaces w where w.id = p_ws and w.organization_id = p_org)
    or exists (select 1 from organization_invites i where i.organization_id = p_org
      and i.workspace_id = p_ws and i.status in ('pending', 'accepted', 'rejected'));
  if not linked or not (
    app_org_is_admin(p_org, p_actor)
    or exists (
      select 1 from organization_admins a where a.organization_id = p_org and a.user_id = p_actor
        and a.status = 'pending'
    )
    or exists (
      select 1 from workspaces w where (w.organization_id = p_org or exists (
          select 1 from organization_invites i where i.organization_id = p_org and i.workspace_id = w.id))
        and p_actor in (select app_workspace_admins(w.id))
    )
  ) then
    raise exception 'not linked to this group' using errcode = '42501';
  end if;
  perform set_config('app.current_workspace_id', p_ws::text, true);
  perform set_config('app.current_user_id', p_actor::text, true);
end $$;

-- ---------- privileges ----------

-- 单点登录 (M3p): the identity provider of a mail domain or of a /sso/<slug>/ address, across
-- workspaces (nobody is signed in yet), with its domain; only while the domain is verified. As JSON,
-- the columns as they are named in the table.
create or replace function app_sso_lookup(p_domain text, p_slug text)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(p) || jsonb_build_object('domain', d.domain)
  from workspace_sso_providers p
  join workspace_domains d on d.workspace_id = p.workspace_id and d.id = p.domain_id
  where p.deleted_at is null and d.deleted_at is null and d.status = 'verified'
    and (p_domain is null or (d.domain = lower(p_domain) and p.enabled))
    and (p_slug is null or p.slug = p_slug)
  limit 1
$$;

-- 单点登录 (M3p): after a sign-in at the provider, puts the person in its workspace when they are not
-- in it and it lets newcomers in (its role and department), and notes the sign-in. Sets the workspace
-- context for the caller's bookkeeping. 'member' (was in already), 'joined', or 'outside' (not in
-- it and the provider does not let them in).
create or replace function app_sso_admit(p_provider uuid, p_user uuid)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p record;
  st text;
begin
  select * into p from workspace_sso_providers x
  where x.id = p_provider and x.deleted_at is null and x.enabled;
  if p.id is null then raise exception 'sso provider off' using errcode = 'P0002'; end if;
  perform set_config('app.current_workspace_id', p.workspace_id::text, true);
  perform set_config('app.current_user_id', p_user::text, true);
  if exists (
    select 1 from workspace_members m where m.workspace_id = p.workspace_id and m.user_id = p_user
      and m.status = 'active' and m.deleted_at is null
      and (m.expires_at is null or m.expires_at > now())
  ) then
    st := 'member';
  elsif p.auto_join then
    perform pg_advisory_xact_lock(hashtext('cc:sso_admit'), hashtext(p.workspace_id::text || p_user::text));
    perform app_admit_member(p.workspace_id, p_user, p.join_role_id, p.join_org_unit_id);
    st := 'joined';
  else
    return 'outside';
  end if;
  perform set_config('app.visible_project_ids', app_resolve_visibility(p_user, p.workspace_id)::text, true);
  update workspace_sso_providers set last_login_at = now() where id = p.id;
  return st;
end $$;

-- 单点登录 (M3p) 「必须用单点登录」: the identity provider that keeps this person from signing in with
-- a password — the one switched on and enforced for the domain of their address — unless they own
-- its workspace (the way back in when the company's sign-in breaks). Null when none.
create or replace function app_sso_enforced(p_user uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select d.domain
  from users u
  join workspace_domains d on d.domain = lower(split_part(u.email, '@', 2))
    and d.status = 'verified' and d.deleted_at is null
  join workspace_sso_providers p on p.workspace_id = d.workspace_id and p.domain_id = d.id
    and p.enabled and p.enforced and p.deleted_at is null
  where u.id = p_user and not exists (
    select 1 from role_bindings b join roles r on r.workspace_id = b.workspace_id and r.id = b.role_id
    where b.workspace_id = p.workspace_id and b.user_id = p_user and r.is_owner
      and b.deleted_at is null and r.deleted_at is null
  )
  limit 1
$$;

revoke all on function app_resolve_visibility(uuid, uuid) from public;
revoke all on function app_visible_to(uuid) from public;
revoke all on function app_enter(uuid, uuid) from public;
revoke all on function app_create_workspace(uuid, text, text, text) from public;
revoke all on function app_enroll_runner(text) from public;
revoke all on function app_enter_runner(uuid, text) from public;
revoke all on function sys_claim_work(text[], int, text, int) from public;
revoke all on function sys_renew_lease(uuid, uuid, int) from public;
revoke all on function sys_claim_expired(int, text, int) from public;
revoke all on function sys_purge_evidence(text, int, int) from public;
revoke all on function sys_purge_project_evidence(int) from public;
revoke all on function sys_purge_unused_request_files(int, int) from public;
revoke all on function app_enter_lease(uuid, uuid) from public;
revoke all on function app_see_all_projects() from public;
revoke all on function cc_events_ensure_partitions(int) from public;
revoke all on function app_preview_invitation(text) from public;
revoke all on function app_assistant_usage(timestamptz, text) from public;
revoke all on function app_ai_usage(uuid[], timestamptz) from public;
revoke all on function app_ai_step_usage(uuid, text, timestamptz) from public;
revoke all on function app_skill_schedules() from public;
revoke all on function app_accept_invitation(uuid, text) from public;
revoke all on function app_admit_member(uuid, uuid, uuid, uuid) from public;
revoke all on function app_sso_lookup(text, text) from public;
revoke all on function app_sso_admit(uuid, uuid) from public;
revoke all on function app_sso_enforced(uuid) from public;
grant execute on function app_sso_lookup(text, text) to cc_app;
grant execute on function app_sso_admit(uuid, uuid) to cc_app;
grant execute on function app_sso_enforced(uuid) to cc_app;
revoke all on function app_domain_join(uuid, int, int) from public;
revoke all on function app_decide_domain_join(uuid, uuid, boolean, int) from public;
revoke all on function app_withdraw_domain_join(uuid) from public;
revoke all on function app_my_domain_join(uuid, int, uuid) from public;
grant execute on function app_domain_join(uuid, int, int) to cc_app;
grant execute on function app_decide_domain_join(uuid, uuid, boolean, int) to cc_app;
grant execute on function app_withdraw_domain_join(uuid) to cc_app;
grant execute on function app_my_domain_join(uuid, int, uuid) to cc_app;
revoke all on function sys_assign_stream_seq(int) from public;
revoke all on function sys_assign_user_seq(int) from public;
revoke all on function sys_ensure_workspace_item(text) from public;
grant execute on function app_preview_invitation(text) to cc_app;
grant execute on function app_assistant_usage(timestamptz, text) to cc_app;
grant execute on function app_ai_usage(uuid[], timestamptz) to cc_app;
grant execute on function app_ai_step_usage(uuid, text, timestamptz) to cc_app;
grant execute on function app_skill_schedules() to cc_app;
revoke all on function app_my_workspaces(uuid) from public;
grant execute on function app_my_workspaces(uuid) to cc_app;
grant execute on function app_accept_invitation(uuid, text) to cc_app;
grant execute on function sys_assign_stream_seq(int) to cc_app;
grant execute on function sys_assign_user_seq(int) to cc_app;
grant execute on function sys_ensure_workspace_item(text) to cc_app;
revoke all on function app_use_access_key(text, int) from public;
grant execute on function app_use_access_key(text, int) to cc_app;
grant execute on function app_enter(uuid, uuid) to cc_app;
grant execute on function app_visible_to(uuid) to cc_app;
grant execute on function app_create_workspace(uuid, text, text, text) to cc_app;
grant execute on function app_enroll_runner(text) to cc_app;
grant execute on function app_enter_runner(uuid, text) to cc_app;
grant execute on function sys_claim_work(text[], int, text, int) to cc_app;
grant execute on function sys_renew_lease(uuid, uuid, int) to cc_app;
grant execute on function sys_claim_expired(int, text, int) to cc_app;
grant execute on function sys_purge_evidence(text, int, int) to cc_app;
grant execute on function sys_purge_project_evidence(int) to cc_app;
grant execute on function sys_purge_unused_request_files(int, int) to cc_app;
grant execute on function app_enter_lease(uuid, uuid) to cc_app;
grant execute on function app_see_all_projects() to cc_app;
grant execute on function cc_events_ensure_partitions(int) to cc_app;

revoke all on function app_workspace_admins(uuid) from public;
revoke all on function app_org_member_ws(uuid, uuid) from public;
revoke all on function app_org_is_admin(uuid, uuid) from public;
revoke all on function app_org_check_admin(uuid, uuid) from public;
revoke all on function app_org_summary(uuid, uuid, timestamptz, timestamptz) from public;
revoke all on function app_org_member_total(uuid, uuid) from public;
revoke all on function app_org_admins(uuid, uuid) from public;
revoke all on function app_org_admin_candidate(uuid, uuid, text) from public;
revoke all on function app_org_invite(uuid, uuid, text, text, int) from public;
revoke all on function app_org_pending_invites(uuid, uuid) from public;
revoke all on function app_org_workspace_names(uuid, uuid) from public;
revoke all on function app_org_enter(uuid, uuid, uuid) from public;
grant execute on function app_workspace_admins(uuid) to cc_app;
grant execute on function app_org_member_ws(uuid, uuid) to cc_app;
grant execute on function app_org_is_admin(uuid, uuid) to cc_app;
grant execute on function app_org_summary(uuid, uuid, timestamptz, timestamptz) to cc_app;
grant execute on function app_org_member_total(uuid, uuid) to cc_app;
grant execute on function app_org_admins(uuid, uuid) to cc_app;
grant execute on function app_org_admin_candidate(uuid, uuid, text) to cc_app;
grant execute on function app_org_invite(uuid, uuid, text, text, int) to cc_app;
grant execute on function app_org_pending_invites(uuid, uuid) to cc_app;
grant execute on function app_org_workspace_names(uuid, uuid) to cc_app;
grant execute on function app_org_enter(uuid, uuid, uuid) to cc_app;

-- ---------- AI 同事：会话认领、租约、防僵尸令牌、出口认领（06 §16.4～§16.6） ----------

-- Claims one AI session with work due (§16.5 step 1), as a single autocommitted statement like
-- sys_claim_work: the lease is committed before any work starts. wake_at stays as it is while the
-- session is held, so a holder that vanishes leaves the session due again once its lease runs out; only
-- giving it back changes wake_at. The new token makes every write and outlet claim of an earlier holder
-- fail. What that holder was let through to do and never reported is in doubt from here on.
-- A stop its holder has not picked up for p_stop_ms is due at once, lease or not: the holder is frozen or
-- gone. Once per stop, so a slow successor is not robbed in turn.
-- p_queue: 'talk' (somebody waits for the answer) or 'work' (nobody does); each has its own places in a
-- worker. The workspaces take turns (docs/10 §12.8): the one with the fewest running goes first, then the one
-- served longest ago. In 'work' a workspace has at most its own limit running, p_at_once when it set none;
-- taking over a session it already holds, or handling a stop, is never held back.
drop function if exists sys_claim_ai_session(text, int, int, int);
create or replace function sys_claim_ai_session(p_owner text, p_worker_version int, p_lease_ms int,
  p_stop_ms int, p_queue text, p_at_once int)
returns table (workspace_id uuid, durable_session_id uuid, lease_token bigint)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  w record;
  s record;
begin
  -- counted, then claimed: two workers doing so at once would let one too many through
  if p_queue = 'work' then
    perform pg_advisory_xact_lock(hashtext('cc:ai_claim_work'));
  end if;
  for w in
    select due.ws, p_queue <> 'work'
        or held.n < coalesce((a.limits->>'at_once')::int, p_at_once) as room
    from (
      select c.workspace_id as ws, min(c.wake_at) as since from ai_durable_sessions c
      where c.queue = p_queue and c.wake_at <= clock_timestamp() and c.deleted_at is null
        and (c.lease_expires_at is null or c.lease_expires_at <= clock_timestamp()
          or c.stop_since <= clock_timestamp() - p_stop_ms * interval '1 ms')
        and c.min_worker_version <= p_worker_version
      group by c.workspace_id
    ) due
    left join ai_settings a on a.workspace_id = due.ws and a.deleted_at is null
    cross join lateral (
      select count(*) as n from ai_durable_sessions h
      where h.queue = p_queue and h.workspace_id = due.ws and h.lease_owner is not null
        and h.lease_expires_at > clock_timestamp()
    ) held
    cross join lateral (
      select max(l.claimed_at) as at from ai_durable_sessions l
      where l.queue = p_queue and l.workspace_id = due.ws
    ) served
    order by held.n, served.at nulls first, due.since
  loop
    update ai_durable_sessions d
    set lease_token = d.lease_token + 1, lease_owner = p_owner,
        lease_expires_at = clock_timestamp() + p_lease_ms * interval '1 ms', stop_since = null,
        claimed_at = clock_timestamp(), updated_at = now()
    where d.id = (
      select c.id from ai_durable_sessions c
      where c.queue = p_queue and c.workspace_id = w.ws
        and c.wake_at <= clock_timestamp() and c.deleted_at is null
        and (c.lease_expires_at is null or c.lease_expires_at <= clock_timestamp()
          or c.stop_since <= clock_timestamp() - p_stop_ms * interval '1 ms')
        and c.min_worker_version <= p_worker_version
        and (w.room or c.stop_since is not null)
      order by c.wake_at
      limit 1
      for update skip locked
    )
    returning d.workspace_id, d.id, d.lease_token into s;
    if found then
      update ai_outlet_claims o set status = 'in_doubt', updated_at = now()
      where o.durable_session_id = s.id and o.status = 'claimed' and o.lease_token < s.lease_token;
      return query select s.workspace_id, s.id, s.lease_token;
      return;
    end if;
  end loop;
end $$;

-- Where a session of the transaction's workspace stands in its line (docs/10 §12.8): how many are taken up
-- before it and about how many seconds that is (null: nothing to go by). No row: it is not waiting. Taking
-- turns, every other workspace gets at most one more than this one has ahead of it. How long one takes is
-- the average of this workspace's last ones; only counts leave this function.
create or replace function app_ai_line(p_session uuid, p_at_once int)
returns table (ahead int, seconds int)
language sql stable security definer set search_path = public, pg_temp as $$
  with me as (
    select d.id, d.workspace_id, d.queue, d.wake_at from ai_sessions s
    join ai_durable_sessions d on d.id = s.durable_session_id
    where s.id = p_session
      and s.workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
      and (d.owner_user_id is null
        or d.owner_user_id = nullif(current_setting('app.current_user_id', true), '')::uuid)
      and d.wake_at <= clock_timestamp() and d.deleted_at is null
      and (d.lease_expires_at is null or d.lease_expires_at <= clock_timestamp())
  ), due as (
    select d.workspace_id = me.workspace_id as ours, d.workspace_id, count(*) as n
    from me join ai_durable_sessions d on d.queue = me.queue and d.id <> me.id
    where d.wake_at <= clock_timestamp() and d.deleted_at is null
      and (d.lease_expires_at is null or d.lease_expires_at <= clock_timestamp())
      and (d.workspace_id <> me.workspace_id or (d.wake_at, d.id) < (me.wake_at, me.id))
    group by d.workspace_id, me.workspace_id
  ), running as (
    select count(*) as all_n, count(*) filter (where d.workspace_id = me.workspace_id) as our_n
    from me join ai_durable_sessions d on d.queue = me.queue
    where d.lease_owner is not null and d.lease_expires_at > clock_timestamp()
  ), spent as (
    select avg(x.held_ms) as ms, count(*) as n from me cross join lateral (
      select d.held_ms from ai_durable_sessions d
      where d.queue = me.queue and d.workspace_id = me.workspace_id and d.held_ms is not null
      order by d.claimed_at desc limit 20) x
  ), at as (
    select ours.n as ours,
      me.queue = 'work' and running.our_n >= coalesce((select (a.limits->>'at_once')::int
        from ai_settings a where a.workspace_id = me.workspace_id and a.deleted_at is null), p_at_once) as full_up
    from me cross join running
    cross join lateral (select coalesce(sum(n), 0) as n from due where due.ours) ours
  ), line as (
    select at.ours + case when at.full_up then 0
        else (select coalesce(sum(least(due.n, at.ours + 1)), 0) from due where not due.ours) end as ahead,
      case when at.full_up then running.our_n else running.all_n end as places
    from at cross join running
  )
  select line.ahead::int,
    case when spent.n >= 3 and line.places > 0
      then ceil((line.ahead + 1) * spent.ms / line.places / 1000)::int end
  from line cross join spent
$$;
revoke all on function app_ai_line(uuid, int) from public;
grant execute on function app_ai_line(uuid, int) to cc_app;

-- false: somebody else holds the session (or took it away); the worker drops it. A late renewal is
-- fine as long as the token still stands: then nobody took over.
create or replace function sys_renew_ai_session(p_session uuid, p_token bigint, p_lease_ms int)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update ai_durable_sessions
  set lease_expires_at = clock_timestamp() + p_lease_ms * interval '1 ms', updated_at = now()
  where id = p_session and lease_token = p_token and lease_owner is not null;
  return found;
end $$;

-- First statement of every transaction of a session's holder (§16.5 steps 2 and 3): the token must still
-- be the session's. For a write the row stays locked until commit, so a takeover waits for it and cannot
-- interleave; a process frozen while it holds that lock is cut off by the server after p_idle_ms. Reads
-- and writes as the session's owner (a team colleague's session has none: then the whole workspace, like
-- a system task).
create or replace function app_enter_ai_session(p_session uuid, p_token bigint, p_write boolean, p_idle_ms int)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s record;
begin
  perform set_config('idle_in_transaction_session_timeout', p_idle_ms::text, true);
  if p_write then
    select d.workspace_id, d.owner_user_id into s from ai_durable_sessions d
    where d.id = p_session and d.lease_token = p_token and d.lease_owner is not null for update;
  else
    select d.workspace_id, d.owner_user_id into s from ai_durable_sessions d
    where d.id = p_session and d.lease_token = p_token and d.lease_owner is not null;
  end if;
  if not found then
    raise exception 'ai session lease lost' using errcode = 'CC002';
  end if;
  perform set_config('app.current_workspace_id', s.workspace_id::text, true);
  perform set_config('app.current_user_id', coalesce(s.owner_user_id::text, ''), true);
  perform set_config('app.visible_project_ids',
    (case when s.owner_user_id is null
       then (select coalesce(array_agg(p.id), '{}') from projects p where p.workspace_id = s.workspace_id)
       else app_resolve_visibility(s.owner_user_id, s.workspace_id) end)::text, true);
  -- the holder keeps reaching its own session and task rows after the owner left the project (security.ts heldBy)
  perform set_config('app.held_ai_session_id', p_session::text, true);
end $$;

-- Outlet claim (§16.5 step 4): every outlet with a side effect (executor gateway, plugin host, Git
-- proxy, formal flow service) calls this before it acts, with what the request carried. Only 'claimed'
-- means go ahead. An irreversible call is let through at most once, ever; the others again after a
-- crash, their idempotency key covering the repeat (§16.6). A call under a card needs that card
-- approved, for exactly these arguments. p_workspace is the outlet's own (its caller authenticated to
-- it), so a call of another workspace is never claimed. The session row is locked first, like by every
-- writer: once a takeover or a stop has committed, nothing of the old holder is claimed any more.
create or replace function sys_claim_ai_outlet(
  p_workspace uuid, p_durable_session uuid, p_token bigint, p_call text, p_session uuid,
  p_tool text, p_tool_version text, p_effect text, p_digest text,
  p_approval uuid, p_env uuid, p_credential_owner uuid
) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c ai_outlet_claims%rowtype;
begin
  perform 1 from ai_durable_sessions d
  where d.id = p_durable_session and d.workspace_id = p_workspace and d.lease_token = p_token
    and d.lease_owner is not null
  for share;
  if not found then
    return 'lease_lost';
  end if;
  if p_approval is not null then
    perform 1 from ai_approvals a
    where a.id = p_approval and a.workspace_id = p_workspace
      and a.durable_session_id = p_durable_session and a.call_key = p_call
      and a.status = 'approved' and a.action_digest = p_digest
    for share;
    if not found then
      return 'approval_invalid';
    end if;
  end if;
  insert into ai_outlet_claims (workspace_id, durable_session_id, call_key, session_id, tool_name,
    tool_version, effect_class, args_digest, approval_id, env_id, credential_owner_id, lease_token)
  values (p_workspace, p_durable_session, p_call, p_session, p_tool, p_tool_version, p_effect, p_digest,
    p_approval, p_env, p_credential_owner, p_token)
  on conflict (durable_session_id, call_key) do nothing;
  if found then
    return 'claimed';
  end if;
  select * into c from ai_outlet_claims o
  where o.durable_session_id = p_durable_session and o.call_key = p_call for update;
  if c.effect_class = 'irreversible' or p_effect = 'irreversible' then
    return 'already_claimed';
  end if;
  if c.tool_name <> p_tool or c.effect_class <> p_effect or c.args_digest <> p_digest then
    return 'call_changed';
  end if;
  update ai_outlet_claims o
  set status = 'claimed', lease_token = p_token, claimed_at = now(), tool_version = p_tool_version,
      result_ref = null, updated_at = now()
  where o.id = c.id;
  return 'claimed';
end $$;

-- What became of a claimed call. Told by the token it was claimed under, not the session's current one:
-- an outlet that finished after a takeover still knows what happened, which settles the doubt. 'in_doubt':
-- the outlet has given up on finding out (a plugin that never answered).
create or replace function sys_finish_ai_outlet(
  p_workspace uuid, p_durable_session uuid, p_token bigint, p_call text, p_status text, p_result_ref text
) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_status not in ('succeeded', 'failed', 'in_doubt') then
    raise exception 'bad outlet status %', p_status;
  end if;
  update ai_outlet_claims
  set status = p_status, result_ref = p_result_ref, updated_at = now()
  where durable_session_id = p_durable_session and workspace_id = p_workspace and call_key = p_call
    and lease_token = p_token and status in ('claimed', 'in_doubt');
  return found;
end $$;

revoke all on function sys_claim_ai_session(text, int, int, int, text, int) from public;
revoke all on function sys_renew_ai_session(uuid, bigint, int) from public;
revoke all on function app_enter_ai_session(uuid, bigint, boolean, int) from public;
revoke all on function sys_claim_ai_outlet(uuid, uuid, bigint, text, uuid, text, text, text, text, uuid, uuid, uuid) from public;
revoke all on function sys_finish_ai_outlet(uuid, uuid, bigint, text, text, text) from public;
grant execute on function sys_claim_ai_session(text, int, int, int, text, int) to cc_app;
grant execute on function sys_renew_ai_session(uuid, bigint, int) to cc_app;
grant execute on function app_enter_ai_session(uuid, bigint, boolean, int) to cc_app;
grant execute on function sys_claim_ai_outlet(uuid, uuid, bigint, text, uuid, text, text, text, text, uuid, uuid, uuid) to cc_app;
grant execute on function sys_finish_ai_outlet(uuid, uuid, bigint, text, text, text) to cc_app;

-- 设置 → 全局 AI 右栏「这周」（06 §16.2 D10）：整个空间里 AI 同事直接做的（含放行规则放的）、自动审查放行的、
-- 人批的各多少次。
-- 出口认领和确认卡只有会话主人读得到，这里只给计数，不给内容；空间取自当前事务的租户上下文。
create or replace function app_ai_guard_counts(p_since timestamptz)
returns table (direct bigint, auto_review bigint, people bigint)
language sql stable security definer set search_path = public, pg_temp as $$
  with ws as (select nullif(current_setting('app.current_workspace_id', true), '')::uuid as id)
  select
    (select count(*) from ai_outlet_claims o, ws
      where o.workspace_id = ws.id and o.claimed_at >= p_since and o.approval_id is null)
    + (select count(*) from ai_approvals a, ws
      where a.workspace_id = ws.id and a.decided_at >= p_since and a.status = 'approved'
        and a.decided_via = 'rule'),
    (select count(*) from ai_approvals a, ws
      where a.workspace_id = ws.id and a.decided_at >= p_since and a.status = 'approved'
        and a.decided_via = 'auto_review'),
    (select count(*) from ai_approvals a, ws
      where a.workspace_id = ws.id and a.decided_at >= p_since and a.status = 'approved'
        and a.decided_via in ('pc', 'mobile', 'sdk'))
$$;
revoke all on function app_ai_guard_counts(timestamptz) from public;
grant execute on function app_ai_guard_counts(timestamptz) to cc_app;

-- 自己找代码用掉的 token（06 §16.20.1 第 44 条）：找代码的会话各有主人、别人读不到，这里只给这个空间的合计
create or replace function app_find_code_tokens(p_since timestamptz) returns bigint
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(u.input + u.cache_write + u.output, 0)
  from app_ai_usage(array(
    select s.id from ai_sessions s join ai_durable_sessions d on d.id = s.durable_session_id
    where s.workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
      and s.kind = 'triage' and s.about_kind = 'request' and d.updated_at >= p_since
  ), p_since) u
$$;
revoke all on function app_find_code_tokens(timestamptz) from public;
grant execute on function app_find_code_tokens(timestamptz) to cc_app;

-- 「第一次就找对」和「平均每张单停几次」（06 §16.20.1 第 44 条）：只数 AI 找过、已经建单的；人一开始就指定的、
-- 只有一处的不算。停几次 = 修单时停下来问的问题卡 + 转「需要协助」的次数。各人看得到的单不同，这里只给合计
-- 「合到一起，少修了几遍」（§16.22 第 41 条）：现在挂在别人单上的、分开过的
drop function if exists app_request_stats(timestamptz);
create or replace function app_request_stats(p_since timestamptz)
returns table (total bigint, first_right bigint, asked bigint, stops bigint, joined bigint, split bigint)
language sql stable security definer set search_path = public, pg_temp as $$
  with r as (
    select q.ticket_id, q.place, q.asked_count from ticket_requests q
    where q.workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
      and q.status = 'ticketed' and q.deleted_at is null and q.created_at >= p_since
      and q.place->>'searched' = 'true')
  select count(*),
    count(*) filter (where place->>'by' = 'ai' and place->'moved' is null),
    count(*) filter (where asked_count > 0),
    (select count(*) from r join ai_tasks t on t.work_item_id = r.ticket_id
       join ai_sessions s on s.id = t.session_id
       join ai_record_entries e on e.durable_session_id = s.durable_session_id
      where e.record->>'kind' = 'pi.tool-result'
        and e.record->'model'->0->>'toolName' = 'ask_person'
        and e.record->'model'->0->'details'->'question'->>'blocked' is not null)
    + (select count(*) from r join rounds o on o.ticket_id = r.ticket_id
         join events v on v.entity_type = 'rounds' and v.entity_id = o.id
        where v.after_snapshot->>'status' = 'needs_help' and 'status' = any(v.changed_fields)),
    (select count(*) from ticket_requests q
      where q.workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
        and q.status = 'joined' and q.deleted_at is null
        and (q.same->>'at')::timestamptz >= p_since),
    (select count(*) from ticket_requests q
      where q.workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
        and q.deleted_at is null and (q.same->>'split_at')::timestamptz >= p_since)
  from r
$$;
revoke all on function app_request_stats(timestamptz) from public;
grant execute on function app_request_stats(timestamptz) to cc_app;

-- ---------- 电脑（06 §16.8，AC5-1） ----------

-- 执行器连上来：设备公钥的指纹认出是哪台电脑，进它所在的空间、以电脑主人的身份。移除了的认不出。
-- 签名由调用方拿公钥验；这里只认指纹，所以每次进库都要带上。
create or replace function app_enter_computer(p_env uuid, p_fpr text)
returns table (workspace_id uuid, owner_user_id uuid)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ws uuid;
  owner uuid;
begin
  select a.workspace_id, a.owner_user_id into ws, owner from ai_environments a
  where a.id = p_env and a.device_key_fpr = p_fpr and a.state <> 'removed' and a.deleted_at is null;
  if ws is null then
    raise exception 'computer not recognised' using errcode = '28000';
  end if;
  perform set_config('app.current_workspace_id', ws::text, true);
  perform set_config('app.current_user_id', coalesce(owner::text, ''), true);
  perform set_config('app.visible_project_ids', '{}', true);
  return query select ws, owner;
end $$;

-- 网关下发一条命令前核对（06 §16.5 第 4、7 条）：这个调用在出口认领过、认领在这台电脑上、认领时的令牌仍是
-- 会话当前的，会话的主人就是电脑的主人。旧 worker 醒来、别人的会话、别的空间的调用都下发不了。
create or replace function sys_computer_call_ok(
  p_workspace uuid, p_env uuid, p_durable_session uuid, p_token bigint, p_call text
) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from ai_outlet_claims c
    join ai_durable_sessions d on d.id = c.durable_session_id and d.workspace_id = c.workspace_id
    join ai_environments e on e.id = c.env_id and e.workspace_id = c.workspace_id
    -- 只有能动手的对话能用电脑（docs/10 §17.16 第 8 条，ai/global-rules.ts）
    join ai_sessions s on s.id = c.session_id and s.access_key_id is null
      and s.kind in ('project', 'about', 'topic', 'task')
    where c.workspace_id = p_workspace and c.env_id = p_env and c.durable_session_id = p_durable_session
      and c.call_key = p_call and c.lease_token = p_token and c.status in ('claimed', 'in_doubt')
      and d.lease_token = p_token and d.lease_owner is not null
      and e.state <> 'removed' and e.deleted_at is null
      and (e.owner_user_id is null or e.owner_user_id = d.owner_user_id)
  )
$$;

-- 环境控制器（06 §16.2 D5、§16.8，AC5-2、AC8c）：受管电脑（服务端电脑 + 团队执行器上的电脑）的排队、休眠、
-- 回收要跨空间看，只在下面几个函数里做。醒着 = starting / online / offline，排着的一方 30 秒没再来问
-- （last_active_at 没更新）就不占队。成员自己的电脑（local-host）不归控制器管。
create or replace function sys_computer_take_slot(p_kind text, p_limit int)
returns table (workspace_id uuid, env_id uuid, env_key text, owner_user_id uuid, isolation_level text)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  awake int;
begin
  perform pg_advisory_xact_lock(hashtext('cc_computer_slot:' || p_kind));
  update ai_environments e set state = 'suspended', queued_at = null, updated_at = now()
  where e.kind = p_kind and e.provider in ('docker', 'k8s') and e.state = 'queued'
    and e.last_active_at < now() - interval '30 seconds';
  select count(*) into awake from ai_environments e
  where e.kind = p_kind and e.provider in ('docker', 'k8s') and e.deleted_at is null
    and e.state in ('starting', 'online', 'offline');
  if awake >= p_limit then
    return;
  end if;
  return query
  update ai_environments e set state = 'starting', queued_at = null, device_key_fpr = null,
    updated_at = now()
  where e.id = (
    select q.id from ai_environments q
    where q.kind = p_kind and q.provider in ('docker', 'k8s') and q.state = 'queued'
      and q.deleted_at is null
    order by q.queued_at, q.id limit 1 for update skip locked)
  returning e.workspace_id, e.id, e.env_key, e.owner_user_id, e.isolation_level;
end $$;

-- 团队执行器上的电脑（AC8c）：按每台团队执行器自己的容量和空位挑（首次开挑在线、空位最多且修单最闲的那台，
-- 记进 runner_id 之后一直固定在那台；那台离线就等、不换机器重建）。内存用到 p_memory_max（CC_COMPUTER_RUNNER_MEMORY_MAX_PERCENT）
-- 时暂不开新电脑，修单槽位优先。
drop function if exists sys_runner_computer_take_slot(text);
drop function if exists sys_runner_computer_take_slot(text, double precision);
create or replace function sys_runner_computer_take_slot(p_kind text, p_memory_max double precision)
returns table (
  workspace_id uuid, env_id uuid, env_key text, owner_user_id uuid,
  isolation_level text, runner_id uuid, provider_ref text, had_ref boolean
)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_env uuid;
  v_old_runner uuid;
  v_runner uuid;
  v_iso text;
begin
  perform pg_advisory_xact_lock(hashtext('cc_runner_computer_slot:' || p_kind));
  update ai_environments e set state = 'suspended', queued_at = null, updated_at = now()
  where e.provider = 'runner' and e.kind = p_kind and e.state = 'queued'
    and e.last_active_at < now() - interval '30 seconds';

  select q.id, q.runner_id, pick.id, pick.iso
  into v_env, v_old_runner, v_runner, v_iso
  from ai_environments q
  cross join lateral (
    select r.id,
           r.host->'computers'->>'isolation' as iso,
           (coalesce((r.computer_slots->>p_kind)::int,
                     (r.host->'computers'->'slots'->>p_kind)::int, 0)
             - (select count(*)::int from ai_environments a
                where a.workspace_id = r.workspace_id and a.provider = 'runner'
                  and a.kind = p_kind and a.deleted_at is null
                  and a.state in ('starting', 'online', 'offline')
                  and a.runner_id = r.id)) as free_slots,
           (select count(*)::int from work_items w
            where w.workspace_id = r.workspace_id and w.status = 'leased'
              and w.lease_expires_at > now()
              and w.lease_owner = 'runner:' || r.id::text) as running_steps
    from runners r
    where r.workspace_id = q.workspace_id
      and r.deleted_at is null
      and r.status = 'online'
      and r.last_heartbeat_at > now() - interval '1 minute'
      and not r.drain_mode
      and r.scope = 'team'
      and 'computer' = any(r.runner_roles)
      and r.host->'computers'->>'isolation' is not null
      and coalesce((r.host->>'memory_used')::double precision, 0) < p_memory_max
      and (q.runner_id is null or q.runner_id = r.id)
    order by free_slots desc, running_steps asc, r.priority desc, r.id asc
    limit 1
  ) pick
  where q.provider = 'runner' and q.kind = p_kind and q.state = 'queued'
    and q.deleted_at is null
    and pick.free_slots > 0
  order by q.queued_at, q.id
  limit 1
  for update of q skip locked;

  if v_env is null then
    return;
  end if;

  return query
  update ai_environments e set
    state = 'starting',
    queued_at = null,
    device_key_fpr = null,
    runner_id = coalesce(e.runner_id, v_runner),
    provider_ref = coalesce(e.provider_ref, 'cc-env-' || e.id::text),
    isolation_level = v_iso,
    updated_at = now()
  where e.id = v_env
  returning e.workspace_id, e.id, e.env_key, e.owner_user_id, e.isolation_level,
    e.runner_id, e.provider_ref, (v_old_runner is not null);
end $$;

-- 醒着、没人占着、空闲过了时长的：该休眠了。任务工作区的任务已经结束（交了、取消了）的不等：它的会话不会再干活，
-- 占着的槽位马上让给排队的任务（盲写验收检查交了，改代码的任务紧接着就要电脑）；任务重新开始时再叫醒，磁盘还在
drop function if exists sys_computers_idle(text, int);
create or replace function sys_computers_idle(p_kind text, p_idle_seconds int)
returns table (env_id uuid, provider text, runner_id uuid, provider_ref text)
language sql stable security definer set search_path = public, pg_temp as $$
  select e.id, e.provider, e.runner_id, e.provider_ref from ai_environments e
  where e.kind = p_kind and e.provider <> 'local-host' and e.deleted_at is null
    and e.state in ('starting', 'online', 'offline')
    and (
      (e.last_active_at < now() - make_interval(secs => p_idle_seconds)
        and not exists (
          select 1 from ai_env_leases l
          where l.workspace_id = e.workspace_id and l.env_id = e.id and l.expires_at > now()
            and l.deleted_at is null))
      or (e.kind = 'task'
        and exists (
          select 1 from ai_tasks t
          where t.workspace_id = e.workspace_id and t.env_id = e.id and t.deleted_at is null)
        and not exists (
          select 1 from ai_tasks t
          where t.workspace_id = e.workspace_id and t.env_id = e.id and t.deleted_at is null
            and t.status = 'active')))
$$;

-- 有人占着、执行器却这么久没连上（起不来或掉了）的：重新起。团队执行器上的电脑只在它绑定的那台执行器在线时重起
drop function if exists sys_computers_lost(int);
create or replace function sys_computers_lost(p_seconds int)
returns table (workspace_id uuid, env_id uuid, env_key text, owner_user_id uuid, isolation_level text,
  provider text, runner_id uuid, provider_ref text)
language sql stable security definer set search_path = public, pg_temp as $$
  select e.workspace_id, e.id, e.env_key, e.owner_user_id, e.isolation_level, e.provider, e.runner_id,
    e.provider_ref
  from ai_environments e
  where e.provider <> 'local-host' and e.deleted_at is null and e.state in ('starting', 'offline')
    and e.updated_at < now() - make_interval(secs => p_seconds)
    and exists (
      select 1 from ai_env_leases l
      where l.workspace_id = e.workspace_id and l.env_id = e.id and l.expires_at > now()
        and l.deleted_at is null)
    and (
      e.provider <> 'runner'
      or (e.provider_ref is not null and exists (
        select 1 from runners r
        where r.id = e.runner_id
          and r.workspace_id = e.workspace_id and r.deleted_at is null
          and r.status = 'online' and r.last_heartbeat_at > now() - interval '1 minute'
          and not r.drain_mode and 'computer' = any(r.runner_roles)
          and r.host->'computers'->>'isolation' is not null)))
$$;

-- 到了回收的时候（D5）：个人电脑、草稿沙箱、验证环境按多久没用，任务工作区按任务结束了多久；有人占着的不收
create or replace function sys_computers_expired(
  p_personal_days int, p_task_days int, p_scratch_days int, p_verify_days int
) returns table (env_id uuid)
language sql stable security definer set search_path = public, pg_temp as $$
  select e.id from ai_environments e
  where e.provider <> 'local-host' and e.deleted_at is null and e.state <> 'removed'
    and not exists (
      select 1 from ai_env_leases l
      where l.workspace_id = e.workspace_id and l.env_id = e.id and l.expires_at > now()
        and l.deleted_at is null)
    and (
      (e.kind = 'personal' and e.last_active_at < now() - make_interval(days => p_personal_days))
      or (e.kind = 'scratch' and e.last_active_at < now() - make_interval(days => p_scratch_days))
      or (e.kind = 'verify' and e.last_active_at < now() - make_interval(days => p_verify_days))
      or (e.kind = 'task' and e.last_active_at < now() - make_interval(days => p_task_days)
        and not exists (
          select 1 from ai_tasks t
          where t.workspace_id = e.workspace_id and t.env_id = e.id and t.deleted_at is null
            and (t.status = 'active' or t.updated_at > now() - make_interval(days => p_task_days)))))
$$;

-- 个人电脑快到回收的时候，给主人发一次通知（提前 p_notice_days 天）
create or replace function sys_computers_expiring(p_personal_days int, p_notice_days int)
returns table (workspace_id uuid, env_id uuid, owner_user_id uuid, last_active_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select e.workspace_id, e.id, e.owner_user_id, e.last_active_at from ai_environments e
  where e.kind = 'personal' and e.provider <> 'local-host' and e.deleted_at is null
    and e.state <> 'removed' and e.owner_user_id is not null
    and e.last_active_at < now() - make_interval(days => p_personal_days - p_notice_days)
$$;

-- 移除了、提供方那边的容器和磁盘还在的：删掉。团队执行器离线时先等它回来再删卷；执行器已解绑的直接标 runner_gone
drop function if exists sys_computers_to_destroy();
create or replace function sys_computers_to_destroy()
returns table (env_id uuid, provider text, runner_id uuid, provider_ref text, runner_gone boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select e.id, e.provider, e.runner_id, e.provider_ref,
         case when e.provider <> 'runner' then false
              else (r.id is null or r.deleted_at is not null or r.status = 'revoked')
         end as runner_gone
  from ai_environments e
  left join runners r
    on e.provider = 'runner'
   and r.workspace_id = e.workspace_id
   and r.id = e.runner_id
  where e.provider <> 'local-host' and e.state = 'removed' and e.provider_ref is not null
    and (
      e.provider <> 'runner'
      or r.id is null or r.deleted_at is not null or r.status = 'revoked'
      or (r.status = 'online' and r.last_heartbeat_at > now() - interval '1 minute'))
$$;

-- 控制器记下一台受管电脑：p_state 为空时状态不动；p_ref 非空时记提供方那边叫它什么，p_clear_ref 清掉（删干净
-- 了）；p_forget_key 作废执行器这次开机的钥匙，网关马上断开它（休眠、删掉、重新起之前）；p_isolation 非空时记实际隔离程度
drop function if exists sys_computer_mark(uuid, text, text, boolean, boolean);
drop function if exists sys_computer_mark(uuid, text, text, boolean, boolean, text);
create or replace function sys_computer_mark(
  p_env uuid, p_state text, p_ref text, p_clear_ref boolean, p_forget_key boolean,
  p_isolation text default null
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update ai_environments e set
    state = coalesce(p_state, e.state),
    provider_ref = case when p_clear_ref then null else coalesce(p_ref, e.provider_ref) end,
    runner_id = case when p_clear_ref then null else e.runner_id end,
    isolation_level = coalesce(p_isolation, e.isolation_level),
    device_key_fpr = case when p_forget_key then null else e.device_key_fpr end,
    queued_at = case when coalesce(p_state, e.state) = 'queued' then coalesce(e.queued_at, now()) end,
    updated_at = now(), rev = e.rev + 1
  where e.id = p_env and e.provider <> 'local-host';
  if p_forget_key then
    perform pg_notify('cc_computer_changed', p_env::text);
  end if;
end $$;

-- 管理员解绑一台团队执行器时（AC8c）：它上面所有成员的电脑一起回收并立刻断开，下次用到时在别的执行器上新建
create or replace function sys_runner_computers_revoke(p_workspace uuid, p_runner uuid)
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
  n int := 0;
begin
  for r in
    update ai_environments e set
      state = 'removed',
      provider_ref = null,
      runner_id = null,
      device_key_fpr = null,
      queued_at = null,
      updated_at = now(),
      rev = e.rev + 1
    where e.workspace_id = p_workspace
      and e.provider = 'runner'
      and e.deleted_at is null
      and e.state <> 'removed'
      and e.runner_id = p_runner
    returning e.id
  loop
    n := n + 1;
    perform pg_notify('cc_computer_changed', r.id::text);
  end loop;
  return n;
end $$;

-- 团队执行器上的电脑经网关出网通道（/v1/computers/egress，AC8c）时核对：这台电脑属于该空间且绑在这台执行器上
create or replace function sys_runner_egress_ok(p_workspace uuid, p_runner uuid, p_env uuid)
returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from ai_environments e
    where e.id = p_env
      and e.workspace_id = p_workspace
      and e.provider = 'runner'
      and e.state <> 'removed'
      and e.deleted_at is null
      and e.runner_id = p_runner
  )
$$;

-- 设置 → 执行器（AC8c）：每台团队执行器上当前醒着的电脑台数（只回总数，不露成员信息）
create or replace function sys_runner_computer_counts(p_workspace uuid)
returns table (runner_id uuid, personal int, task int)
language sql stable security definer set search_path = public, pg_temp as $$
  select e.runner_id,
         count(*) filter (where e.kind = 'personal')::int as personal,
         count(*) filter (where e.kind = 'task')::int as task
  from ai_environments e
  where e.workspace_id = p_workspace
    and e.provider = 'runner'
    and e.deleted_at is null
    and e.state in ('starting', 'online', 'offline')
    and e.runner_id is not null
  group by 1
$$;

revoke all on function app_enter_computer(uuid, text) from public;
revoke all on function sys_computer_call_ok(uuid, uuid, uuid, bigint, text) from public;
grant execute on function app_enter_computer(uuid, text) to cc_app;
grant execute on function sys_computer_call_ok(uuid, uuid, uuid, bigint, text) to cc_app;
revoke all on function sys_computer_take_slot(text, int) from public;
grant execute on function sys_computer_take_slot(text, int) to cc_app;
revoke all on function sys_runner_computer_take_slot(text, double precision) from public;
grant execute on function sys_runner_computer_take_slot(text, double precision) to cc_app;
revoke all on function sys_computers_idle(text, int) from public;
grant execute on function sys_computers_idle(text, int) to cc_app;
revoke all on function sys_computers_lost(int) from public;
grant execute on function sys_computers_lost(int) to cc_app;
revoke all on function sys_computers_expired(int, int, int, int) from public;
grant execute on function sys_computers_expired(int, int, int, int) to cc_app;
revoke all on function sys_computers_expiring(int, int) from public;
grant execute on function sys_computers_expiring(int, int) to cc_app;
revoke all on function sys_computers_to_destroy() from public;
grant execute on function sys_computers_to_destroy() to cc_app;
revoke all on function sys_computer_mark(uuid, text, text, boolean, boolean, text) from public;
grant execute on function sys_computer_mark(uuid, text, text, boolean, boolean, text) to cc_app;
revoke all on function sys_runner_computers_revoke(uuid, uuid) from public;
grant execute on function sys_runner_computers_revoke(uuid, uuid) to cc_app;
revoke all on function sys_runner_egress_ok(uuid, uuid, uuid) from public;
grant execute on function sys_runner_egress_ok(uuid, uuid, uuid) to cc_app;
revoke all on function sys_runner_computer_counts(uuid) from public;
grant execute on function sys_runner_computer_counts(uuid) to cc_app;

-- 工作流的 AI 节点（AC6-3）：这个流程里在做的任务是谁的。任务只有负责人自己看得见，系统停任务、转补充说明前
-- 用它找到负责人，再以负责人的身份去做
create or replace function sys_flow_task(p_flow uuid)
returns table (task_id uuid, owner_user_id uuid, session_id uuid, node_run_id uuid)
language sql stable security definer set search_path = public, pg_temp as $$
  select t.id, t.owner_user_id, t.session_id, t.node_run_id from ai_tasks t
  where t.workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
    and t.workflow_instance_id = p_flow and t.status = 'active' and t.parent_task_id is null
    and t.deleted_at is null
$$;
revoke all on function sys_flow_task(uuid) from public;
grant execute on function sys_flow_task(uuid) to cc_app;

-- 两件合成一件做（docs/10 §17.13 第 29 条）：一件事名下的任务，连同它们拆出来的。任务只有负责人自己看得见，停它、
-- 交接它要先找到是谁的，再以负责人的身份去做。给单子编号就是这张单的，给任务编号就是那个任务的
create or replace function sys_merge_tasks(p_ticket uuid, p_task uuid)
returns table (task_id uuid, parent_id uuid, owner_user_id uuid, session_id uuid, status text, merging boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  with recursive tree as (
    select t.* from ai_tasks t
    where t.workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
      and t.deleted_at is null
      and case when p_ticket is null then t.id = p_task
        else t.work_item_id = p_ticket and t.parent_task_id is null end
    union all
    select c.* from ai_tasks c join tree p on c.parent_task_id = p.id and c.workspace_id = p.workspace_id
    where c.deleted_at is null
  )
  select t.id, t.parent_task_id, t.owner_user_id, t.session_id, t.status,
    t.status = 'active' and t.merge_into is not null
  from tree t order by t.created_at, t.id
$$;
revoke all on function sys_merge_tasks(uuid, uuid) from public;
grant execute on function sys_merge_tasks(uuid, uuid) to cc_app;

-- 合之前替停掉的任务把代码推上去（docs/10 §17.13 第 30 条）：只有正领着这份活的才能在那台电脑上跑，任务还开着、
-- 正要并走，它的负责人就是电脑的主人
create or replace function sys_computer_merge_ok(
  p_workspace uuid, p_env uuid, p_work_item uuid, p_token uuid
) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from work_items w
    join ai_tasks t on t.workspace_id = w.workspace_id
      and w.payload->'tasks' @> jsonb_build_array(jsonb_build_object('id', t.id))
    join ai_environments e on e.id = t.env_id and e.workspace_id = t.workspace_id
    where w.id = p_work_item and w.workspace_id = p_workspace and w.kind = 'ai_merge'
      and w.status = 'leased' and w.lease_token = p_token and w.lease_expires_at > now()
      and t.env_id = p_env and t.status = 'active' and t.merge_into is not null
      and e.state <> 'removed' and e.deleted_at is null and e.owner_user_id = t.owner_user_id
  )
$$;
revoke all on function sys_computer_merge_ok(uuid, uuid, uuid, uuid) from public;
grant execute on function sys_computer_merge_ok(uuid, uuid, uuid, uuid) to cc_app;

-- AI 起草的个人界面仅保留到期日；不向清理进程返回任何草稿内容。
create or replace function sys_purge_layout_drafts(p_days int)
returns void language sql security definer set search_path = public, pg_temp as $$
  delete from ui_layout_drafts where created_at < now() - make_interval(days => greatest(p_days, 1));
$$;
revoke all on function sys_purge_layout_drafts(int) from public;
grant execute on function sys_purge_layout_drafts(int) to cc_app;

-- 在服务器日志里搜过什么（06 §16.23.1 第 22 条）只增不改，和操作记录留一样久。不向清理进程返回任何内容。
create or replace function sys_purge_log_lookups(p_days int)
returns void language sql security definer set search_path = public, pg_temp as $$
  delete from log_lookups where created_at < now() - make_interval(days => greatest(p_days, 1));
$$;
revoke all on function sys_purge_log_lookups(int) from public;
grant execute on function sys_purge_log_lookups(int) to cc_app;

-- 本人的数据改之前是什么样（docs/10 §6.8）：过了能恢复的天数就删。不向清理进程返回任何内容。
create or replace function sys_purge_action_undos(p_days int)
returns void language sql security definer set search_path = public, pg_temp as $$
  delete from action_undos where created_at < now() - make_interval(days => greatest(p_days, 1));
$$;
revoke all on function sys_purge_action_undos(int) from public;
grant execute on function sys_purge_action_undos(int) to cc_app;

-- 那一次搜到的、给模型看过的文字（打过码）。会话只有主人自己读得到，能看原文的人不一定是主人；调用的一方先按
-- raw_viewers 查过权限（service/log-lookup-service.ts 的 lookupEntries，全仓库只有它用）
create or replace function app_log_lookup_result(p_lookup uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select e.record->'model'->0->'content'->0->>'text'
  from log_lookups l
  join ai_sessions s on s.workspace_id = l.workspace_id and s.id = l.session_id
  join ai_record_entries e on e.workspace_id = l.workspace_id and e.durable_session_id = s.durable_session_id
  where l.id = p_lookup and l.workspace_id = nullif(current_setting('app.current_workspace_id', true), '')::uuid
    and l.project_id = any(coalesce(nullif(current_setting('app.visible_project_ids', true), '')::uuid[], '{}'))
    and e.record->>'kind' = 'pi.tool-result'
    and e.record->'model'->0->'details'->'log_lookup'->>'id' = l.id::text
  limit 1
$$;
revoke all on function app_log_lookup_result(uuid) from public;
grant execute on function app_log_lookup_result(uuid) to cc_app;

-- 哪些对话有还没完的事、还在等的要看（docs/10 §17.13 第 8、10、20 条）。先关掉不用再看的：对话删了、人已经不在这个
-- 空间、太久没变化；在不在空间和 app_enter 查的一样。只答编号，里面的内容由调用的一方以那个人的身份读。
create or replace function sys_ai_opened_sessions(p_keep_days int)
returns table (workspace_id uuid, session_id uuid, user_id uuid)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  with gone as materialized (
    select s.id from ai_sessions s
    where s.id in (
        select session_id from ai_opened_items where closed_at is null
        union select session_id from commitments where status = 'waiting')
      and (s.deleted_at is not null or not exists (
        select 1 from workspace_members m
        where m.workspace_id = s.workspace_id and m.user_id = s.owner_user_id and m.status = 'active'
          and m.deleted_at is null and (m.expires_at is null or m.expires_at > now())))
  ), waits as (
    update commitments set status = 'cancelled', ended_at = now(), updated_at = now()
    where status = 'waiting' and session_id in (select id from gone)
  )
  update ai_opened_items set closed_at = now(), updated_at = now()
  where closed_at is null
    and (session_id in (select id from gone)
      or updated_at < now() - make_interval(days => greatest(p_keep_days, 1)));
  return query
    select s.workspace_id, s.id, s.owner_user_id from ai_sessions s
    where s.id in (
      select session_id from ai_opened_items where closed_at is null
      union select session_id from commitments where status = 'waiting');
end $$;
revoke all on function sys_ai_opened_sessions(int) from public;
grant execute on function sys_ai_opened_sessions(int) to cc_app;
