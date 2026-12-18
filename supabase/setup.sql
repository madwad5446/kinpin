-- Kinpin: Supabase setup
-- Paste this whole file into Supabase > SQL Editor > New query, then press Run.
-- Safe to run more than once. Everything lives in its own "kinpin" schema, so it can
-- share a project with other apps (it shares Homeroll's) without touching their tables.

create schema if not exists kinpin;
set search_path = kinpin, public, extensions;

create extension if not exists pgcrypto with schema extensions;

-- ---------- Tables ----------

create table if not exists kinpin.circles (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  speed_limit_mph int not null default 80 check (speed_limit_mph between 20 and 150),
  tz text not null default 'America/Chicago',
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now()
);

create table if not exists kinpin.members (
  id uuid primary key default gen_random_uuid(),
  circle_id uuid not null references kinpin.circles(id) on delete cascade,
  user_id uuid not null,
  name text not null check (char_length(name) between 1 and 40),
  color text not null default '#2E86AB',
  role text not null default 'member' check (role in ('head','member')),   -- head = Head of Household
  paused boolean not null default false,
  pause_locked boolean not null default false,   -- a Head turned off pausing for this person
  can_invite boolean not null default false,
  can_remove boolean not null default false,
  can_places boolean not null default false,     -- places and curfews
  can_settings boolean not null default false,   -- circle name, speed limit
  can_visibility boolean not null default false, -- who can see who
  can_history boolean not null default false,    -- see other people's trails
  created_at timestamptz not null default now(),
  unique (circle_id, user_id)
);

create table if not exists kinpin.invites (
  id uuid primary key default gen_random_uuid(),
  circle_id uuid not null references kinpin.circles(id) on delete cascade,
  code text not null unique,
  role text not null default 'member' check (role in ('head','member')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  used_at timestamptz,
  used_by uuid
);

-- A phone that reports location. Only a hash of its key is kept.
create table if not exists kinpin.devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  key_hash text not null unique,
  platform text not null default 'web',
  created_at timestamptz not null default now(),
  last_seen timestamptz
);

-- Latest spot for each member.
create table if not exists kinpin.positions (
  member_id uuid primary key references kinpin.members(id) on delete cascade,
  circle_id uuid not null references kinpin.circles(id) on delete cascade,
  lat double precision not null,
  lng double precision not null,
  accuracy real,
  speed real,                 -- meters per second
  heading real,
  battery smallint,
  charging boolean,
  place_id uuid,
  updated_at timestamptz not null default now(),
  hist_at timestamptz,
  hist_lat double precision,
  hist_lng double precision
);

-- Breadcrumb trail, kept 7 days.
create table if not exists kinpin.history (
  id bigserial primary key,
  member_id uuid not null references kinpin.members(id) on delete cascade,
  circle_id uuid not null references kinpin.circles(id) on delete cascade,
  lat double precision not null,
  lng double precision not null,
  speed real,
  recorded_at timestamptz not null default now()
);
create index if not exists history_member_time on kinpin.history(member_id, recorded_at);

create table if not exists kinpin.places (
  id uuid primary key default gen_random_uuid(),
  circle_id uuid not null references kinpin.circles(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  icon text not null default '📍',
  lat double precision not null,
  lng double precision not null,
  radius_m int not null default 150 check (radius_m between 50 and 2000),
  created_at timestamptz not null default now()
);

-- Who is inside which place right now (for arrive / leave alerts).
create table if not exists kinpin.member_places (
  member_id uuid not null references kinpin.members(id) on delete cascade,
  place_id uuid not null references kinpin.places(id) on delete cascade,
  inside boolean not null,
  since timestamptz not null default now(),
  primary key (member_id, place_id)
);

-- "Be at <place> by <time>" rules.
create table if not exists kinpin.curfews (
  id uuid primary key default gen_random_uuid(),
  circle_id uuid not null references kinpin.circles(id) on delete cascade,
  member_id uuid not null references kinpin.members(id) on delete cascade,
  place_id uuid not null references kinpin.places(id) on delete cascade,
  at_time time not null,
  days smallint[] not null default '{0,1,2,3,4,5,6}',  -- 0 = Sunday
  active boolean not null default true,
  last_checked date,
  created_at timestamptz not null default now()
);

create table if not exists kinpin.alerts (
  id bigserial primary key,
  circle_id uuid not null references kinpin.circles(id) on delete cascade,
  member_id uuid references kinpin.members(id) on delete cascade,
  kind text not null check (kind in ('arrive','leave','speed','crash','sos','checkin','ok','curfew','battery')),
  message text not null,
  lat double precision,
  lng double precision,
  created_at timestamptz not null default now()
);
create index if not exists alerts_circle_id on kinpin.alerts(circle_id, id);

-- "viewer cannot see target" rules. Heads always see everyone.
create table if not exists kinpin.hidden_from (
  circle_id uuid not null references kinpin.circles(id) on delete cascade,
  viewer_id uuid not null references kinpin.members(id) on delete cascade,
  target_id uuid not null references kinpin.members(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (viewer_id, target_id),
  check (viewer_id <> target_id)
);

-- Upgrades from the first version (admin -> Head of Household, new permission columns)
alter table kinpin.members add column if not exists pause_locked boolean not null default false;
alter table kinpin.members add column if not exists can_invite boolean not null default false;
alter table kinpin.members add column if not exists can_remove boolean not null default false;
alter table kinpin.members add column if not exists can_places boolean not null default false;
alter table kinpin.members add column if not exists can_settings boolean not null default false;
alter table kinpin.members add column if not exists can_visibility boolean not null default false;
alter table kinpin.members add column if not exists can_history boolean not null default false;
do $$
begin
  alter table kinpin.members drop constraint if exists members_role_check;
  update kinpin.members set role = 'head' where role = 'admin';
  alter table kinpin.members add constraint members_role_check check (role in ('head','member'));
  alter table kinpin.invites drop constraint if exists invites_role_check;
  update kinpin.invites set role = 'head' where role = 'admin';
  alter table kinpin.invites add constraint invites_role_check check (role in ('head','member'));
end $$;

create table if not exists kinpin.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid(),
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

-- Server-only settings (push keys, notify secret). No app user can read it.
create table if not exists kinpin.app_secrets (
  name text primary key,
  value jsonb not null
);

-- ---------- Table access ----------
grant usage on schema kinpin to anon, authenticated, service_role;
grant select on kinpin.circles, kinpin.members, kinpin.positions, kinpin.history,
  kinpin.places, kinpin.curfews, kinpin.alerts, kinpin.member_places to authenticated;
grant update on kinpin.circles to authenticated;
grant update, delete on kinpin.members to authenticated;
grant insert, update, delete on kinpin.places, kinpin.curfews to authenticated;
grant select, insert, delete on kinpin.push_subscriptions to authenticated;
grant select, insert, delete on kinpin.hidden_from to authenticated;
revoke all on kinpin.invites, kinpin.devices, kinpin.app_secrets from anon, authenticated;
grant all on all tables in schema kinpin to service_role;
grant usage, select on all sequences in schema kinpin to service_role;

-- ---------- Helpers ----------

create or replace function kinpin.is_member(cid uuid) returns boolean
language sql stable security definer set search_path = kinpin as $$
  select exists (select 1 from members where circle_id = cid and user_id = auth.uid());
$$;

create or replace function kinpin.is_head(cid uuid) returns boolean
language sql stable security definer set search_path = kinpin as $$
  select exists (select 1 from members where circle_id = cid and user_id = auth.uid() and role = 'head');
$$;
create or replace function kinpin.is_admin(cid uuid) returns boolean
language sql stable security definer set search_path = kinpin as $$ select is_head(cid); $$;

-- Heads have every permission; others only what a Head gave them.
create or replace function kinpin.has_perm(cid uuid, perm text) returns boolean
language sql stable security definer set search_path = kinpin as $$
  select exists (select 1 from members m where m.circle_id = cid and m.user_id = auth.uid() and (
    m.role = 'head' or case perm
      when 'invite' then m.can_invite when 'remove' then m.can_remove when 'places' then m.can_places
      when 'settings' then m.can_settings when 'visibility' then m.can_visibility when 'history' then m.can_history
      else false end));
$$;

-- Can the signed-in person see this member's location? (always yourself; Heads see everyone)
create or replace function kinpin.can_see(target uuid) returns boolean
language sql stable security definer set search_path = kinpin as $$
  select exists (select 1 from members t join members v on v.circle_id = t.circle_id and v.user_id = auth.uid()
    where t.id = target and (v.id = t.id or v.role = 'head'
      or not exists (select 1 from hidden_from h where h.viewer_id = v.id and h.target_id = t.id)));
$$;

-- Trails need the "See trails" permission as well.
create or replace function kinpin.can_see_trail(target uuid) returns boolean
language sql stable security definer set search_path = kinpin as $$
  select exists (select 1 from members t join members v on v.circle_id = t.circle_id and v.user_id = auth.uid()
    where t.id = target and (v.id = t.id or v.role = 'head'
      or (v.can_history and not exists (select 1 from hidden_from h where h.viewer_id = v.id and h.target_id = t.id))));
$$;

create or replace function kinpin.dist_m(lat1 double precision, lng1 double precision,
                                         lat2 double precision, lng2 double precision)
returns double precision language sql immutable as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)));
$$;

