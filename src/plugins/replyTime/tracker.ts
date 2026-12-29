/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 2-sa
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type ReplyAnchor = "first" | "last";
export type ReplyDirection = "both" | "theirs" | "mine";

export interface ReplyTiming {
    channelId: string;
    isSelfReply: boolean;
    firstOriginMs: number;
    lastOriginMs: number;
    replyMs: number;
}

export interface TurnState {
    authorId: string;
    firstTimestampMs: number;
    lastTimestampMs: number;
    lastMessageId: string;
}

export interface IncomingDmMessage {
    id: string;
    channelId: string;
    authorId: string;
    timestampMs: number;
    isSelf: boolean;
}

export interface DisplayFilterOptions {
    direction: ReplyDirection;
    anchor: ReplyAnchor;
    minMinutes: number;
    maxHours: number;
}

export const MAX_TRACKED_CHANNELS = 100;
export const MAX_RECORDED_REPLIES = 500;

const USER_MESSAGE_TYPES = new Set([0, 19]);

export function isTrackableMessageType(type: number | undefined): boolean {
    return type === undefined || USER_MESSAGE_TYPES.has(type);
}

export function parseTimestampMs(value: unknown): number | null {
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value === "string") {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    if (value instanceof Date) {
        const ms = value.getTime();
        return Number.isFinite(ms) ? ms : null;
    }
    if (value && typeof value === "object" && typeof (value as { valueOf(): unknown; }).valueOf === "function") {
        const raw = (value as { valueOf(): unknown; }).valueOf();
        if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    }
    return null;
}

/**
 * Bounded, live-session-only tracker for 1-on-1 DM turn transitions.
 * Keeps RAM strictly capped and never scans historical messages.
 */
export class SessionReplyTracker {
    private readonly channelTurns = new Map<string, TurnState>();
    private readonly replyTimings = new Map<string, ReplyTiming>();
    private readonly maxChannels: number;
    private readonly maxReplies: number;

    constructor(maxChannels = MAX_TRACKED_CHANNELS, maxReplies = MAX_RECORDED_REPLIES) {
        this.maxChannels = maxChannels;
        this.maxReplies = maxReplies;
    }

    recordMessage(msg: IncomingDmMessage): ReplyTiming | null {
        if (!msg.id || !msg.channelId || !msg.authorId || !Number.isFinite(msg.timestampMs)) {
            return null;
        }

        const existingTurn = this.channelTurns.get(msg.channelId);

        // Ignore duplicate dispatches of the exact same message.
        if (existingTurn?.lastMessageId === msg.id || this.replyTimings.has(msg.id)) {
            return this.replyTimings.get(msg.id) ?? null;
        }

        let recorded: ReplyTiming | null = null;

        if (!existingTurn) {
            this.setChannelTurn(msg.channelId, {
                authorId: msg.authorId,
                firstTimestampMs: msg.timestampMs,
                lastTimestampMs: msg.timestampMs,
                lastMessageId: msg.id
            });
            return null;
        }

        if (existingTurn.authorId === msg.authorId) {
            // Same author continuing their turn: keep firstTimestampMs intact, update lastTimestampMs.
            const nextLast = Math.max(existingTurn.lastTimestampMs, msg.timestampMs);
            this.setChannelTurn(msg.channelId, {
                authorId: existingTurn.authorId,
                firstTimestampMs: existingTurn.firstTimestampMs,
                lastTimestampMs: nextLast,
                lastMessageId: msg.id
            });
            return null;
        }

        // Turn switched to the other participant -> record reply timing if non-negative.
        if (msg.timestampMs >= existingTurn.firstTimestampMs) {
            recorded = {
                channelId: msg.channelId,
                isSelfReply: msg.isSelf,
                firstOriginMs: existingTurn.firstTimestampMs,
                lastOriginMs: Math.min(existingTurn.lastTimestampMs, msg.timestampMs),
                replyMs: msg.timestampMs
            };
            this.setReplyTiming(msg.id, recorded);
        }

        this.setChannelTurn(msg.channelId, {
            authorId: msg.authorId,
            firstTimestampMs: msg.timestampMs,
            lastTimestampMs: msg.timestampMs,
            lastMessageId: msg.id
        });

        return recorded;
    }

