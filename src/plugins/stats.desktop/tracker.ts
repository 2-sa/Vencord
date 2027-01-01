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
}

export interface ServerBucket {
    day: string;
    guild_id: string;
    guild_name: string;
    guild_icon: string | null;
    text_seconds: number;
    voice_seconds: number;
}

export interface ChannelBucket {
    day: string;
    channel_id: string;
    guild_id: string;
    channel_name: string;
    channel_type: StatsChannelType;
    seconds: number;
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
}

export const MAX_PENDING_BUCKETS = 300;
const MAX_SEGMENT_SECONDS = 21_600; // Cap a single uninterrupted segment at 6h to guard against OS sleep jumps.

interface ActiveTextSession extends TextContext {
    startedAtMs: number;
}

interface ActiveVoiceSession extends VoiceContext {
    startedAtMs: number;
}

interface ActiveCompanionSession extends CompanionInfo {
    startedAtMs: number;
}

export function formatUtcDay(ms: number): string {
    return new Date(ms).toISOString().slice(0, 10);
}

function elapsedSeconds(startedAtMs: number, nowMs: number): number {
    if (!Number.isFinite(startedAtMs) || !Number.isFinite(nowMs) || nowMs <= startedAtMs) return 0;
    const raw = Math.floor((nowMs - startedAtMs) / 1000);
    return Math.min(raw, MAX_SEGMENT_SECONDS);
}

/**
 * Event-driven, strictly bounded in-memory accumulator for Discord activity stats.
 * Tracks servers, channels, DMs, and voice/DM companions per account without per-second polling.
 */
export class ActivityTracker {
    private account: AccountInfo | null = null;
    private activeText: ActiveTextSession | null = null;
    private activeVoice: ActiveVoiceSession | null = null;
    private readonly activeCompanions = new Map<string, ActiveCompanionSession>();

    private readonly pendingServers = new Map<string, ServerBucket>();
    private readonly pendingChannels = new Map<string, ChannelBucket>();
    private readonly pendingCompanions = new Map<string, CompanionBucket>();
    private readonly maxBuckets: number;

    constructor(maxBuckets = MAX_PENDING_BUCKETS) {
        this.maxBuckets = maxBuckets;
    }

    get currentAccountId(): string | null {
        return this.account?.id ?? null;
    }

    get currentVoiceChannelId(): string | null {
        return this.activeVoice?.channelId ?? null;
    }

    get hasPendingData(): boolean {
        return this.pendingServers.size > 0 || this.pendingChannels.size > 0 || this.pendingCompanions.size > 0;
    }

    /**
     * Switches the active Discord account. Finalizes and returns any pending payload for the
     * previous account so it can be flushed to Supabase before resetting in-RAM counters.
     */
    setAccount(next: AccountInfo | null, nowMs: number): ActivityFlushPayload | null {
        if (next && this.account && next.id === this.account.id) {
            this.account = next;
            return null;
        }

        const previousPayload = this.account ? this.takeFlushPayload(nowMs, true) : null;
        this.activeText = null;
        this.activeVoice = null;
        this.activeCompanions.clear();
        this.clearPending();
        this.account = next;
        return previousPayload;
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
            if (!companion.userId || companion.userId === this.account.id) continue;
            nextIds.add(companion.userId);
            this.activeCompanions.set(companion.userId, { ...companion, startedAtMs: nowMs });
        }

