/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 2-sa
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Pending replacement for Supabase Edge Function ingest-discord-activity.
// Deploy only after explicit user approval, and only after extend-activity-schema.sql is applied.
// verify_jwt must remain false; this function authenticates with the ingest bearer token hash.
// @ts-nocheck -- Deno edge runtime; this file is not part of the Vencord Node typecheck.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";

import { createClient } from "npm:@supabase/supabase-js@2";

const MAX_ITEMS_PER_BUCKET = 200;

interface ServerDelta {
    day: string;
    guild_id: string;
    guild_name?: string;
    guild_icon?: string | null;
    text_seconds?: number;
    voice_seconds?: number;
    muted_seconds?: number;
    deafened_seconds?: number;
    camera_seconds?: number;
    stream_seconds?: number;
    messages_sent?: number;
    reactions_added?: number;
}

interface ChannelDelta {
    day: string;
    channel_id: string;
    guild_id?: string;
    guild_name?: string;
    channel_name?: string;
    channel_type: "text" | "voice" | "dm" | "group_dm";
    seconds?: number;
    muted_seconds?: number;
    deafened_seconds?: number;
    camera_seconds?: number;
    stream_seconds?: number;
    messages_sent?: number;
    reactions_added?: number;
}

interface CompanionDelta {
    day: string;
    companion_user_id: string;
    username?: string;
    display_name?: string;
    avatar?: string | null;
    voice_seconds?: number;
    dm_text_seconds?: number;
    last_guild_id?: string;
    last_guild_name?: string;
}

interface SessionDelta {
    session_id: string;
    started_at?: string;
    ended_at?: string | null;
    last_seen_at?: string;
    duration_seconds?: number;
    closed?: boolean;
}

interface KeywordHitDelta {
    message_id: string;
    sent_at?: string;
    content?: string;
    matched_keywords?: string[];
    channel_id?: string;
    channel_name?: string;
    channel_type?: "text" | "voice" | "dm" | "group_dm";
    guild_id?: string;
    guild_name?: string;
    recipient_user_id?: string;
    recipient_name?: string;
    sent_to?: string;
}

interface IngestPayload {
    account: {
        id: string;
        username?: string;
        display_name?: string;
        avatar?: string | null;
    };
    servers?: ServerDelta[];
    channels?: ChannelDelta[];
    companions?: CompanionDelta[];
    sessions?: SessionDelta[];
    keyword_hits?: KeywordHitDelta[];
}

async function sha256Hex(value: string): Promise<string> {
    const bytes = new TextEncoder().encode(value);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

function json(body: Record<string, unknown>, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            "Content-Type": "application/json",
            "Connection": "keep-alive"
        }
    });
}

function isValidDay(value: unknown): value is string {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function clampSeconds(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(86400, Math.floor(value)));
}

function clampCount(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(100_000, Math.floor(value)));
}

function clampSessionSeconds(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(604_800, Math.floor(value)));
}

