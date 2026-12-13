-- 原型用表：所有会话共用一套表，按 (session_id, id) 区分；行级隔离按 workspace_id。
drop schema if exists pd cascade;
create schema pd;
create table pd.sessions (
  session_id uuid primary key,
  workspace_id uuid not null,
  next_id bigint not null default 2,
  next_seq bigint not null default 1,
  -- 租约：同一会话同一时间只有一个进程能写；令牌每次换手加一，旧进程的提交因此失败
  lease_token bigint not null default 0,
  lease_owner text,
  lease_expires_at timestamptz,
  -- 有活要干的最早时间；空表示没有
  wake_at timestamptz
);
create index sessions_wake on pd.sessions (wake_at) where wake_at is not null;
create table pd.record_ids (
  workspace_id uuid not null, session_id uuid not null, id bigint not null,
  record_type text not null, primary key (session_id, id)
);
create table pd.conversations (
  workspace_id uuid not null, session_id uuid not null, id bigint not null,
  owner_conversation_id bigint, owner_task_id bigint, record json not null, primary key (session_id, id)
);
create table pd.entries (
  workspace_id uuid not null, session_id uuid not null, id bigint not null,
  conversation_id bigint not null, head bigint, commit_seq bigint not null, record json not null,
  primary key (session_id, id)
);
create index entries_conv on pd.entries (session_id, conversation_id, id desc);
create index entries_head on pd.entries (session_id, conversation_id, id desc) where head is not null;
create table pd.tasks (
  workspace_id uuid not null, session_id uuid not null, id bigint not null,
  conversation_id bigint not null, kind text not null, status text not null,
  abort_requested boolean not null, background boolean not null, record json not null,
  primary key (session_id, id)
);
create index tasks_status on pd.tasks (session_id, status, id);
create index tasks_conv on pd.tasks (session_id, conversation_id, id);
create table pd.submissions (
  workspace_id uuid not null, session_id uuid not null, id bigint not null,
  conversation_id bigint not null, request_id text, status text not null, record json not null,
  primary key (session_id, id)
);
create index submissions_request on pd.submissions (session_id, conversation_id, request_id);
create index submissions_status on pd.submissions (session_id, status, id);
create table pd.documents (
  workspace_id uuid not null, session_id uuid not null, id bigint not null,
  address text not null, scope text not null, kind text not null,
  created_at bigint not null, retired_at bigint, record json not null, primary key (session_id, id)
);
create index documents_address on pd.documents (session_id, address, created_at desc);
create index documents_scope on pd.documents (session_id, scope, id);
create table pd.document_revisions (
  workspace_id uuid not null, session_id uuid not null, document_id bigint not null, seq bigint not null,
  kind text not null, version int not null, content json not null, primary key (session_id, document_id, seq)
);
-- 别的进程（接口进程）给会话的输入和信号；会话的持有者取走处理
create table pd.inbox (
  id bigserial primary key, workspace_id uuid not null, session_id uuid not null, payload json not null
);
create index inbox_session on pd.inbox (session_id, id);

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'pd_app') then
    create role pd_app login nosuperuser nobypassrls;
  end if;
end $$;
alter role pd_app set idle_in_transaction_session_timeout = '1s';
grant usage on schema pd to pd_app;
grant select, insert, update, delete on all tables in schema pd to pd_app;
grant usage on all sequences in schema pd to pd_app;
do $$ declare t text; begin
  foreach t in array array['sessions','record_ids','conversations','entries','tasks','submissions','documents','document_revisions','inbox'] loop
    execute format('alter table pd.%I enable row level security', t);
    execute format('create policy tenant on pd.%I using (workspace_id = current_setting(''app.workspace_id'', true)::uuid)', t);
  end loop;
end $$;

-- 认领一个到点且没人持有的会话（跨空间，所以是 security definer）
create function pd.claim(p_owner text, p_ms int) returns table (session_id uuid, workspace_id uuid, lease_token bigint)
language sql security definer set search_path = pg_catalog, pd as $$
  update pd.sessions s set lease_token = s.lease_token + 1, lease_owner = p_owner,
    lease_expires_at = clock_timestamp() + p_ms * interval '1 ms'
  where s.session_id = (
    select c.session_id from pd.sessions c
    where c.wake_at <= clock_timestamp() and (c.lease_expires_at is null or c.lease_expires_at < clock_timestamp())
    order by c.wake_at for update skip locked limit 1)
  returning s.session_id, s.workspace_id, s.lease_token
$$;

-- 外部世界的模拟：出口真正执行过的副作用，故意不加唯一约束，重复执行会留下两行
create table pd.effects (
  id bigserial primary key, at timestamptz not null default clock_timestamp(),
  session_id uuid not null, call_key text not null, tool text not null, worker text not null,
  stale boolean not null -- 执行时这个进程已经丢了租约
);
create view pd.session_tokens as select session_id, lease_token from pd.sessions;
-- 出口的至多一次认领：不可逆的调用在执行前先占住，且持有者的令牌必须仍有效
create table pd.outlet_claims (session_id uuid not null, call_key text not null, primary key (session_id, call_key));
create function pd.outlet_claim(p_session uuid, p_token bigint, p_call text, p_once boolean) returns boolean
language plpgsql security definer set search_path = pg_catalog, pd as $$
begin
  perform 1 from pd.sessions s where s.session_id = p_session and s.lease_token = p_token for share;
  if not found then return false; end if;
  if not p_once then return true; end if;
  insert into pd.outlet_claims values (p_session, p_call) on conflict do nothing;
  return found;
end $$;
grant insert, select on pd.effects to pd_app;
grant select on pd.session_tokens to pd_app;
grant usage on sequence pd.effects_id_seq to pd_app;