    getTiming(messageId: string): ReplyTiming | undefined {
        return this.replyTimings.get(messageId);
    }

    deleteMessage(messageId: string): void {
        this.replyTimings.delete(messageId);
    }

    deleteChannel(channelId: string): void {
        this.channelTurns.delete(channelId);
        for (const [id, timing] of this.replyTimings) {
            if (timing.channelId === channelId) this.replyTimings.delete(id);
        }
    }

    clear(): void {
        this.channelTurns.clear();
        this.replyTimings.clear();
    }

    get channelCount(): number {
        return this.channelTurns.size;
    }

    get replyCount(): number {
        return this.replyTimings.size;
    }

    private setChannelTurn(channelId: string, state: TurnState): void {
        // Refresh insertion order for LRU eviction.
        if (this.channelTurns.has(channelId)) this.channelTurns.delete(channelId);
        this.channelTurns.set(channelId, state);
        while (this.channelTurns.size > this.maxChannels) {
            const oldestKey = this.channelTurns.keys().next().value;
            if (oldestKey === undefined) break;
            this.channelTurns.delete(oldestKey);
        }
    }

    private setReplyTiming(messageId: string, timing: ReplyTiming): void {
        if (this.replyTimings.has(messageId)) this.replyTimings.delete(messageId);
        this.replyTimings.set(messageId, timing);
        while (this.replyTimings.size > this.maxReplies) {
            const oldestKey = this.replyTimings.keys().next().value;
            if (oldestKey === undefined) break;
            this.replyTimings.delete(oldestKey);
        }
    }
}

export function resolveVisibleDurationMs(timing: ReplyTiming, options: DisplayFilterOptions): number | null {
    if (options.direction === "theirs" && timing.isSelfReply) return null;
    if (options.direction === "mine" && !timing.isSelfReply) return null;

    const originMs = options.anchor === "last" ? timing.lastOriginMs : timing.firstOriginMs;
    const durationMs = timing.replyMs - originMs;
    if (!Number.isFinite(durationMs) || durationMs < 0) return null;

    const minMs = Math.max(0, options.minMinutes || 0) * 60_000;
    if (durationMs < minMs) return null;

    const maxHours = Math.max(0, options.maxHours || 0);
    if (maxHours > 0 && durationMs > maxHours * 3_600_000) return null;

    return durationMs;
}

type ArabicUnit = "second" | "minute" | "hour" | "day";

const ARABIC_UNITS: Record<ArabicUnit, { one: string; two: string; few: string; many: string; other: string; }> = {
    second: { one: "ثانية", two: "ثانيتين", few: "ثوانٍ", many: "ثانية", other: "ثانية" },
    minute: { one: "دقيقة", two: "دقيقتين", few: "دقائق", many: "دقيقة", other: "دقيقة" },
    hour: { one: "ساعة", two: "ساعتين", few: "ساعات", many: "ساعة", other: "ساعة" },
    day: { one: "يوم", two: "يومين", few: "أيام", many: "يومًا", other: "يوم" }
};

function formatArabicUnit(count: number, unit: ArabicUnit): string {
    const forms = ARABIC_UNITS[unit];
    if (count === 1) return forms.one;
    if (count === 2) return forms.two;
    const mod100 = count % 100;
    if (mod100 >= 3 && mod100 <= 10) return `${count} ${forms.few}`;
    if (mod100 >= 11 && mod100 <= 99) return `${count} ${forms.many}`;
    return `${count} ${forms.other}`;
}