create or replace function kinpin.device_user(p_key text) returns uuid
language sql stable security definer set search_path = kinpin, extensions as $$
  select user_id from devices where key_hash = encode(digest(coalesce(p_key, ''), 'sha256'), 'hex');
$$;
revoke all on function kinpin.device_user(text) from public, anon, authenticated;

-- ---------- Row level security ----------

alter table kinpin.circles enable row level security;
alter table kinpin.members enable row level security;
alter table kinpin.invites enable row level security;
alter table kinpin.devices enable row level security;
alter table kinpin.positions enable row level security;
alter table kinpin.history enable row level security;
alter table kinpin.places enable row level security;
alter table kinpin.member_places enable row level security;
alter table kinpin.curfews enable row level security;
alter table kinpin.alerts enable row level security;
alter table kinpin.push_subscriptions enable row level security;
alter table kinpin.hidden_from enable row level security;
alter table kinpin.app_secrets enable row level security;

drop policy if exists c_select on kinpin.circles;
drop policy if exists c_update on kinpin.circles;
create policy c_select on kinpin.circles for select using (is_member(id));
create policy c_update on kinpin.circles for update using (has_perm(id, 'settings')) with check (has_perm(id, 'settings'));

drop policy if exists m_select on kinpin.members;
drop policy if exists m_update on kinpin.members;
drop policy if exists m_delete on kinpin.members;
create policy m_select on kinpin.members for select using (is_member(circle_id));
-- you can edit your own name, color and pause; Heads can edit anyone (checked again in members_guard)
create policy m_update on kinpin.members for update
  using (user_id = auth.uid() or is_head(circle_id))
  with check (user_id = auth.uid() or is_head(circle_id));
