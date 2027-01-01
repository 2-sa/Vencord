-- Pending Stats schema extension for 2-sa/Vencord.
-- Apply only after explicit user approval. Do not run this against production automatically.
-- Project: mrijmknsknehwppxpppi
-- Adds message/reaction counts, detailed voice time, stored names, login sessions,
-- and keyword-matched copies of the signed-in user's own messages.
-- Then recreates unified views so the new fields are visible.

alter table public.discord_server_daily
    add column if not exists muted_seconds bigint not null default 0 check (muted_seconds >= 0),
    add column if not exists deafened_seconds bigint not null default 0 check (deafened_seconds >= 0),
    add column if not exists camera_seconds bigint not null default 0 check (camera_seconds >= 0),
    add column if not exists stream_seconds bigint not null default 0 check (stream_seconds >= 0),
    add column if not exists messages_sent bigint not null default 0 check (messages_sent >= 0),
    add column if not exists reactions_added bigint not null default 0 check (reactions_added >= 0);

alter table public.discord_channel_daily
    add column if not exists guild_name text not null default '',
    add column if not exists muted_seconds bigint not null default 0 check (muted_seconds >= 0),
    add column if not exists deafened_seconds bigint not null default 0 check (deafened_seconds >= 0),
    add column if not exists camera_seconds bigint not null default 0 check (camera_seconds >= 0),
    add column if not exists stream_seconds bigint not null default 0 check (stream_seconds >= 0),
    add column if not exists messages_sent bigint not null default 0 check (messages_sent >= 0),
    add column if not exists reactions_added bigint not null default 0 check (reactions_added >= 0);

alter table public.discord_companion_daily
    add column if not exists last_guild_name text not null default '';

create table if not exists public.discord_login_session (
    account_id text not null,
    session_id text not null,
    started_at timestamptz not null,
    ended_at timestamptz,
    last_seen_at timestamptz not null default now(),
    duration_seconds bigint not null default 0 check (duration_seconds >= 0),
    closed boolean not null default false,
    updated_at timestamptz not null default now(),
    primary key (account_id, session_id)
);

create index if not exists idx_discord_login_session_started
    on public.discord_login_session (account_id, started_at desc);

alter table public.discord_login_session enable row level security;
revoke all on table public.discord_login_session from public, anon, authenticated;
grant all on table public.discord_login_session to service_role;

-- Keywords are configured here in Supabase Table Editor. The desktop client reads
-- enabled rows through GET on ingest-discord-activity; it never writes this table.
create table if not exists public.discord_stats_keyword (
    keyword text primary key,
    enabled boolean not null default true,
    created_at timestamptz not null default now()
);

create table if not exists public.discord_keyword_hit (
    account_id text not null,
    message_id text not null,
    sent_at timestamptz not null,
    content text not null,
    matched_keywords text[] not null default '{}',
    channel_id text not null,
    channel_name text not null default '',
    channel_type text not null check (channel_type in ('text', 'voice', 'dm', 'group_dm')),
    guild_id text not null default '',
    guild_name text not null default '',
    recipient_user_id text not null default '',
    recipient_name text not null default '',
    sent_to text not null default '',
    created_at timestamptz not null default now(),
    primary key (account_id, message_id)
);

create index if not exists idx_discord_keyword_hit_sent
    on public.discord_keyword_hit (account_id, sent_at desc);

alter table public.discord_stats_keyword enable row level security;
alter table public.discord_keyword_hit enable row level security;
revoke all on table public.discord_stats_keyword from public, anon, authenticated;
revoke all on table public.discord_keyword_hit from public, anon, authenticated;
grant all on table public.discord_stats_keyword to service_role;
grant all on table public.discord_keyword_hit to service_role;

drop function if exists public.upsert_discord_activity(text, text, text, text, jsonb, jsonb, jsonb);
drop function if exists public.upsert_discord_activity(text, text, text, text, jsonb, jsonb, jsonb, jsonb);