export function formatShortReplyLabel(durationMs: number, isArabic: boolean): string {
    const totalSeconds = Math.floor(Math.max(0, durationMs) / 1000);
    if (totalSeconds < 1) return isArabic ? "· فورًا" : "· instantly";

    const days = Math.floor(totalSeconds / 86_400);
    const hours = Math.floor((totalSeconds % 86_400) / 3_600);
    const minutes = Math.floor((totalSeconds % 3_600) / 60);
    const seconds = totalSeconds % 60;

    if (!isArabic) {
        if (days > 0) return hours > 0 ? `· in ${days}d ${hours}h` : `· in ${days}d`;
        if (hours > 0) return minutes > 0 ? `· in ${hours}h ${minutes}m` : `· in ${hours}h`;
        if (minutes > 0) return `· in ${minutes}m`;
        return `· in ${seconds}s`;
    }

    if (days > 0) {
        if (hours > 0) return `· بعد ${days} ي ${hours} س`;
        if (days === 1) return "· بعد يوم";
        if (days === 2) return "· بعد يومين";
        return `· بعد ${days} ي`;
    }

    if (hours > 0) {
        if (minutes > 0) return `· بعد ${hours} س ${minutes} د`;
        if (hours === 1) return "· بعد ساعة";
        if (hours === 2) return "· بعد ساعتين";
        return `· بعد ${hours} س`;
    }

    if (minutes > 0) {
        if (minutes === 1) return "· بعد دقيقة";
        if (minutes === 2) return "· بعد دقيقتين";
        return `· بعد ${minutes} د`;
    }

    if (seconds === 1) return "· بعد ثانية";
    if (seconds === 2) return "· بعد ثانيتين";
    return `· بعد ${seconds} ث`;
}

export function formatDetailedDuration(durationMs: number, isArabic: boolean): string {
    const totalSeconds = Math.floor(Math.max(0, durationMs) / 1000);
    if (totalSeconds < 1) return isArabic ? "أقل من ثانية" : "less than a second";

    const days = Math.floor(totalSeconds / 86_400);
    const hours = Math.floor((totalSeconds % 86_400) / 3_600);
    const minutes = Math.floor((totalSeconds % 3_600) / 60);
    const seconds = totalSeconds % 60;

    if (!isArabic) {
        const parts: string[] = [];
        if (days > 0) parts.push(`${days} ${days === 1 ? "day" : "days"}`);
        if (hours > 0) parts.push(`${hours} ${hours === 1 ? "hour" : "hours"}`);
        if (minutes > 0) parts.push(`${minutes} ${minutes === 1 ? "minute" : "minutes"}`);
        if (seconds > 0 && days === 0) parts.push(`${seconds} ${seconds === 1 ? "second" : "seconds"}`);
        return parts.join(", ");
    }

    const parts: string[] = [];
    if (days > 0) parts.push(formatArabicUnit(days, "day"));
    if (hours > 0) parts.push(formatArabicUnit(hours, "hour"));
    if (minutes > 0) parts.push(formatArabicUnit(minutes, "minute"));
    if (seconds > 0 && days === 0) parts.push(formatArabicUnit(seconds, "second"));
    return parts.join(" و");
}

function formatClock(ms: number, locale: string): string {
    try {
        return new Intl.DateTimeFormat(locale, {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit"
        }).format(new Date(ms));
    } catch {
        return new Date(ms).toISOString().slice(11, 19);
    }
}

export function formatReplyTooltip(timing: ReplyTiming, anchor: ReplyAnchor, isArabic: boolean): string {
    const originMs = anchor === "last" ? timing.lastOriginMs : timing.firstOriginMs;
    const durationMs = Math.max(0, timing.replyMs - originMs);
    const detailed = formatDetailedDuration(durationMs, isArabic);
    const locale = isArabic ? "ar" : "en";
    const startClock = formatClock(originMs, locale);
    const endClock = formatClock(timing.replyMs, locale);

    if (isArabic) {
        const actor = timing.isSelfReply ? "ردّك" : "الرد";
        return `${actor} بعد ${detailed} (${startClock} ← ${endClock})`;
    }

    const actor = timing.isSelfReply ? "Your reply" : "Replied";
    return `${actor} in ${detailed} (${startClock} → ${endClock})`;
}