        for (const existingId of this.activeCompanions.keys()) {
            if (!nextIds.has(existingId)) this.activeCompanions.delete(existingId);
        }
    }

    takeFlushPayload(nowMs: number, stopActive = false): ActivityFlushPayload | null {
        if (!this.account) return null;

        this.commitText(nowMs, !stopActive);
        this.commitVoice(nowMs, !stopActive);
        this.commitCompanions(nowMs, !stopActive);

        if (!this.hasPendingData) return null;

        const payload: ActivityFlushPayload = {
            account: {
                id: this.account.id,
                username: this.account.username,
                display_name: this.account.displayName,
                avatar: this.account.avatar
            },
            servers: Array.from(this.pendingServers.values()),
            channels: Array.from(this.pendingChannels.values()),
            companions: Array.from(this.pendingCompanions.values())
        };

        this.clearPending();
        return payload;
    }

    /** Re-queues a failed flush payload if it belongs to the active account, respecting memory caps. */
    restoreFailedPayload(payload: ActivityFlushPayload): void {
        if (!this.account || payload.account.id !== this.account.id) return;

        for (const s of payload.servers) {
            this.addServerSeconds(s.day, s.guild_id, s.guild_name, s.guild_icon, s.text_seconds, s.voice_seconds);
        }
        for (const c of payload.channels) {
            this.addChannelSeconds(c.day, c.channel_id, c.guild_id, c.channel_name, c.channel_type, c.seconds);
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
                u.last_guild_id
            );
        }
    }

    resetAll(): void {
        this.account = null;
        this.activeText = null;
        this.activeVoice = null;
        this.activeCompanions.clear();
        this.clearPending();
    }

    private clearPending(): void {
        this.pendingServers.clear();
        this.pendingChannels.clear();
        this.pendingCompanions.clear();
    }

    private commitText(nowMs: number, keepRunning: boolean): void {
        if (!this.activeText) return;
        const seconds = elapsedSeconds(this.activeText.startedAtMs, nowMs);
        if (seconds > 0) {
            const day = formatUtcDay(nowMs);
            if (this.activeText.guildId) {
                this.addServerSeconds(day, this.activeText.guildId, this.activeText.guildName, this.activeText.guildIcon, seconds, 0);
            }
            this.addChannelSeconds(
                day,
                this.activeText.channelId,
                this.activeText.guildId,
                this.activeText.channelName,
                this.activeText.channelType,
                seconds
            );
            if (this.activeText.channelType === "dm" && this.activeText.dmRecipient && this.activeText.dmRecipient.userId !== this.account?.id) {
                const r = this.activeText.dmRecipient;
                this.addCompanionSeconds(day, r.userId, r.username, r.displayName, r.avatar, 0, seconds, "");
            }
        }
        if (keepRunning) this.activeText.startedAtMs = nowMs;
    }

    private commitVoice(nowMs: number, keepRunning: boolean): void {
        if (!this.activeVoice) return;
        const seconds = elapsedSeconds(this.activeVoice.startedAtMs, nowMs);
        if (seconds > 0) {
            const day = formatUtcDay(nowMs);
            if (this.activeVoice.guildId) {
                this.addServerSeconds(day, this.activeVoice.guildId, this.activeVoice.guildName, this.activeVoice.guildIcon, 0, seconds);
            }
            this.addChannelSeconds(
                day,
                this.activeVoice.channelId,
                this.activeVoice.guildId,
                this.activeVoice.channelName,
                this.activeVoice.channelType,
                seconds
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
                this.addCompanionSeconds(day, comp.userId, comp.username, comp.displayName, comp.avatar, seconds, 0, comp.guildId);
            }
            if (keepRunning) comp.startedAtMs = nowMs;
        }
    }

    private addServerSeconds(
        day: string,
        guildId: string,
        guildName: string,
        guildIcon: string | null,
        textSeconds: number,
        voiceSeconds: number
    ): void {
        const key = `${day}:${guildId}`;
        const existing = this.pendingServers.get(key);
        if (existing) {
            existing.text_seconds += textSeconds;
            existing.voice_seconds += voiceSeconds;
            if (guildName) existing.guild_name = guildName;
            if (guildIcon) existing.guild_icon = guildIcon;
            return;
        }
        if (this.pendingServers.size >= this.maxBuckets) return;
        this.pendingServers.set(key, {
            day,
            guild_id: guildId,
            guild_name: guildName,
            guild_icon: guildIcon,
            text_seconds: textSeconds,
            voice_seconds: voiceSeconds
        });
    }

    private addChannelSeconds(
        day: string,
        channelId: string,
        guildId: string,
        channelName: string,
        channelType: StatsChannelType,
        seconds: number
    ): void {
        const key = `${day}:${channelId}:${channelType}`;
        const existing = this.pendingChannels.get(key);
        if (existing) {
            existing.seconds += seconds;
            if (channelName) existing.channel_name = channelName;
            if (guildId) existing.guild_id = guildId;
            return;
        }
        if (this.pendingChannels.size >= this.maxBuckets) return;
        this.pendingChannels.set(key, {
            day,
            channel_id: channelId,
            guild_id: guildId,
            channel_name: channelName,
            channel_type: channelType,
            seconds
        });
    }

    private addCompanionSeconds(
        day: string,
        userId: string,
        username: string,
        displayName: string,
        avatar: string | null,
        voiceSeconds: number,
        dmTextSeconds: number,
        lastGuildId: string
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
            last_guild_id: lastGuildId
        });
    }
}