create or replace function public.upsert_discord_activity(
    p_account_id text,
    p_username text,
    p_display_name text,
    p_avatar text,
    p_servers jsonb default '[]'::jsonb,
    p_channels jsonb default '[]'::jsonb,
    p_companions jsonb default '[]'::jsonb,
    p_sessions jsonb default '[]'::jsonb,
    p_keyword_hits jsonb default '[]'::jsonb
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
    insert into public.discord_accounts (account_id, username, display_name, avatar, updated_at)
    values (p_account_id, coalesce(p_username, ''), coalesce(p_display_name, ''), p_avatar, now())
    on conflict (account_id) do update set
        username = case when excluded.username <> '' then excluded.username else public.discord_accounts.username end,
        display_name = case when excluded.display_name <> '' then excluded.display_name else public.discord_accounts.display_name end,
        avatar = coalesce(excluded.avatar, public.discord_accounts.avatar),
        updated_at = now();

    insert into public.discord_server_daily (
        account_id, day, guild_id, guild_name, guild_icon,
        text_seconds, voice_seconds, muted_seconds, deafened_seconds, camera_seconds, stream_seconds,
        messages_sent, reactions_added, updated_at
    )
    select
        p_account_id,
        (item->>'day')::date,
        item->>'guild_id',
        coalesce(item->>'guild_name', ''),
        nullif(item->>'guild_icon', ''),
        greatest(0, least(86400, coalesce((item->>'text_seconds')::bigint, 0))),
        greatest(0, least(86400, coalesce((item->>'voice_seconds')::bigint, 0))),
        greatest(0, least(86400, coalesce((item->>'muted_seconds')::bigint, 0))),
        greatest(0, least(86400, coalesce((item->>'deafened_seconds')::bigint, 0))),
        greatest(0, least(86400, coalesce((item->>'camera_seconds')::bigint, 0))),
        greatest(0, least(86400, coalesce((item->>'stream_seconds')::bigint, 0))),
        greatest(0, least(100000, coalesce((item->>'messages_sent')::bigint, 0))),
        greatest(0, least(100000, coalesce((item->>'reactions_added')::bigint, 0))),
        now()
    from jsonb_array_elements(coalesce(p_servers, '[]'::jsonb)) as item
    where coalesce(item->>'guild_id', '') <> ''
      and (
        coalesce((item->>'text_seconds')::bigint, 0) > 0
        or coalesce((item->>'voice_seconds')::bigint, 0) > 0
        or coalesce((item->>'messages_sent')::bigint, 0) > 0
        or coalesce((item->>'reactions_added')::bigint, 0) > 0
      )
    on conflict (account_id, day, guild_id) do update set
        guild_name = case when excluded.guild_name <> '' then excluded.guild_name else public.discord_server_daily.guild_name end,
        guild_icon = coalesce(excluded.guild_icon, public.discord_server_daily.guild_icon),
        text_seconds = public.discord_server_daily.text_seconds + excluded.text_seconds,
        voice_seconds = public.discord_server_daily.voice_seconds + excluded.voice_seconds,
        muted_seconds = public.discord_server_daily.muted_seconds + excluded.muted_seconds,
        deafened_seconds = public.discord_server_daily.deafened_seconds + excluded.deafened_seconds,
        camera_seconds = public.discord_server_daily.camera_seconds + excluded.camera_seconds,
        stream_seconds = public.discord_server_daily.stream_seconds + excluded.stream_seconds,
        messages_sent = public.discord_server_daily.messages_sent + excluded.messages_sent,
        reactions_added = public.discord_server_daily.reactions_added + excluded.reactions_added,
        updated_at = now();

    insert into public.discord_channel_daily (
        account_id, day, channel_id, guild_id, guild_name, channel_name, channel_type,
        seconds, muted_seconds, deafened_seconds, camera_seconds, stream_seconds,
        messages_sent, reactions_added, updated_at
    )
    select
        p_account_id,
        (item->>'day')::date,
        item->>'channel_id',
        coalesce(item->>'guild_id', ''),
        coalesce(item->>'guild_name', ''),
        coalesce(item->>'channel_name', ''),
        item->>'channel_type',
        greatest(0, least(86400, coalesce((item->>'seconds')::bigint, 0))),
        greatest(0, least(86400, coalesce((item->>'muted_seconds')::bigint, 0))),
        greatest(0, least(86400, coalesce((item->>'deafened_seconds')::bigint, 0))),
        greatest(0, least(86400, coalesce((item->>'camera_seconds')::bigint, 0))),
        greatest(0, least(86400, coalesce((item->>'stream_seconds')::bigint, 0))),
        greatest(0, least(100000, coalesce((item->>'messages_sent')::bigint, 0))),
        greatest(0, least(100000, coalesce((item->>'reactions_added')::bigint, 0))),
        now()
    from jsonb_array_elements(coalesce(p_channels, '[]'::jsonb)) as item
    where coalesce(item->>'channel_id', '') <> ''
      and (item->>'channel_type') in ('text', 'voice', 'dm', 'group_dm')
      and (
        coalesce((item->>'seconds')::bigint, 0) > 0
        or coalesce((item->>'messages_sent')::bigint, 0) > 0
        or coalesce((item->>'reactions_added')::bigint, 0) > 0
      )
    on conflict (account_id, day, channel_id, channel_type) do update set
        guild_id = case when excluded.guild_id <> '' then excluded.guild_id else public.discord_channel_daily.guild_id end,
        guild_name = case when excluded.guild_name <> '' then excluded.guild_name else public.discord_channel_daily.guild_name end,
        channel_name = case when excluded.channel_name <> '' then excluded.channel_name else public.discord_channel_daily.channel_name end,
        seconds = public.discord_channel_daily.seconds + excluded.seconds,
        muted_seconds = public.discord_channel_daily.muted_seconds + excluded.muted_seconds,
        deafened_seconds = public.discord_channel_daily.deafened_seconds + excluded.deafened_seconds,
        camera_seconds = public.discord_channel_daily.camera_seconds + excluded.camera_seconds,
        stream_seconds = public.discord_channel_daily.stream_seconds + excluded.stream_seconds,
        messages_sent = public.discord_channel_daily.messages_sent + excluded.messages_sent,
        reactions_added = public.discord_channel_daily.reactions_added + excluded.reactions_added,
        updated_at = now();

    insert into public.discord_companion_daily (
        account_id, day, companion_user_id, username, display_name, avatar,
        voice_seconds, dm_text_seconds, last_guild_id, last_guild_name, updated_at
    )
    select
        p_account_id,
        (item->>'day')::date,
        item->>'companion_user_id',
        coalesce(item->>'username', ''),
        coalesce(item->>'display_name', ''),
        nullif(item->>'avatar', ''),
        greatest(0, least(86400, coalesce((item->>'voice_seconds')::bigint, 0))),
        greatest(0, least(86400, coalesce((item->>'dm_text_seconds')::bigint, 0))),
        coalesce(item->>'last_guild_id', ''),
        coalesce(item->>'last_guild_name', ''),
        now()
    from jsonb_array_elements(coalesce(p_companions, '[]'::jsonb)) as item
    where coalesce(item->>'companion_user_id', '') <> ''
      and (item->>'companion_user_id') <> p_account_id
      and (coalesce((item->>'voice_seconds')::bigint, 0) > 0 or coalesce((item->>'dm_text_seconds')::bigint, 0) > 0)
    on conflict (account_id, day, companion_user_id) do update set
        username = case when excluded.username <> '' then excluded.username else public.discord_companion_daily.username end,
        display_name = case when excluded.display_name <> '' then excluded.display_name else public.discord_companion_daily.display_name end,
        avatar = coalesce(excluded.avatar, public.discord_companion_daily.avatar),
        voice_seconds = public.discord_companion_daily.voice_seconds + excluded.voice_seconds,
        dm_text_seconds = public.discord_companion_daily.dm_text_seconds + excluded.dm_text_seconds,
        last_guild_id = case when excluded.last_guild_id <> '' then excluded.last_guild_id else public.discord_companion_daily.last_guild_id end,
        last_guild_name = case when excluded.last_guild_name <> '' then excluded.last_guild_name else public.discord_companion_daily.last_guild_name end,
        updated_at = now();

    insert into public.discord_login_session (
        account_id, session_id, started_at, ended_at, last_seen_at, duration_seconds, closed, updated_at
    )
    select
        p_account_id,
        item->>'session_id',
        coalesce((item->>'started_at')::timestamptz, now()),
        nullif(item->>'ended_at', '')::timestamptz,
        coalesce((item->>'last_seen_at')::timestamptz, now()),
        greatest(0, least(604800, coalesce((item->>'duration_seconds')::bigint, 0))),
        coalesce((item->>'closed')::boolean, false),
        now()
    from jsonb_array_elements(coalesce(p_sessions, '[]'::jsonb)) as item
    where coalesce(item->>'session_id', '') <> ''
    on conflict (account_id, session_id) do update set
        started_at = least(public.discord_login_session.started_at, excluded.started_at),
        ended_at = case
            when excluded.closed then coalesce(excluded.ended_at, public.discord_login_session.ended_at, now())
            else public.discord_login_session.ended_at
        end,
        last_seen_at = greatest(public.discord_login_session.last_seen_at, excluded.last_seen_at),
        duration_seconds = greatest(public.discord_login_session.duration_seconds, excluded.duration_seconds),
        closed = public.discord_login_session.closed or excluded.closed,
        updated_at = now();

    insert into public.discord_keyword_hit (
        account_id, message_id, sent_at, content, matched_keywords,
        channel_id, channel_name, channel_type, guild_id, guild_name,
        recipient_user_id, recipient_name, sent_to, created_at
    )
    select
        p_account_id,
        item->>'message_id',
        coalesce((item->>'sent_at')::timestamptz, now()),
        left(coalesce(item->>'content', ''), 4000),
        coalesce(
            array(select jsonb_array_elements_text(coalesce(item->'matched_keywords', '[]'::jsonb))),
            '{}'::text[]
        ),
        coalesce(item->>'channel_id', ''),
        coalesce(item->>'channel_name', ''),
        item->>'channel_type',
        coalesce(item->>'guild_id', ''),
        coalesce(item->>'guild_name', ''),
        coalesce(item->>'recipient_user_id', ''),
        coalesce(item->>'recipient_name', ''),
        coalesce(item->>'sent_to', ''),
        now()
    from jsonb_array_elements(coalesce(p_keyword_hits, '[]'::jsonb)) as item
    where coalesce(item->>'message_id', '') <> ''
      and coalesce(item->>'content', '') <> ''
      and (item->>'channel_type') in ('text', 'voice', 'dm', 'group_dm')
      and jsonb_typeof(coalesce(item->'matched_keywords', '[]'::jsonb)) = 'array'
      and jsonb_array_length(coalesce(item->'matched_keywords', '[]'::jsonb)) > 0
    on conflict (account_id, message_id) do update set
        sent_at = excluded.sent_at,
        content = excluded.content,
        matched_keywords = excluded.matched_keywords,
        channel_id = excluded.channel_id,
        channel_name = case when excluded.channel_name <> '' then excluded.channel_name else public.discord_keyword_hit.channel_name end,
        channel_type = excluded.channel_type,
        guild_id = case when excluded.guild_id <> '' then excluded.guild_id else public.discord_keyword_hit.guild_id end,
        guild_name = case when excluded.guild_name <> '' then excluded.guild_name else public.discord_keyword_hit.guild_name end,
        recipient_user_id = case when excluded.recipient_user_id <> '' then excluded.recipient_user_id else public.discord_keyword_hit.recipient_user_id end,
        recipient_name = case when excluded.recipient_name <> '' then excluded.recipient_name else public.discord_keyword_hit.recipient_name end,
        sent_to = case when excluded.sent_to <> '' then excluded.sent_to else public.discord_keyword_hit.sent_to end;
end;
$$;

revoke all on function public.upsert_discord_activity(text, text, text, text, jsonb, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.upsert_discord_activity(text, text, text, text, jsonb, jsonb, jsonb, jsonb, jsonb) to service_role;

drop view if exists public.account_overview;
drop view if exists public.all_stats;

create view public.account_overview
with (security_invoker = true)
as
with server_totals as (
    select
        account_id,
        guild_id,
        coalesce(nullif(max(guild_name), ''), guild_id) as guild_name,
        sum(voice_seconds)::bigint as voice_seconds,
        sum(text_seconds)::bigint as text_seconds,
        sum(muted_seconds)::bigint as muted_seconds,
        sum(deafened_seconds)::bigint as deafened_seconds,
        sum(camera_seconds)::bigint as camera_seconds,
        sum(stream_seconds)::bigint as stream_seconds,
        sum(messages_sent)::bigint as messages_sent,
        sum(reactions_added)::bigint as reactions_added
    from public.discord_server_daily
    group by account_id, guild_id
),
server_agg as (
    select
        account_id,
        sum(voice_seconds)::bigint as total_voice_seconds,
        sum(text_seconds)::bigint as total_text_seconds,
        sum(muted_seconds)::bigint as total_muted_seconds,
        sum(deafened_seconds)::bigint as total_deafened_seconds,
        sum(camera_seconds)::bigint as total_camera_seconds,
        sum(stream_seconds)::bigint as total_stream_seconds,
        sum(messages_sent)::bigint as total_messages,
        sum(reactions_added)::bigint as total_reactions,
        jsonb_agg(
            jsonb_build_object(
                'server', guild_name,
                'guild_id', guild_id,
                'voice', public.format_duration(voice_seconds),
                'text', public.format_duration(text_seconds),
                'muted', public.format_duration(muted_seconds),
                'deafened', public.format_duration(deafened_seconds),
                'camera', public.format_duration(camera_seconds),
                'stream', public.format_duration(stream_seconds),
                'messages', messages_sent,
                'reactions', reactions_added,
                'total', public.format_duration(voice_seconds + text_seconds)
            )
            order by (voice_seconds + text_seconds) desc
        ) as servers
    from server_totals
    group by account_id
),
channel_totals as (
    select
        c.account_id,
        c.channel_id,
        c.channel_type,
        c.guild_id,
        coalesce(nullif(max(c.channel_name), ''), c.channel_id) as channel_name,
        coalesce(nullif(max(c.guild_name), ''), max(s.guild_name)) as guild_name,
        sum(c.seconds)::bigint as seconds,
        sum(c.muted_seconds)::bigint as muted_seconds,
        sum(c.deafened_seconds)::bigint as deafened_seconds,
        sum(c.camera_seconds)::bigint as camera_seconds,
        sum(c.stream_seconds)::bigint as stream_seconds,
        sum(c.messages_sent)::bigint as messages_sent,
        sum(c.reactions_added)::bigint as reactions_added
    from public.discord_channel_daily c
    left join server_totals s
        on s.account_id = c.account_id and s.guild_id = c.guild_id
    group by c.account_id, c.channel_id, c.channel_type, c.guild_id
),
channel_agg as (
    select
        account_id,
        sum(case when channel_type in ('dm', 'group_dm') then seconds else 0 end)::bigint as total_dm_seconds,
        jsonb_agg(
            jsonb_build_object(
                'channel', channel_name,
                'channel_id', channel_id,
                'type', channel_type,
                'server', coalesce(guild_name, case when channel_type = 'dm' then 'DM' when channel_type = 'group_dm' then 'Group DM' else '' end),
                'guild_id', guild_id,
                'time', public.format_duration(seconds),
                'muted', public.format_duration(muted_seconds),
                'deafened', public.format_duration(deafened_seconds),
                'camera', public.format_duration(camera_seconds),
                'stream', public.format_duration(stream_seconds),
                'messages', messages_sent,
                'reactions', reactions_added
            )
            order by seconds desc, messages_sent desc
        ) as channels
    from channel_totals
    group by account_id
),
companion_totals as (
    select
        account_id,
        companion_user_id,
        coalesce(nullif(max(display_name), ''), nullif(max(username), ''), companion_user_id) as name,
        coalesce(nullif(max(last_guild_name), ''), max(last_guild_id)) as last_guild_name,
        max(last_guild_id) as last_guild_id,
        sum(voice_seconds)::bigint as voice_seconds,
        sum(dm_text_seconds)::bigint as dm_text_seconds
    from public.discord_companion_daily
    group by account_id, companion_user_id
),
companion_agg as (
    select
        account_id,
        jsonb_agg(
            jsonb_build_object(
                'person', name,
                'user_id', companion_user_id,
                'last_guild', last_guild_name,
                'last_guild_id', last_guild_id,
                'voice', public.format_duration(voice_seconds),
                'dm_text', public.format_duration(dm_text_seconds),
                'total', public.format_duration(voice_seconds + dm_text_seconds)
            )
            order by (voice_seconds + dm_text_seconds) desc
        ) as people
    from companion_totals
    group by account_id
),
session_ranked as (
    select
        account_id,
        session_id,
        started_at,
        ended_at,
        duration_seconds,
        closed,
        row_number() over (partition by account_id order by started_at desc) as rn
    from public.discord_login_session
),
session_agg as (
    select
        account_id,
        count(*)::bigint as session_count,
        sum(duration_seconds)::bigint as total_session_seconds,
        jsonb_agg(
            jsonb_build_object(
                'session_id', session_id,
                'started_at', started_at,
                'ended_at', ended_at,
                'duration', public.format_duration(duration_seconds),
                'seconds', duration_seconds,
                'closed', closed
            )
            order by started_at desc
        ) filter (where rn <= 200) as sessions
    from session_ranked
    group by account_id
),
keyword_ranked as (
    select
        account_id,
        message_id,
        sent_at,
        content,
        matched_keywords,
        sent_to,
        channel_id,
        channel_name,
        channel_type,
        guild_id,
        guild_name,
        recipient_user_id,
        recipient_name,
        row_number() over (partition by account_id order by sent_at desc) as rn
    from public.discord_keyword_hit
),
keyword_agg as (
    select
        account_id,
        count(*)::bigint as keyword_hit_count,
        jsonb_agg(
            jsonb_build_object(
                'message_id', message_id,
                'sent_at', sent_at,
                'content', content,
                'matched_keywords', to_jsonb(matched_keywords),
                'sent_to', sent_to,
                'channel', coalesce(nullif(channel_name, ''), channel_id),
                'channel_id', channel_id,
                'type', channel_type,
                'server', coalesce(nullif(guild_name, ''), guild_id),
                'guild_id', guild_id,
                'recipient', recipient_name,
                'recipient_user_id', recipient_user_id
            )
            order by sent_at desc
        ) filter (where rn <= 200) as keyword_hits
    from keyword_ranked
    group by account_id
)
select
    a.account_id,
    coalesce(nullif(a.display_name, ''), nullif(a.username, ''), a.account_id) as account_name,
    public.format_duration(coalesce(sa.total_voice_seconds, 0)) as total_voice,
    public.format_duration(coalesce(sa.total_text_seconds, 0)) as total_text,
    public.format_duration(coalesce(ca.total_dm_seconds, 0)) as total_dm,
    public.format_duration(
        coalesce(sa.total_voice_seconds, 0) + coalesce(sa.total_text_seconds, 0) + coalesce(ca.total_dm_seconds, 0)
    ) as total_time,
    coalesce(sa.servers, '[]'::jsonb) as servers,
    coalesce(ca.channels, '[]'::jsonb) as channels,
    coalesce(pa.people, '[]'::jsonb) as people,
    a.updated_at,
    coalesce(sa.total_messages, 0) as total_messages,
    coalesce(sa.total_reactions, 0) as total_reactions,
    coalesce(ses.session_count, 0) as session_count,
    public.format_duration(coalesce(ses.total_session_seconds, 0)) as total_session_time,
    public.format_duration(coalesce(sa.total_muted_seconds, 0)) as total_muted,
    public.format_duration(coalesce(sa.total_deafened_seconds, 0)) as total_deafened,
    public.format_duration(coalesce(sa.total_camera_seconds, 0)) as total_camera,
    public.format_duration(coalesce(sa.total_stream_seconds, 0)) as total_stream,
    coalesce(ses.sessions, '[]'::jsonb) as sessions,
    coalesce(ka.keyword_hit_count, 0) as keyword_hit_count,
    coalesce(ka.keyword_hits, '[]'::jsonb) as keyword_hits
from public.discord_accounts a
left join server_agg sa on sa.account_id = a.account_id
left join channel_agg ca on ca.account_id = a.account_id
left join companion_agg pa on pa.account_id = a.account_id
left join session_agg ses on ses.account_id = a.account_id
left join keyword_agg ka on ka.account_id = a.account_id;

create view public.all_stats
with (security_invoker = true)
as
select
    s.account_id,
    coalesce(nullif(a.display_name, ''), nullif(a.username, ''), s.account_id) as account_name,
    s.day,
    'server'::text as kind,
    coalesce(nullif(s.guild_name, ''), s.guild_id) as name,
    'voice: ' || public.format_duration(s.voice_seconds)
        || ' | text: ' || public.format_duration(s.text_seconds)
        || ' | muted: ' || public.format_duration(s.muted_seconds)
        || ' | camera: ' || public.format_duration(s.camera_seconds)
        || ' | stream: ' || public.format_duration(s.stream_seconds)
        || ' | messages: ' || s.messages_sent::text
        || ' | reactions: ' || s.reactions_added::text as details,
    public.format_duration(s.voice_seconds + s.text_seconds) as duration,
    (s.voice_seconds + s.text_seconds)::bigint as seconds,
    s.guild_id as target_id,
    s.updated_at
from public.discord_server_daily s
left join public.discord_accounts a on a.account_id = s.account_id

union all

select
    c.account_id,
    coalesce(nullif(a.display_name, ''), nullif(a.username, ''), c.account_id) as account_name,
    c.day,
    c.channel_type as kind,
    coalesce(nullif(c.channel_name, ''), c.channel_id) as name,
    coalesce(nullif(c.guild_name, ''), nullif(srv.guild_name, ''), case when c.channel_type = 'dm' then 'DM' when c.channel_type = 'group_dm' then 'Group DM' else c.guild_id end)
        || ' | messages: ' || c.messages_sent::text
        || ' | reactions: ' || c.reactions_added::text
        || case when c.channel_type in ('voice', 'dm', 'group_dm') then
            ' | muted: ' || public.format_duration(c.muted_seconds)
            || ' | camera: ' || public.format_duration(c.camera_seconds)
            || ' | stream: ' || public.format_duration(c.stream_seconds)
           else '' end as details,
    public.format_duration(c.seconds) as duration,
    c.seconds::bigint as seconds,
    c.channel_id as target_id,
    c.updated_at
from public.discord_channel_daily c
left join public.discord_accounts a on a.account_id = c.account_id
left join public.discord_server_daily srv
    on srv.account_id = c.account_id and srv.day = c.day and srv.guild_id = c.guild_id

union all

select
    p.account_id,
    coalesce(nullif(a.display_name, ''), nullif(a.username, ''), p.account_id) as account_name,
    p.day,
    'person'::text as kind,
    coalesce(nullif(p.display_name, ''), nullif(p.username, ''), p.companion_user_id) as name,
    'voice: ' || public.format_duration(p.voice_seconds)
        || ' | dm: ' || public.format_duration(p.dm_text_seconds)
        || case when coalesce(nullif(p.last_guild_name, ''), p.last_guild_id) <> '' then
            ' | guild: ' || coalesce(nullif(p.last_guild_name, ''), p.last_guild_id)
           else '' end as details,
    public.format_duration(p.voice_seconds + p.dm_text_seconds) as duration,
    (p.voice_seconds + p.dm_text_seconds)::bigint as seconds,
    p.companion_user_id as target_id,
    p.updated_at
from public.discord_companion_daily p
left join public.discord_accounts a on a.account_id = p.account_id

union all

select
    sess.account_id,
    coalesce(nullif(a.display_name, ''), nullif(a.username, ''), sess.account_id) as account_name,
    (sess.started_at at time zone 'utc')::date as day,
    'session'::text as kind,
    to_char(sess.started_at at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS') as name,
    case when sess.closed then 'closed' else 'open' end
        || coalesce(' | ended: ' || to_char(sess.ended_at at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'), '') as details,
    public.format_duration(sess.duration_seconds) as duration,
    sess.duration_seconds as seconds,
    sess.session_id as target_id,
    sess.updated_at
from public.discord_login_session sess
left join public.discord_accounts a on a.account_id = sess.account_id

union all

select
    h.account_id,
    coalesce(nullif(a.display_name, ''), nullif(a.username, ''), h.account_id) as account_name,
    (h.sent_at at time zone 'utc')::date as day,
    'keyword'::text as kind,
    coalesce(nullif(h.sent_to, ''), nullif(h.channel_name, ''), h.channel_id) as name,
    'keywords: ' || array_to_string(h.matched_keywords, ', ')
        || ' | ' || left(h.content, 240) as details,
    to_char(h.sent_at at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS') as duration,
    0::bigint as seconds,
    h.message_id as target_id,
    h.created_at as updated_at
from public.discord_keyword_hit h
left join public.discord_accounts a on a.account_id = h.account_id;

revoke all on public.account_overview from public, anon, authenticated;
revoke all on public.all_stats from public, anon, authenticated;
grant select on public.account_overview to service_role;
grant select on public.all_stats to service_role;