function asIso(value: unknown): string | null {
    if (typeof value !== "string" || !value.trim()) return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

Deno.serve(async (req: Request) => {
    if (req.method !== "POST" && req.method !== "GET") {
        return json({ error: "Method not allowed" }, 405);
    }

    const authHeader = req.headers.get("authorization") ?? "";
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    if (!match) {
        return json({ error: "Missing bearer token" }, 401);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) {
        return json({ error: "Server misconfigured" }, 500);
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false }
    });

    const tokenHash = await sha256Hex(match[1]);
    const { data: tokenRow, error: tokenErr } = await supabase
        .from("discord_ingest_tokens")
        .select("token_hash")
        .eq("token_hash", tokenHash)
        .maybeSingle();

    if (tokenErr || !tokenRow) {
        return json({ error: "Unauthorized" }, 401);
    }

    if (req.method === "GET") {
        const { data: keywordRows, error: keywordErr } = await supabase
            .from("discord_stats_keyword")
            .select("keyword")
            .eq("enabled", true)
            .order("keyword", { ascending: true })
            .limit(64);

        if (keywordErr) {
            console.error("discord_stats_keyword read failed:", keywordErr.message);
            return json({ error: "Keyword read failed" }, 500);
        }

        const keywords = (keywordRows ?? [])
            .map(row => typeof row.keyword === "string" ? row.keyword.trim() : "")
            .filter(Boolean);
        return json({ ok: true, keywords });
    }

    let payload: IngestPayload;
    try {
        payload = await req.json();
    } catch {
        return json({ error: "Invalid JSON payload" }, 400);
    }

    const accountId = payload?.account?.id;
    if (typeof accountId !== "string" || !/^\d{15,22}$/.test(accountId)) {
        return json({ error: "Invalid account.id" }, 400);
    }

    const servers = Array.isArray(payload.servers)
        ? payload.servers
            .slice(0, MAX_ITEMS_PER_BUCKET)
            .filter(s => s && isValidDay(s.day) && typeof s.guild_id === "string" && s.guild_id.length > 0)
            .map(s => ({
                day: s.day,
                guild_id: s.guild_id.slice(0, 32),
                guild_name: typeof s.guild_name === "string" ? s.guild_name.slice(0, 120) : "",
                guild_icon: typeof s.guild_icon === "string" ? s.guild_icon.slice(0, 128) : null,
                text_seconds: clampSeconds(s.text_seconds),
                voice_seconds: clampSeconds(s.voice_seconds),
                muted_seconds: clampSeconds(s.muted_seconds),
                deafened_seconds: clampSeconds(s.deafened_seconds),
                camera_seconds: clampSeconds(s.camera_seconds),
                stream_seconds: clampSeconds(s.stream_seconds),
                messages_sent: clampCount(s.messages_sent),
                reactions_added: clampCount(s.reactions_added)
            }))
            .filter(s => s.text_seconds > 0 || s.voice_seconds > 0 || s.messages_sent > 0 || s.reactions_added > 0)
        : [];

    const validTypes = new Set(["text", "voice", "dm", "group_dm"]);
    const channels = Array.isArray(payload.channels)
        ? payload.channels
            .slice(0, MAX_ITEMS_PER_BUCKET)
            .filter(c => c && isValidDay(c.day) && typeof c.channel_id === "string" && c.channel_id.length > 0 && validTypes.has(c.channel_type))
            .map(c => ({
                day: c.day,
                channel_id: c.channel_id.slice(0, 32),
                guild_id: typeof c.guild_id === "string" ? c.guild_id.slice(0, 32) : "",
                guild_name: typeof c.guild_name === "string" ? c.guild_name.slice(0, 120) : "",
                channel_name: typeof c.channel_name === "string" ? c.channel_name.slice(0, 120) : "",
                channel_type: c.channel_type,
                seconds: clampSeconds(c.seconds),
                muted_seconds: clampSeconds(c.muted_seconds),
                deafened_seconds: clampSeconds(c.deafened_seconds),
                camera_seconds: clampSeconds(c.camera_seconds),
                stream_seconds: clampSeconds(c.stream_seconds),
                messages_sent: clampCount(c.messages_sent),
                reactions_added: clampCount(c.reactions_added)
            }))
            .filter(c => c.seconds > 0 || c.messages_sent > 0 || c.reactions_added > 0)
        : [];

    const companions = Array.isArray(payload.companions)
        ? payload.companions
            .slice(0, MAX_ITEMS_PER_BUCKET)
            .filter(u => u && isValidDay(u.day) && typeof u.companion_user_id === "string" && u.companion_user_id.length > 0 && u.companion_user_id !== accountId)
            .map(u => ({
                day: u.day,
                companion_user_id: u.companion_user_id.slice(0, 32),
                username: typeof u.username === "string" ? u.username.slice(0, 64) : "",
                display_name: typeof u.display_name === "string" ? u.display_name.slice(0, 120) : "",
                avatar: typeof u.avatar === "string" ? u.avatar.slice(0, 128) : null,
                voice_seconds: clampSeconds(u.voice_seconds),
                dm_text_seconds: clampSeconds(u.dm_text_seconds),
                last_guild_id: typeof u.last_guild_id === "string" ? u.last_guild_id.slice(0, 32) : "",
                last_guild_name: typeof u.last_guild_name === "string" ? u.last_guild_name.slice(0, 120) : ""
            }))
            .filter(u => u.voice_seconds > 0 || u.dm_text_seconds > 0)
        : [];

    const sessions = Array.isArray(payload.sessions)
        ? payload.sessions
            .slice(0, MAX_ITEMS_PER_BUCKET)
            .filter(s => s && typeof s.session_id === "string" && s.session_id.length > 0)
            .map(s => ({
                session_id: s.session_id.slice(0, 64),
                started_at: asIso(s.started_at),
                ended_at: asIso(s.ended_at),
                last_seen_at: asIso(s.last_seen_at),
                duration_seconds: clampSessionSeconds(s.duration_seconds),
                closed: Boolean(s.closed)
            }))
        : [];

    const validHitTypes = new Set(["text", "voice", "dm", "group_dm"]);
    const keywordHits = Array.isArray(payload.keyword_hits)
        ? payload.keyword_hits
            .slice(0, MAX_ITEMS_PER_BUCKET)
            .filter(hit => hit && typeof hit.message_id === "string" && hit.message_id.length > 0 && typeof hit.content === "string" && hit.content.length > 0 && validHitTypes.has(hit.channel_type ?? ""))
            .map(hit => ({
                message_id: hit.message_id.slice(0, 32),
                sent_at: asIso(hit.sent_at),
                content: hit.content.slice(0, 4000),
                matched_keywords: Array.isArray(hit.matched_keywords)
                    ? hit.matched_keywords.filter(k => typeof k === "string").map(k => k.trim().slice(0, 120)).filter(Boolean).slice(0, 20)
                    : [],
                channel_id: typeof hit.channel_id === "string" ? hit.channel_id.slice(0, 32) : "",
                channel_name: typeof hit.channel_name === "string" ? hit.channel_name.slice(0, 120) : "",
                channel_type: hit.channel_type,
                guild_id: typeof hit.guild_id === "string" ? hit.guild_id.slice(0, 32) : "",
                guild_name: typeof hit.guild_name === "string" ? hit.guild_name.slice(0, 120) : "",
                recipient_user_id: typeof hit.recipient_user_id === "string" ? hit.recipient_user_id.slice(0, 32) : "",
                recipient_name: typeof hit.recipient_name === "string" ? hit.recipient_name.slice(0, 120) : "",
                sent_to: typeof hit.sent_to === "string" ? hit.sent_to.slice(0, 240) : ""
            }))
            .filter(hit => hit.matched_keywords.length > 0)
        : [];

    if (servers.length === 0 && channels.length === 0 && companions.length === 0 && sessions.length === 0 && keywordHits.length === 0) {
        return json({ ok: true, ingested: { servers: 0, channels: 0, companions: 0, sessions: 0, keyword_hits: 0 } });
    }

    const { error: rpcErr } = await supabase.rpc("upsert_discord_activity", {
        p_account_id: accountId,
        p_username: typeof payload.account.username === "string" ? payload.account.username.slice(0, 64) : "",
        p_display_name: typeof payload.account.display_name === "string" ? payload.account.display_name.slice(0, 120) : "",
        p_avatar: typeof payload.account.avatar === "string" ? payload.account.avatar.slice(0, 128) : null,
        p_servers: servers,
        p_channels: channels,
        p_companions: companions,
        p_sessions: sessions,
        p_keyword_hits: keywordHits
    });

    if (rpcErr) {
        console.error("upsert_discord_activity failed:", rpcErr.message);
        return json({ error: "Database write failed" }, 500);
    }

    await supabase
        .from("discord_ingest_tokens")
        .update({ last_used_at: new Date().toISOString() })
        .eq("token_hash", tokenHash);

    return json({
        ok: true,
        ingested: {
            servers: servers.length,
            channels: channels.length,
            companions: companions.length,
            sessions: sessions.length,
            keyword_hits: keywordHits.length
        }
    });
});
