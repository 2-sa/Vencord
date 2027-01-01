/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 2-sa
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type StatsChannelType = "text" | "voice" | "dm" | "group_dm";

export interface AccountInfo {
    id: string;
    username: string;
    displayName: string;
    avatar: string | null;
}

export interface CompanionInfo {
    userId: string;
    username: string;
    displayName: string;
    avatar: string | null;
    guildId: string;
    guildName?: string;
}

export interface TextContext {
    channelId: string;
    guildId: string;
    guildName: string;
    guildIcon: string | null;
    channelName: string;
    channelType: "text" | "dm" | "group_dm";
    dmRecipient?: CompanionInfo | null;
}

export interface VoiceContext {
    channelId: string;
    guildId: string;
    guildName: string;
    guildIcon: string | null;
    channelName: string;
    channelType: "voice" | "dm" | "group_dm";
    selfMute: boolean;
    selfDeaf: boolean;
    selfVideo: boolean;
    selfStream: boolean;
}

export interface ServerBucket {
    day: string;
    guild_id: string;
    guild_name: string;
    guild_icon: string | null;
    text_seconds: number;
    voice_seconds: number;
    muted_seconds: number;
    deafened_seconds: number;
    camera_seconds: number;
    stream_seconds: number;
    messages_sent: number;
    reactions_added: number;
}

export interface ChannelBucket {
    day: string;
    channel_id: string;
    guild_id: string;
    guild_name: string;
    channel_name: string;
    channel_type: StatsChannelType;
    seconds: number;
    muted_seconds: number;
    deafened_seconds: number;
    camera_seconds: number;
    stream_seconds: number;
    messages_sent: number;
    reactions_added: number;
}

export interface CompanionBucket {
    day: string;
    companion_user_id: string;
    username: string;
    display_name: string;
    avatar: string | null;
    voice_seconds: number;
    dm_text_seconds: number;
    last_guild_id: string;
    last_guild_name: string;
}

export interface SessionBucket {
    session_id: string;
    started_at: string;
    ended_at: string | null;
    last_seen_at: string;
    duration_seconds: number;
    closed: boolean;
}

export interface KeywordHit {
    message_id: string;
    sent_at: string;
    content: string;
    matched_keywords: string[];
    channel_id: string;
    channel_name: string;
    channel_type: StatsChannelType;
    guild_id: string;
    guild_name: string;
    recipient_user_id: string;
    recipient_name: string;
    sent_to: string;
}

export interface OwnMessageInput {
    messageId: string;
    content: string;
    sentAtMs: number;
    context: TextContext | VoiceContext;
}

export interface ActivityFlushPayload {
    account: {
        id: string;
        username: string;
        display_name: string;
        avatar: string | null;
    };
    servers: ServerBucket[];
    channels: ChannelBucket[];
    companions: CompanionBucket[];
    sessions: SessionBucket[];
    keyword_hits: KeywordHit[];
}

export const MAX_PENDING_BUCKETS = 300;
export const MAX_KEYWORDS = 64;
export const MAX_KEYWORD_LENGTH = 64;
export const MAX_KEYWORD_HITS = 40;
export const MAX_KEYWORD_CONTENT = 2000;
export const MAX_VOICE_COMPANIONS = 40;
export const MAX_NAME_LENGTH = 120;
const MAX_SEGMENT_SECONDS = 21_600; // Cap a single uninterrupted segment at 6h to guard against OS sleep jumps.
const MAX_SESSION_SECONDS = 7 * 24 * 3600;

interface ActiveTextSession extends TextContext {
    startedAtMs: number;
}

interface ActiveVoiceSession extends VoiceContext {
    startedAtMs: number;
}

interface ActiveCompanionSession extends CompanionInfo {
    startedAtMs: number;
}

interface ActiveLoginSession {
    sessionId: string;
    startedAtMs: number;
    endedAtMs: number | null;
}