-- removing people needs the permission; only Heads can remove a Head
create policy m_delete on kinpin.members for delete
  using (has_perm(circle_id, 'remove') and user_id <> auth.uid() and (role <> 'head' or is_head(circle_id)));

drop policy if exists p_select on kinpin.positions;
create policy p_select on kinpin.positions for select using (can_see(member_id));
drop policy if exists h_select on kinpin.history;
create policy h_select on kinpin.history for select using (can_see_trail(member_id));
drop policy if exists a_select on kinpin.alerts;
-- SOS and crash alerts always reach everyone in the circle, for safety
create policy a_select on kinpin.alerts for select using (is_member(circle_id)
  and (member_id is null or kind in ('sos','crash') or can_see(member_id)));

drop policy if exists mp_select on kinpin.member_places;
create policy mp_select on kinpin.member_places for select using (can_see(member_id));

drop policy if exists pl_select on kinpin.places;
drop policy if exists pl_write on kinpin.places;
create policy pl_select on kinpin.places for select using (is_member(circle_id));
create policy pl_write on kinpin.places for all using (has_perm(circle_id, 'places')) with check (has_perm(circle_id, 'places'));

drop policy if exists cf_select on kinpin.curfews;
drop policy if exists cf_write on kinpin.curfews;
create policy cf_select on kinpin.curfews for select using (is_member(circle_id));
create policy cf_write on kinpin.curfews for all using (has_perm(circle_id, 'places')) with check (has_perm(circle_id, 'places'));

drop policy if exists hf_select on kinpin.hidden_from;
drop policy if exists hf_insert on kinpin.hidden_from;
drop policy if exists hf_delete on kinpin.hidden_from;
create policy hf_select on kinpin.hidden_from for select using (is_member(circle_id));
create policy hf_insert on kinpin.hidden_from for insert with check (has_perm(circle_id, 'visibility'));
create policy hf_delete on kinpin.hidden_from for delete using (has_perm(circle_id, 'visibility'));