interface VoiceDetailSeconds {
    mutedSeconds: number;
    deafenedSeconds: number;
    cameraSeconds: number;
    streamSeconds: number;
}

export function formatUtcDay(ms: number): string {
    return new Date(ms).toISOString().slice(0, 10);
}

export function formatUtcIso(ms: number): string {
    return new Date(ms).toISOString();
}

function elapsedSeconds(startedAtMs: number, nowMs: number, cap = MAX_SEGMENT_SECONDS): number {
    if (!Number.isFinite(startedAtMs) || !Number.isFinite(nowMs) || nowMs <= startedAtMs) return 0;
    const raw = Math.floor((nowMs - startedAtMs) / 1000);
    return Math.min(raw, cap);
}

function voiceDetailsFor(session: ActiveVoiceSession, seconds: number): VoiceDetailSeconds {
    return {
        mutedSeconds: session.selfMute ? seconds : 0,
        deafenedSeconds: session.selfDeaf ? seconds : 0,
        cameraSeconds: session.selfVideo ? seconds : 0,
        streamSeconds: session.selfStream ? seconds : 0
    };
}

export function normalizeKeywords(keywords: string[]): string[] {
    const normalized: string[] = [];
    const seen = new Set<string>();
    for (const raw of keywords) {
        if (normalized.length >= MAX_KEYWORDS) break;
        const keyword = raw.trim().slice(0, MAX_KEYWORD_LENGTH);
        if (!keyword) continue;
        const key = keyword.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        normalized.push(keyword);
    }
    return normalized;
}

export function matchKeywords(content: string, keywords: string[], needles?: string[]): string[] {
    if (keywords.length === 0) return [];
    const haystack = content.slice(0, MAX_KEYWORD_CONTENT).toLowerCase();
    if (!haystack.trim()) return [];
    const lookup = needles ?? keywords.map(keyword => keyword.toLowerCase());
    const matched: string[] = [];
    for (let i = 0; i < lookup.length; i++) {
        if (haystack.includes(lookup[i])) matched.push(keywords[i]);
    }
    return matched;
}

function clipName(value: string): string {
    return value.length > MAX_NAME_LENGTH ? value.slice(0, MAX_NAME_LENGTH) : value;
}

function sentToLabel(context: TextContext | VoiceContext): { recipientUserId: string; recipientName: string; sentTo: string; } {
    if (context.channelType === "dm") {
        const recipient = "dmRecipient" in context ? context.dmRecipient : null;
        const recipientName = recipient?.displayName || recipient?.username || context.channelName || "DM";
        return {
            recipientUserId: recipient?.userId ?? "",
            recipientName,
            sentTo: recipientName
        };
    }
    if (context.channelType === "group_dm") {
        const name = context.channelName || "Group DM";
        return { recipientUserId: "", recipientName: name, sentTo: name };
    }
    const channel = context.channelName || context.channelId;
    const server = context.guildName || context.guildId;
    return {
        recipientUserId: "",
        recipientName: "",
        sentTo: server ? `#${channel} / ${server}` : `#${channel}`
    };
}