drop policy if exists ps_own on kinpin.push_subscriptions;
create policy ps_own on kinpin.push_subscriptions for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Only Heads change roles, permissions and pause locks. Locked members cannot pause.
create or replace function kinpin.members_guard() returns trigger
language plpgsql security definer set search_path = kinpin as $$
declare head boolean;
begin
  if new.circle_id <> old.circle_id or new.user_id <> old.user_id then
    raise exception 'Not allowed';
  end if;
  if auth.uid() is null then return new; end if;   -- server / SQL editor
  head := is_head(old.circle_id);
  if not head then
    if (new.role, new.pause_locked, new.can_invite, new.can_remove, new.can_places,
        new.can_settings, new.can_visibility, new.can_history)
       is distinct from (old.role, old.pause_locked, old.can_invite, old.can_remove, old.can_places,
        old.can_settings, old.can_visibility, old.can_history) then
      raise exception 'Only a Head of Household can change roles and permissions';
    end if;
    if old.user_id <> auth.uid() then raise exception 'Not allowed'; end if;
    if new.paused and not old.paused and old.pause_locked then
      raise exception 'Your Head of Household has turned off pausing for you';
    end if;
  elsif old.user_id <> auth.uid() and new.paused and not old.paused then
    raise exception 'Only they can pause their own location';
  end if;
  if new.pause_locked and new.paused then new.paused := false; end if;
  if old.role = 'head' and new.role <> 'head'
     and (select count(*) from members where circle_id = old.circle_id and role = 'head') = 1 then
    raise exception 'A circle needs at least one Head of Household';
  end if;
  return new;
end $$;
drop trigger if exists members_guard_trg on kinpin.members;
create trigger members_guard_trg before update on kinpin.members
  for each row execute function kinpin.members_guard();

-- Curfews and places must point at things in the same circle.
create or replace function kinpin.curfews_guard() returns trigger
language plpgsql security definer set search_path = kinpin as $$
begin
  if not exists (select 1 from members where id = new.member_id and circle_id = new.circle_id)
     or not exists (select 1 from places where id = new.place_id and circle_id = new.circle_id) then
    raise exception 'Person and place must be in this circle';
  end if;
  return new;
end $$;
drop trigger if exists curfews_guard_trg on kinpin.curfews;
create trigger curfews_guard_trg before insert or update on kinpin.curfews
  for each row execute function kinpin.curfews_guard();

-- Hide rules must name two people in the same circle.
create or replace function kinpin.hidden_guard() returns trigger
language plpgsql security definer set search_path = kinpin as $$
begin
  if not exists (select 1 from members where id = new.viewer_id and circle_id = new.circle_id)
     or not exists (select 1 from members where id = new.target_id and circle_id = new.circle_id) then
    raise exception 'Both people must be in this circle';
  end if;
  return new;
end $$;
drop trigger if exists hidden_guard_trg on kinpin.hidden_from;
create trigger hidden_guard_trg before insert on kinpin.hidden_from
  for each row execute function kinpin.hidden_guard();

-- ---------- Circle and invite functions ----------

create or replace function kinpin.create_circle(p_name text, p_member_name text, p_color text, p_tz text)
returns uuid language plpgsql security definer set search_path = kinpin as $$
declare cid uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  insert into circles(name, created_by, tz)
    values (trim(p_name), auth.uid(), coalesce(nullif(p_tz, ''), 'America/Chicago'))
    returning id into cid;
  insert into members(circle_id, user_id, name, color, role)
    values (cid, auth.uid(), trim(p_member_name), coalesce(p_color, '#2E86AB'), 'head');
  return cid;
end $$;

create or replace function kinpin.create_invite(p_circle uuid, p_role text)
returns text language plpgsql security definer set search_path = kinpin as $$
declare c text; tries int := 0;
begin
  if not has_perm(p_circle, 'invite') then raise exception 'You do not have permission to invite people'; end if;
  if p_role not in ('head','member') then raise exception 'Bad role'; end if;
  if p_role = 'head' and not is_head(p_circle) then raise exception 'Only a Head of Household can invite another Head'; end if;
  delete from invites where created_at < now() - interval '7 days';
  loop
    c := lpad((floor(random() * 1000000))::int::text, 6, '0');
    begin
      insert into invites(circle_id, code, role, created_by) values (p_circle, c, p_role, auth.uid());
      return c;
    exception when unique_violation then
      tries := tries + 1;
      if tries > 20 then raise exception 'Could not make a code, try again'; end if;
    end;
  end loop;