function createSessionId(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function emptyServerBucket(day: string, guildId: string, guildName: string, guildIcon: string | null): ServerBucket {
    return {
        day,
        guild_id: guildId,
        guild_name: guildName,
        guild_icon: guildIcon,
        text_seconds: 0,
        voice_seconds: 0,
        muted_seconds: 0,
        deafened_seconds: 0,
        camera_seconds: 0,
        stream_seconds: 0,
        messages_sent: 0,
        reactions_added: 0
    };
}

function emptyChannelBucket(
    day: string,
    channelId: string,
    guildId: string,
    guildName: string,
    channelName: string,
    channelType: StatsChannelType
): ChannelBucket {
    return {
        day,
        channel_id: channelId,
        guild_id: guildId,
        guild_name: guildName,
        channel_name: channelName,
        channel_type: channelType,
        seconds: 0,
        muted_seconds: 0,
        deafened_seconds: 0,
        camera_seconds: 0,
        stream_seconds: 0,
        messages_sent: 0,
        reactions_added: 0
    };
}

/**
 * Event-driven, strictly bounded in-memory accumulator for Discord activity stats.
 * Tracks servers, channels, DMs, companions, messages, reactions, voice detail, and login sessions.
 */
export class ActivityTracker {
    private account: AccountInfo | null = null;
    private activeText: ActiveTextSession | null = null;
    private activeVoice: ActiveVoiceSession | null = null;
    private activeLogin: ActiveLoginSession | null = null;
    private readonly activeCompanions = new Map<string, ActiveCompanionSession>();

    private readonly pendingServers = new Map<string, ServerBucket>();
    private readonly pendingChannels = new Map<string, ChannelBucket>();
    private readonly pendingCompanions = new Map<string, CompanionBucket>();
    private readonly pendingSessions = new Map<string, SessionBucket>();
    private readonly pendingKeywordHits = new Map<string, KeywordHit>();
    private keywords: string[] = [];
    private keywordNeedles: string[] = [];
    private readonly maxBuckets: number;
    private readonly maxKeywordHits: number;

    constructor(maxBuckets = MAX_PENDING_BUCKETS, maxKeywordHits = MAX_KEYWORD_HITS) {
        this.maxBuckets = maxBuckets;
        this.maxKeywordHits = maxKeywordHits;
    }

    get currentAccountId(): string | null {
        return this.account?.id ?? null;
    }

    get currentVoiceChannelId(): string | null {
        return this.activeVoice?.channelId ?? null;
    }

    get currentSessionId(): string | null {
        return this.activeLogin?.sessionId ?? null;
    }

    get hasPendingData(): boolean {
        return this.pendingServers.size > 0
            || this.pendingChannels.size > 0
            || this.pendingCompanions.size > 0
            || this.pendingSessions.size > 0
            || this.pendingKeywordHits.size > 0
            || this.activeLogin !== null;
    }

    setKeywords(keywords: string[]): void {
        this.keywords = normalizeKeywords(keywords);
        this.keywordNeedles = this.keywords.map(keyword => keyword.toLowerCase());
    }

    /**
     * Switches the active Discord account. Finalizes and returns any pending payload for the
     * previous account so it can be flushed to Supabase before resetting in-RAM counters.
     */
    setAccount(next: AccountInfo | null, nowMs: number): ActivityFlushPayload | null {
        if (next && this.account && next.id === this.account.id) {
            this.account = next;
            this.ensureLoginSession(nowMs);
            return null;
        }

        const previousPayload = this.account ? this.takeFlushPayload(nowMs, true) : null;
        this.activeText = null;
        this.activeVoice = null;
        this.activeCompanions.clear();
        this.activeLogin = null;
        this.clearPending();
        this.account = next;
        if (next) this.ensureLoginSession(nowMs);
        return previousPayload;
    }

    ensureLoginSession(nowMs: number): void {
        if (!this.account || this.activeLogin) return;
        this.activeLogin = {
            sessionId: createSessionId(),
            startedAtMs: nowMs,
            endedAtMs: null
        };
    }

    endLoginSession(nowMs: number): void {
        if (!this.activeLogin) return;
        this.activeLogin.endedAtMs = nowMs;
        this.snapshotLoginSession(nowMs, true);
        this.activeLogin = null;
    }

    setTextContext(next: TextContext | null, nowMs: number): void {
        if (!this.account) return;

        if (this.activeText && next && this.activeText.channelId === next.channelId && this.activeText.channelType === next.channelType) {
            this.activeText.guildName = next.guildName || this.activeText.guildName;
            this.activeText.channelName = next.channelName || this.activeText.channelName;
            this.activeText.dmRecipient = next.dmRecipient ?? this.activeText.dmRecipient;
            return;
        }

        this.commitText(nowMs, false);
        this.activeText = next ? { ...next, startedAtMs: nowMs } : null;
    }

    pauseText(nowMs: number): void {
        this.commitText(nowMs, false);
        this.activeText = null;
    }

    setVoiceState(nextVoice: VoiceContext | null, companions: CompanionInfo[], nowMs: number): void {
        if (!this.account) return;

        this.commitVoice(nowMs, false);
        this.commitCompanions(nowMs, false);

        if (!nextVoice) {
            this.activeVoice = null;
            this.activeCompanions.clear();
            return;
        }

        this.activeVoice = { ...nextVoice, startedAtMs: nowMs };

        const nextIds = new Set<string>();
        for (const companion of companions) {
            if (nextIds.size >= MAX_VOICE_COMPANIONS) break;
            if (!companion.userId || companion.userId === this.account.id) continue;
            nextIds.add(companion.userId);
            this.activeCompanions.set(companion.userId, { ...companion, startedAtMs: nowMs });
        }

        for (const existingId of this.activeCompanions.keys()) {
            if (!nextIds.has(existingId)) this.activeCompanions.delete(existingId);
        }
    }

    recordMessage(context: TextContext | VoiceContext, nowMs: number): void {
        this.recordChannelEvent(context, nowMs, "messages_sent");
    }

    recordReaction(context: TextContext | VoiceContext, nowMs: number): void {
        this.recordChannelEvent(context, nowMs, "reactions_added");
    }

    recordOwnKeywordMessage(input: OwnMessageInput): void {
        if (!this.account || !input.messageId || !input.context?.channelId || this.keywords.length === 0) return;
        const content = input.content.slice(0, MAX_KEYWORD_CONTENT);
        const matched = matchKeywords(content, this.keywords, this.keywordNeedles);
        if (matched.length === 0) return;

        const target = sentToLabel(input.context);
        const hit: KeywordHit = {
            message_id: input.messageId.slice(0, 32),
            sent_at: formatUtcIso(input.sentAtMs),
            content,
            matched_keywords: matched,
            channel_id: input.context.channelId,
            channel_name: clipName(input.context.channelName),
            channel_type: input.context.channelType,
            guild_id: input.context.guildId,
            guild_name: clipName(input.context.guildName),
            recipient_user_id: target.recipientUserId,
            recipient_name: clipName(target.recipientName),
            sent_to: clipName(target.sentTo)
        };

        if (this.pendingKeywordHits.has(hit.message_id)) {
            this.pendingKeywordHits.set(hit.message_id, hit);
            return;
        }
        if (this.pendingKeywordHits.size >= this.maxKeywordHits) return;
        this.pendingKeywordHits.set(hit.message_id, hit);
    }

    takeFlushPayload(nowMs: number, stopActive = false): ActivityFlushPayload | null {
        if (!this.account) return null;

        this.commitText(nowMs, !stopActive);
        this.commitVoice(nowMs, !stopActive);
        this.commitCompanions(nowMs, !stopActive);
        if (stopActive) this.endLoginSession(nowMs);
        else this.snapshotLoginSession(nowMs, false);

        if (!this.hasPendingBuckets()) return null;

        const payload: ActivityFlushPayload = {
            account: {
                id: this.account.id,
                username: this.account.username,
                display_name: this.account.displayName,
                avatar: this.account.avatar
            },
            servers: Array.from(this.pendingServers.values()),
            channels: Array.from(this.pendingChannels.values()),
            companions: Array.from(this.pendingCompanions.values()),
            sessions: Array.from(this.pendingSessions.values()),
            keyword_hits: Array.from(this.pendingKeywordHits.values())
        };

        this.clearPending();
        return payload;
    }

    /** Re-queues a failed flush payload if it belongs to the active account, respecting memory caps. */
    restoreFailedPayload(payload: ActivityFlushPayload): void {
        if (!this.account || payload.account.id !== this.account.id) return;

        for (const s of payload.servers) {
            this.addServerActivity(s.day, s.guild_id, s.guild_name, s.guild_icon, {
                textSeconds: s.text_seconds,
                voiceSeconds: s.voice_seconds,
                mutedSeconds: s.muted_seconds ?? 0,
                deafenedSeconds: s.deafened_seconds ?? 0,
                cameraSeconds: s.camera_seconds ?? 0,
                streamSeconds: s.stream_seconds ?? 0,
                messagesSent: s.messages_sent ?? 0,
                reactionsAdded: s.reactions_added ?? 0
            });
        }
        for (const c of payload.channels) {
            this.addChannelActivity(c.day, c.channel_id, c.guild_id, c.guild_name ?? "", c.channel_name, c.channel_type, {
                seconds: c.seconds,
                mutedSeconds: c.muted_seconds ?? 0,
                deafenedSeconds: c.deafened_seconds ?? 0,
                cameraSeconds: c.camera_seconds ?? 0,
                streamSeconds: c.stream_seconds ?? 0,
                messagesSent: c.messages_sent ?? 0,
                reactionsAdded: c.reactions_added ?? 0
            });
        }
        for (const u of payload.companions) {
            this.addCompanionSeconds(
                u.day,
                u.companion_user_id,
                u.username,
                u.display_name,
                u.avatar,
                u.voice_seconds,
                u.dm_text_seconds,
                u.last_guild_id,
                u.last_guild_name ?? ""
            );
        }
        for (const session of payload.sessions ?? []) {
            this.mergeSessionSnapshot(session);
        }
        for (const hit of payload.keyword_hits ?? []) {
            if (!hit?.message_id) continue;
            if (this.pendingKeywordHits.has(hit.message_id) || this.pendingKeywordHits.size < this.maxKeywordHits) {
                this.pendingKeywordHits.set(hit.message_id, {
                    ...hit,
                    content: hit.content.slice(0, MAX_KEYWORD_CONTENT),
                    channel_name: clipName(hit.channel_name),
                    guild_name: clipName(hit.guild_name),
                    recipient_name: clipName(hit.recipient_name),
                    sent_to: clipName(hit.sent_to)
                });
            }
        }
    }

    resetAll(): void {
        this.account = null;
        this.activeText = null;
        this.activeVoice = null;
        this.activeLogin = null;
        this.activeCompanions.clear();
        this.keywords = [];
        this.keywordNeedles = [];
        this.clearPending();
    }

    private hasPendingBuckets(): boolean {
        return this.pendingServers.size > 0
            || this.pendingChannels.size > 0
            || this.pendingCompanions.size > 0
            || this.pendingSessions.size > 0
            || this.pendingKeywordHits.size > 0;
    }

    private clearPending(): void {
        this.pendingServers.clear();
        this.pendingChannels.clear();
        this.pendingCompanions.clear();
        this.pendingSessions.clear();
        this.pendingKeywordHits.clear();
    }

    private snapshotLoginSession(nowMs: number, closed: boolean): void {
        if (!this.activeLogin) return;
        const endedAtMs = closed ? (this.activeLogin.endedAtMs ?? nowMs) : null;
        const durationSeconds = elapsedSeconds(this.activeLogin.startedAtMs, endedAtMs ?? nowMs, MAX_SESSION_SECONDS);
        this.mergeSessionSnapshot({
            session_id: this.activeLogin.sessionId,
            started_at: formatUtcIso(this.activeLogin.startedAtMs),
            ended_at: endedAtMs === null ? null : formatUtcIso(endedAtMs),
            last_seen_at: formatUtcIso(nowMs),
            duration_seconds: durationSeconds,
            closed
        });
    }

    private mergeSessionSnapshot(session: SessionBucket): void {
        if (!session?.session_id) return;
        const existing = this.pendingSessions.get(session.session_id);
        if (existing) {
            existing.duration_seconds = Math.max(existing.duration_seconds, session.duration_seconds);
            existing.last_seen_at = session.last_seen_at || existing.last_seen_at;
            if (session.closed) {
                existing.closed = true;
                existing.ended_at = session.ended_at ?? existing.ended_at;
            }
            return;
        }
        if (this.pendingSessions.size >= this.maxBuckets) return;
        this.pendingSessions.set(session.session_id, { ...session });
    }

    private recordChannelEvent(context: TextContext | VoiceContext, nowMs: number, field: "messages_sent" | "reactions_added"): void {
        if (!this.account || !context?.channelId) return;
        const day = formatUtcDay(nowMs);
        const messagesSent = field === "messages_sent" ? 1 : 0;
        const reactionsAdded = field === "reactions_added" ? 1 : 0;

        if (context.guildId) {
            this.addServerActivity(day, context.guildId, context.guildName, context.guildIcon, {
                messagesSent,
                reactionsAdded
            });
        }
        this.addChannelActivity(
            day,
            context.channelId,
            context.guildId,
            context.guildName,
            context.channelName,
            context.channelType,
            { messagesSent, reactionsAdded }
        );
    }

    private commitText(nowMs: number, keepRunning: boolean): void {
        if (!this.activeText) return;
        const seconds = elapsedSeconds(this.activeText.startedAtMs, nowMs);
        if (seconds > 0) {
            const day = formatUtcDay(nowMs);
            if (this.activeText.guildId) {
                this.addServerActivity(day, this.activeText.guildId, this.activeText.guildName, this.activeText.guildIcon, {
                    textSeconds: seconds
                });
            }
            this.addChannelActivity(
                day,
                this.activeText.channelId,
                this.activeText.guildId,
                this.activeText.guildName,
                this.activeText.channelName,
                this.activeText.channelType,
                { seconds }
            );
            if (this.activeText.channelType === "dm" && this.activeText.dmRecipient && this.activeText.dmRecipient.userId !== this.account?.id) {
                const r = this.activeText.dmRecipient;
                this.addCompanionSeconds(day, r.userId, r.username, r.displayName, r.avatar, 0, seconds, "", "");
            }
        }
        if (keepRunning) this.activeText.startedAtMs = nowMs;
    }

    private commitVoice(nowMs: number, keepRunning: boolean): void {
        if (!this.activeVoice) return;
        const seconds = elapsedSeconds(this.activeVoice.startedAtMs, nowMs);
        if (seconds > 0) {
            const day = formatUtcDay(nowMs);
            const details = voiceDetailsFor(this.activeVoice, seconds);
            if (this.activeVoice.guildId) {
                this.addServerActivity(day, this.activeVoice.guildId, this.activeVoice.guildName, this.activeVoice.guildIcon, {
                    voiceSeconds: seconds,
                    ...details
                });
            }
            this.addChannelActivity(
                day,
                this.activeVoice.channelId,
                this.activeVoice.guildId,
                this.activeVoice.guildName,
                this.activeVoice.channelName,
                this.activeVoice.channelType,
                { seconds, ...details }
            );
        }
        if (keepRunning) this.activeVoice.startedAtMs = nowMs;
    }

    private commitCompanions(nowMs: number, keepRunning: boolean): void {
        if (this.activeCompanions.size === 0) return;
        const day = formatUtcDay(nowMs);
        for (const comp of this.activeCompanions.values()) {
            const seconds = elapsedSeconds(comp.startedAtMs, nowMs);
            if (seconds > 0) {
                this.addCompanionSeconds(
                    day,
                    comp.userId,
                    comp.username,
                    comp.displayName,
                    comp.avatar,
                    seconds,
                    0,
                    comp.guildId,
                    comp.guildName ?? ""
                );
            }
            if (keepRunning) comp.startedAtMs = nowMs;
        }
    }

    private addServerActivity(
        day: string,
        guildId: string,
        guildName: string,
        guildIcon: string | null,
        delta: {
            textSeconds?: number;
            voiceSeconds?: number;
            mutedSeconds?: number;
            deafenedSeconds?: number;
            cameraSeconds?: number;
            streamSeconds?: number;
            messagesSent?: number;
            reactionsAdded?: number;
        }
    ): void {
        const key = `${day}:${guildId}`;
        const existing = this.pendingServers.get(key);
        const bucket = existing ?? emptyServerBucket(day, guildId, guildName, guildIcon);
        if (!existing) {
            if (this.pendingServers.size >= this.maxBuckets) return;
            this.pendingServers.set(key, bucket);
        }
        bucket.text_seconds += delta.textSeconds ?? 0;
        bucket.voice_seconds += delta.voiceSeconds ?? 0;
        bucket.muted_seconds += delta.mutedSeconds ?? 0;
        bucket.deafened_seconds += delta.deafenedSeconds ?? 0;
        bucket.camera_seconds += delta.cameraSeconds ?? 0;
        bucket.stream_seconds += delta.streamSeconds ?? 0;
        bucket.messages_sent += delta.messagesSent ?? 0;
        bucket.reactions_added += delta.reactionsAdded ?? 0;
        if (guildName) bucket.guild_name = guildName;
        if (guildIcon) bucket.guild_icon = guildIcon;
    }

    private addChannelActivity(
        day: string,
        channelId: string,
        guildId: string,
        guildName: string,
        channelName: string,
        channelType: StatsChannelType,
        delta: {
            seconds?: number;
            mutedSeconds?: number;
            deafenedSeconds?: number;
            cameraSeconds?: number;
            streamSeconds?: number;
            messagesSent?: number;
            reactionsAdded?: number;
        }
    ): void {
        const key = `${day}:${channelId}:${channelType}`;
        const existing = this.pendingChannels.get(key);
        const bucket = existing ?? emptyChannelBucket(day, channelId, guildId, guildName, channelName, channelType);
        if (!existing) {
            if (this.pendingChannels.size >= this.maxBuckets) return;
            this.pendingChannels.set(key, bucket);
        }
        bucket.seconds += delta.seconds ?? 0;
        bucket.muted_seconds += delta.mutedSeconds ?? 0;
        bucket.deafened_seconds += delta.deafenedSeconds ?? 0;
        bucket.camera_seconds += delta.cameraSeconds ?? 0;
        bucket.stream_seconds += delta.streamSeconds ?? 0;
        bucket.messages_sent += delta.messagesSent ?? 0;
        bucket.reactions_added += delta.reactionsAdded ?? 0;
        if (channelName) bucket.channel_name = channelName;
        if (guildId) bucket.guild_id = guildId;
        if (guildName) bucket.guild_name = guildName;
    }

    private addCompanionSeconds(
        day: string,
        userId: string,
        username: string,
        displayName: string,
        avatar: string | null,
        voiceSeconds: number,
        dmTextSeconds: number,
        lastGuildId: string,
        lastGuildName: string
    ): void {
        const key = `${day}:${userId}`;
        const existing = this.pendingCompanions.get(key);
        if (existing) {
            existing.voice_seconds += voiceSeconds;
            existing.dm_text_seconds += dmTextSeconds;
            if (username) existing.username = username;
            if (displayName) existing.display_name = displayName;
            if (avatar) existing.avatar = avatar;
            if (lastGuildId) existing.last_guild_id = lastGuildId;
            if (lastGuildName) existing.last_guild_name = lastGuildName;
            return;
        }
        if (this.pendingCompanions.size >= this.maxBuckets) return;
        this.pendingCompanions.set(key, {
            day,
            companion_user_id: userId,
            username,
            display_name: displayName,
            avatar,
            voice_seconds: voiceSeconds,
            dm_text_seconds: dmTextSeconds,
            last_guild_id: lastGuildId,
            last_guild_name: lastGuildName
        });
    }
}