end $$;

create or replace function kinpin.preview_invite(p_code text)
returns json language plpgsql security definer set search_path = kinpin as $$
declare inv invites; c circles;
begin
  select * into inv from invites where code = trim(p_code) and used_at is null
    and created_at > now() - interval '7 days';
  if not found then raise exception 'That code is not valid, expired or was already used'; end if;
  select * into c from circles where id = inv.circle_id;
  return json_build_object('circle_id', c.id, 'circle_name', c.name, 'role', inv.role,
    'already_member', exists(select 1 from members where circle_id = c.id and user_id = auth.uid()));
end $$;

create or replace function kinpin.redeem_invite(p_code text, p_name text, p_color text)
returns uuid language plpgsql security definer set search_path = kinpin as $$
declare inv invites; mine members;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  select * into inv from invites where code = trim(p_code) and used_at is null
    and created_at > now() - interval '7 days' for update;
  if not found then raise exception 'That code is not valid, expired or was already used'; end if;
  select * into mine from members where circle_id = inv.circle_id and user_id = auth.uid();
  if found then
    if inv.role = 'head' and mine.role <> 'head' then
      update members set role = 'head' where id = mine.id;
    end if;
  else
    if coalesce(trim(p_name), '') = '' then raise exception 'Enter your name'; end if;
    insert into members(circle_id, user_id, name, color, role)
      values (inv.circle_id, auth.uid(), trim(p_name), coalesce(p_color, '#2E86AB'), inv.role);
  end if;
  update invites set used_at = now(), used_by = auth.uid() where id = inv.id;
  return inv.circle_id;
end $$;

create or replace function kinpin.leave_circle(p_circle uuid)
returns void language plpgsql security definer set search_path = kinpin as $$
declare me members;
begin
  select * into me from members where circle_id = p_circle and user_id = auth.uid();
  if not found then return; end if;
  if (select count(*) from members where circle_id = p_circle) = 1 then
    delete from circles where id = p_circle;
    return;
  end if;
  if me.role = 'head' and (select count(*) from members where circle_id = p_circle and role = 'head') = 1 then
    raise exception 'Make someone else a Head of Household before you leave';
  end if;
  delete from members where id = me.id;
end $$;

-- A phone asks for its reporting key once. Only the hash is stored.
create or replace function kinpin.register_device(p_platform text)
returns text language plpgsql security definer set search_path = kinpin, extensions as $$
declare k text;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  k := encode(gen_random_bytes(24), 'hex');
  insert into devices(user_id, key_hash, platform)
    values (auth.uid(), encode(digest(k, 'sha256'), 'hex'), left(coalesce(p_platform, 'web'), 20));
  return k;
end $$;

-- ---------- Alerts ----------

create or replace function kinpin.add_alert(p_circle uuid, p_member uuid, p_kind text, p_msg text,
                                            p_lat double precision, p_lng double precision)
returns void language plpgsql security definer set search_path = kinpin as $$
begin
  insert into alerts(circle_id, member_id, kind, message, lat, lng)
    values (p_circle, p_member, p_kind, p_msg, p_lat, p_lng);
end $$;
revoke all on function kinpin.add_alert(uuid, uuid, text, text, double precision, double precision)
  from public, anon, authenticated;

-- Called by phones (Android in the background, iPhone while open) with their device key.
create or replace function kinpin.report_location(
  p_key text, p_lat double precision, p_lng double precision, p_accuracy real,
  p_speed real, p_heading real, p_battery smallint, p_charging boolean, p_at timestamptz)
returns json language plpgsql security definer set search_path = kinpin as $$
declare
  uid uuid; m record; prev positions; c circles; pl record; st member_places;
  at timestamptz; spd real; dt double precision; d double precision; inside_now boolean;
  cur_place uuid; mph double precision; n_alerts int := 0; fresh boolean; do_hist boolean;
begin
  uid := device_user(p_key);
  if uid is null then raise exception 'Unknown device'; end if;
  if p_lat is null or p_lng is null or abs(p_lat) > 90 or abs(p_lng) > 180 then
    raise exception 'Bad location';
  end if;
  at := least(coalesce(p_at, now()), now());
  update devices set last_seen = now() where key_hash = encode(extensions.digest(p_key, 'sha256'), 'hex');

  for m in select * from members where user_id = uid loop
    select * into c from circles where id = m.circle_id;
    select * into prev from positions where member_id = m.id;
    fresh := prev.member_id is null or at >= prev.updated_at;

    if m.paused then
      -- sharing paused: keep battery fresh only
      if prev.member_id is not null then
        update positions set battery = coalesce(p_battery, battery), charging = coalesce(p_charging, charging)
          where member_id = m.id;
      end if;
      continue;
    end if;

    -- speed: phone's own value, or worked out from the last spot
    spd := p_speed;
    if spd is null and prev.member_id is not null and fresh then
      dt := extract(epoch from at - prev.updated_at);
      if dt between 5 and 300 then spd := dist_m(prev.lat, prev.lng, p_lat, p_lng) / dt; end if;
    end if;

    -- breadcrumb trail: every 60 s or 30 m of movement
    do_hist := prev.member_id is null or prev.hist_at is null or not fresh
       or at - prev.hist_at >= interval '60 seconds'
       or coalesce(dist_m(prev.hist_lat, prev.hist_lng, p_lat, p_lng), 1e9) >= 30;
    if do_hist then
      insert into history(member_id, circle_id, lat, lng, speed, recorded_at)
        values (m.id, m.circle_id, p_lat, p_lng, spd, at);
    end if;
    if not fresh then continue; end if;

    -- places: arrive / leave (ignore poor fixes)
    cur_place := null;
    for pl in select * from places where circle_id = m.circle_id loop
      d := dist_m(pl.lat, pl.lng, p_lat, p_lng);
      if d <= pl.radius_m then cur_place := pl.id; end if;
      if coalesce(p_accuracy, 0) > 200 then continue; end if;
      select * into st from member_places where member_id = m.id and place_id = pl.id;
      if st.member_id is null then
        insert into member_places(member_id, place_id, inside) values (m.id, pl.id, d <= pl.radius_m);
      else
        inside_now := case when st.inside then d <= pl.radius_m + greatest(50, coalesce(p_accuracy, 0))
                           else d <= pl.radius_m end;
        if inside_now <> st.inside then
          update member_places set inside = inside_now, since = at where member_id = m.id and place_id = pl.id;
          perform add_alert(m.circle_id, m.id, case when inside_now then 'arrive' else 'leave' end,
            m.name || case when inside_now then ' arrived at ' else ' left ' end || pl.name, p_lat, p_lng);
          n_alerts := n_alerts + 1;
        end if;
      end if;
    end loop;

    -- speed alert, at most every 20 minutes
    if spd is not null and coalesce(p_accuracy, 0) <= 100 then
      mph := spd * 2.23694;
      if mph > c.speed_limit_mph and mph < 200 and not exists (
           select 1 from alerts where member_id = m.id and kind = 'speed'
             and created_at > now() - interval '20 minutes') then
        perform add_alert(m.circle_id, m.id, 'speed',
          m.name || ' is going ' || round(mph) || ' mph (limit ' || c.speed_limit_mph || ')', p_lat, p_lng);
        n_alerts := n_alerts + 1;
      end if;
    end if;

    -- low battery, once each time it drops under 15%
    if p_battery is not null and p_battery < 15 and not coalesce(p_charging, false)
       and prev.member_id is not null and coalesce(prev.battery, 100) >= 15 then
      perform add_alert(m.circle_id, m.id, 'battery', m.name || '''s phone battery is at ' || p_battery || '%',
        p_lat, p_lng);
      n_alerts := n_alerts + 1;
    end if;

    insert into positions(member_id, circle_id, lat, lng, accuracy, speed, heading, battery, charging,
                          place_id, updated_at, hist_at, hist_lat, hist_lng)
      values (m.id, m.circle_id, p_lat, p_lng, p_accuracy, spd, p_heading, p_battery, p_charging,
              cur_place, at, at, p_lat, p_lng)
    on conflict (member_id) do update set
      lat = excluded.lat, lng = excluded.lng, accuracy = excluded.accuracy, speed = excluded.speed,
      heading = excluded.heading, battery = coalesce(excluded.battery, positions.battery),
      charging = coalesce(excluded.charging, positions.charging), place_id = excluded.place_id,
      updated_at = excluded.updated_at,
      hist_at = case when do_hist then excluded.updated_at else positions.hist_at end,
      hist_lat = case when do_hist then excluded.lat else positions.hist_lat end,
      hist_lng = case when do_hist then excluded.lng else positions.hist_lng end;
  end loop;

  -- tidy up old trail now and then
  if random() < 0.01 then delete from history where recorded_at < now() - interval '7 days'; end if;
  return json_build_object('ok', true, 'alerts', n_alerts);
end $$;

-- SOS, crash, check-in and "I'm OK" from a phone.
create or replace function kinpin.raise_alert(p_key text, p_kind text, p_lat double precision, p_lng double precision)
returns int language plpgsql security definer set search_path = kinpin as $$
declare uid uuid; m members; n int := 0; msg text; plname text;
begin
  uid := device_user(p_key);
  if uid is null then raise exception 'Unknown device'; end if;
  if p_kind not in ('sos','crash','checkin','ok') then raise exception 'Bad alert type'; end if;
  if exists (select 1 from alerts a join members mm on mm.id = a.member_id
             where mm.user_id = uid and a.kind = p_kind and a.created_at > now() - interval '15 seconds') then
    return 0;  -- double tap
  end if;
  for m in select * from members where user_id = uid loop
    plname := null;
    if p_lat is not null then
      select p.name into plname from places p where p.circle_id = m.circle_id
        and dist_m(p.lat, p.lng, p_lat, p_lng) <= p.radius_m order by dist_m(p.lat, p.lng, p_lat, p_lng) limit 1;
    end if;
    msg := case p_kind
      when 'sos' then '🆘 ' || m.name || ' needs help!'
      when 'crash' then '🚨 Possible crash: ' || m.name || ' did not answer "Are you OK?"'
      when 'checkin' then m.name || ' checked in' || coalesce(' at ' || plname, '')
      else m.name || ' says they are OK' end;
    perform add_alert(m.circle_id, m.id, p_kind, msg, p_lat, p_lng);
    n := n + 1;
  end loop;
  return n;
end $$;

-- New alerts for the circles a phone belongs to (Android polls this for notifications).
-- Pass 0 the first time: you get back the newest id and no alerts.
create or replace function kinpin.device_alerts(p_key text, p_after bigint)
returns json language plpgsql security definer set search_path = kinpin as $$
declare uid uuid; last_id bigint;
begin
  uid := device_user(p_key);
  if uid is null then raise exception 'Unknown device'; end if;
  select coalesce(max(a.id), 0) into last_id from alerts a
    where a.circle_id in (select circle_id from members where user_id = uid);
  if coalesce(p_after, 0) <= 0 then
    return json_build_object('last_id', last_id, 'alerts', '[]'::json);
  end if;
  return json_build_object('last_id', greatest(last_id, p_after), 'alerts', coalesce((
    select json_agg(x order by x.id) from (
      select a.id, a.kind, a.message, a.lat, a.lng, a.created_at, c.name as circle
      from alerts a join circles c on c.id = a.circle_id
      join members vm on vm.circle_id = a.circle_id and vm.user_id = uid
      left join members am on am.id = a.member_id
      where a.id > p_after and a.created_at > now() - interval '1 hour'
        and (am.user_id is null or am.user_id <> uid)
        and (a.member_id is null or a.kind in ('sos','crash') or vm.role = 'head'
             or not exists (select 1 from hidden_from h where h.viewer_id = vm.id and h.target_id = a.member_id))
      order by a.id limit 20) x), '[]'::json));
end $$;

-- ---------- Curfews (checked every 5 minutes) ----------

create or replace function kinpin.check_curfews() returns int
language plpgsql security definer set search_path = kinpin as $$
declare r record; lt timestamp; n int := 0; ago int;
begin
  for r in
    select cf.*, c.tz, m.name as who, p.name as place, p.lat as plat, p.lng as plng,
           pos.updated_at as seen, pos.lat as mlat, pos.lng as mlng, coalesce(mp.inside, false) as inside
    from curfews cf
    join circles c on c.id = cf.circle_id
    join members m on m.id = cf.member_id
    join places p on p.id = cf.place_id
    left join positions pos on pos.member_id = cf.member_id
    left join member_places mp on mp.member_id = cf.member_id and mp.place_id = cf.place_id
    where cf.active
  loop
    lt := now() at time zone r.tz;
    if extract(dow from lt)::smallint = any(r.days)
       and lt::time >= r.at_time and lt::time < r.at_time + interval '30 minutes'
       and r.last_checked is distinct from lt::date then
      update curfews set last_checked = lt::date where id = r.id;
      if not r.inside then
        ago := extract(epoch from now() - coalesce(r.seen, now() - interval '1 day')) / 60;
        perform add_alert(r.circle_id, r.member_id, 'curfew',
          '⏰ ' || r.who || ' is not at ' || r.place || ' for the ' || to_char(r.at_time, 'FMHH12:MI AM') || ' curfew'
          || case when ago > 30 then ' (last seen ' || ago || ' min ago)' else '' end, r.mlat, r.mlng);
        n := n + 1;
      end if;
    end if;
  end loop;
  return n;
end $$;
revoke all on function kinpin.check_curfews() from public, anon, authenticated;

-- ---------- Function access ----------
revoke all on function kinpin.create_circle(text, text, text, text) from public, anon;
revoke all on function kinpin.create_invite(uuid, text) from public, anon;
revoke all on function kinpin.preview_invite(text) from public, anon;
revoke all on function kinpin.redeem_invite(text, text, text) from public, anon;
revoke all on function kinpin.leave_circle(uuid) from public, anon;
revoke all on function kinpin.register_device(text) from public, anon;
grant execute on function kinpin.create_circle(text, text, text, text) to authenticated;
grant execute on function kinpin.create_invite(uuid, text) to authenticated;
grant execute on function kinpin.preview_invite(text) to authenticated;
grant execute on function kinpin.redeem_invite(text, text, text) to authenticated;
grant execute on function kinpin.leave_circle(uuid) to authenticated;
grant execute on function kinpin.register_device(text) to authenticated;
-- phones call these with their device key, signed in or not
grant execute on function kinpin.report_location(text, double precision, double precision, real, real, real, smallint, boolean, timestamptz) to anon, authenticated;
grant execute on function kinpin.raise_alert(text, text, double precision, double precision) to anon, authenticated;
grant execute on function kinpin.device_alerts(text, bigint) to anon, authenticated;

-- ---------- Live updates ----------
do $$
declare t text;
begin
  foreach t in array array['positions','alerts','members','places'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'kinpin' and tablename = t) then
      execute format('alter publication supabase_realtime add table kinpin.%I', t);
    end if;
  end loop;
exception when others then
  raise notice 'Live updates not set up: %', sqlerrm;
end $$;

-- ---------- Every-5-minute curfew check ----------
do $$
begin
  create extension if not exists pg_cron;
  perform cron.unschedule(jobid) from cron.job where jobname = 'kinpin-curfews';
  perform cron.schedule('kinpin-curfews', '*/5 * * * *', 'select kinpin.check_curfews()');
exception when others then
  raise notice 'Curfew schedule not set up (turn on pg_cron under Database > Extensions, then run again): %', sqlerrm;
end $$;

-- ---------- Push notifications to iPhones (needs the notify Edge Function) ----------
-- Each new alert pings the notify function, which sends it to everyone else in the circle.
insert into kinpin.app_secrets(name, value)
  values ('notify', json_build_object('secret', encode(extensions.gen_random_bytes(24), 'hex'))::jsonb)
  on conflict (name) do nothing;

create or replace function kinpin.alerts_notify() returns trigger
language plpgsql security definer set search_path = kinpin as $$
declare s jsonb;
begin
  select value into s from app_secrets where name = 'notify';
  if s ->> 'url' is null then return new; end if;
  perform net.http_post(
    url := s ->> 'url',
    body := jsonb_build_object('alert_id', new.id),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-kinpin-secret', s ->> 'secret'));
  return new;
exception when others then
  return new;  -- never let a push problem block an alert
end $$;
drop trigger if exists alerts_notify_trg on kinpin.alerts;
create trigger alerts_notify_trg after insert on kinpin.alerts
  for each row execute function kinpin.alerts_notify();

do $$
begin
  create extension if not exists pg_net;
exception when others then
  raise notice 'pg_net not available, iPhone push is off: %', sqlerrm;
end $$;

-- The notify function's address. Replace PROJECT_REF if it is still a placeholder.
update kinpin.app_secrets
  set value = value || jsonb_build_object('url', 'https://vjtgmkhodzknlratxqeh.supabase.co/functions/v1/kinpin-notify')
  where name = 'notify';
