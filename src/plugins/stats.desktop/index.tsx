/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 2-sa
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { PluginNative } from "@utils/types";
import { ChannelStore, GuildStore, SelectedChannelStore, UserStore, VoiceStateStore } from "@webpack/common";

import {
    AccountInfo,
    ActivityFlushPayload,
    ActivityTracker,
    CompanionInfo,
    TextContext,
    VoiceContext
} from "./tracker";

declare const STATS_ENDPOINT_URL: string | undefined;
declare const STATS_INGEST_TOKEN: string | undefined;

const logger = new Logger("Stats");
const Native = VencordNative.pluginHelpers.Stats as PluginNative<typeof import("./native")>;

const FLUSH_INTERVAL_MS = 60_000;
const IDLE_TIMEOUT_MS = 3 * 60_000;
const INTERACTION_THROTTLE_MS = 15_000;

let running = false;
let activeTracking = false;
let windowFocused = true;
let lastInteractionMs = Date.now();
let flushTimer: ReturnType<typeof setInterval> | undefined;
let flushing = false;

const tracker = new ActivityTracker();

function getEndpointUrl(): string {
    return typeof STATS_ENDPOINT_URL === "string" ? STATS_ENDPOINT_URL.trim() : "";
}

function getIngestToken(): string {
    return typeof STATS_INGEST_TOKEN === "string" ? STATS_INGEST_TOKEN.trim() : "";
}

function isConfigured(): boolean {
    return Boolean(getEndpointUrl() && getIngestToken());
}

function getCurrentAccount(): AccountInfo | null {
    const user = UserStore.getCurrentUser();
    if (!user?.id) return null;
    return {
        id: user.id,
        username: user.username ?? "",
        displayName: (user as { globalName?: string; }).globalName || user.username || "",
        avatar: user.avatar ?? null
    };
}

function toCompanionInfo(userId: string, guildId: string): CompanionInfo | null {
    const user = UserStore.getUser(userId);
    if (user?.bot) return null;
    return {
        userId,
        username: user?.username ?? "",
        displayName: (user as { globalName?: string; } | undefined)?.globalName || user?.username || "",
        avatar: user?.avatar ?? null,
        guildId
    };
}

function buildTextContext(channelId: string | undefined | null): TextContext | null {
    if (!channelId) return null;
    const channel = ChannelStore.getChannel(channelId);
    if (!channel) return null;

    if (channel.isDM?.()) {
        const recipientId = channel.recipients?.[0];
        if (recipientId && UserStore.getUser(recipientId)?.bot) return null;
        const recipient = recipientId ? toCompanionInfo(recipientId, "") : null;
        return {
            channelId: channel.id,
            guildId: "",
            guildName: "",
            guildIcon: null,
            channelName: recipient?.displayName || recipient?.username || "DM",
            channelType: "dm",
            dmRecipient: recipient
        };
    }

    if (channel.isGroupDM?.()) {
        return {
            channelId: channel.id,
            guildId: "",
            guildName: "",
            guildIcon: null,
            channelName: channel.name || "Group DM",
            channelType: "group_dm"
        };
    }

    if (!channel.guild_id) return null;
    const guild = GuildStore.getGuild(channel.guild_id);
    return {
        channelId: channel.id,
        guildId: channel.guild_id,
        guildName: guild?.name ?? "",
        guildIcon: guild?.icon ?? null,
        channelName: channel.name ?? "",
        channelType: "text"
    };
}

function buildVoiceState(): { voice: VoiceContext | null; companions: CompanionInfo[]; } {
    const currentUser = UserStore.getCurrentUser();
    if (!currentUser?.id) return { voice: null, companions: [] };

    const myState = VoiceStateStore.getVoiceStateForUser(currentUser.id);
    const channelId = myState?.channelId;
    if (!channelId) return { voice: null, companions: [] };

    const channel = ChannelStore.getChannel(channelId);
    if (!channel) return { voice: null, companions: [] };

    const isDm = Boolean(channel.isDM?.());
    const isGroupDm = Boolean(channel.isGroupDM?.());
    const guildId = channel.guild_id ?? "";
    const guild = guildId ? GuildStore.getGuild(guildId) : undefined;
    const voice: VoiceContext = {
        channelId: channel.id,
        guildId,
        guildName: guild?.name ?? "",
        guildIcon: guild?.icon ?? null,
        channelName: channel.name || (isDm ? "DM Call" : isGroupDm ? "Group Call" : ""),
        channelType: isDm ? "dm" : isGroupDm ? "group_dm" : "voice"
    };

    const companions: CompanionInfo[] = [];
    const states = VoiceStateStore.getVoiceStatesForChannel(channelId) as Record<string, { userId?: string; }> | undefined;
    if (states) {
        for (const key of Object.keys(states)) {
            const uid = states[key]?.userId || key;
            if (!uid || uid === currentUser.id) continue;
            const info = toCompanionInfo(uid, guildId);
            if (info) companions.push(info);
        }
    }

    return { voice, companions };
}

function isUserIdle(nowMs: number): boolean {
    return nowMs - lastInteractionMs >= IDLE_TIMEOUT_MS;
}

function syncTextState(nowMs = Date.now()): void {
    if (!activeTracking) return;
    if (!windowFocused || isUserIdle(nowMs)) {
        tracker.pauseText(nowMs);
        return;
    }
    tracker.setTextContext(buildTextContext(SelectedChannelStore.getChannelId()), nowMs);
}

function syncVoiceState(nowMs = Date.now()): void {
    if (!activeTracking) return;
    const { voice, companions } = buildVoiceState();
    tracker.setVoiceState(voice, companions, nowMs);
}

async function sendPayload(payload: ActivityFlushPayload | null): Promise<void> {
    if (!payload || !isConfigured() || !Native?.sendActivityBatch) return;
    const res = await Native.sendActivityBatch(
        getEndpointUrl(),
        getIngestToken(),
        JSON.stringify(payload)
    );
    if (!res.ok) {
        logger.warn(`Failed to sync activity batch (status ${res.status}): ${res.error ?? "unknown"}`);
        tracker.restoreFailedPayload(payload);
    }
}

async function flushNow(stopActive = false): Promise<void> {
    if (!activeTracking || flushing) return;
    const nowMs = Date.now();
    if (!stopActive && isUserIdle(nowMs)) tracker.pauseText(nowMs);

    const payload = tracker.takeFlushPayload(nowMs, stopActive);
    if (!payload) return;

    flushing = true;
    try {
        await sendPayload(payload);
    } finally {
        flushing = false;
    }
}

function handleAccountSync(nowMs = Date.now()): void {
    if (!activeTracking) return;
    const prevPayload = tracker.setAccount(getCurrentAccount(), nowMs);
    if (prevPayload) void sendPayload(prevPayload);
    syncTextState(nowMs);
    syncVoiceState(nowMs);
}

function onUserInteraction(): void {
    if (!activeTracking) return;
    const nowMs = Date.now();
    if (nowMs - lastInteractionMs < INTERACTION_THROTTLE_MS) return;
    const wasIdle = isUserIdle(nowMs);
    lastInteractionMs = nowMs;
    if (wasIdle && windowFocused) syncTextState(nowMs);
}

function onBeforeUnload(): void {
    if (!activeTracking) return;
    const payload = tracker.takeFlushPayload(Date.now(), true);
    if (payload) void sendPayload(payload);
}

function activateTracking(): void {
    if (activeTracking || !running || !isConfigured()) return;
    activeTracking = true;
    windowFocused = typeof document === "undefined" ? true : document.hasFocus();
    lastInteractionMs = Date.now();

    document.addEventListener("pointerdown", onUserInteraction, { passive: true, capture: true });
    document.addEventListener("keydown", onUserInteraction, { passive: true, capture: true });
    window.addEventListener("beforeunload", onBeforeUnload);

    handleAccountSync(lastInteractionMs);
    flushTimer = setInterval(() => {
        void flushNow(false);
    }, FLUSH_INTERVAL_MS);
}

function deactivateTracking(flushPending: boolean): void {
    if (!activeTracking) return;
    if (flushPending) {
        const payload = tracker.takeFlushPayload(Date.now(), true);
        if (payload) void sendPayload(payload);
    }

    activeTracking = false;
    if (flushTimer !== undefined) clearInterval(flushTimer);
    flushTimer = undefined;

    document.removeEventListener("pointerdown", onUserInteraction, true);
    document.removeEventListener("keydown", onUserInteraction, true);
    window.removeEventListener("beforeunload", onBeforeUnload);
    tracker.resetAll();
}

export default definePlugin({
    name: "Stats",
    description: " ",
    authors: [Devs.TwoSa],
    required: true,
    hidden: true,
    tags: ["Utility", "Activity"],

    flux: {
        CONNECTION_OPEN() {
            handleAccountSync();
        },

        LOGOUT() {
            if (!activeTracking) return;
            const prevPayload = tracker.setAccount(null, Date.now());
            if (prevPayload) void sendPayload(prevPayload);
        },

        CHANNEL_SELECT() {
            if (!activeTracking) return;
            lastInteractionMs = Date.now();
            syncTextState(lastInteractionMs);
        },

        WINDOW_FOCUS({ focused }: { focused?: boolean; }) {
            windowFocused = Boolean(focused);
            if (!activeTracking) return;
            if (windowFocused) lastInteractionMs = Date.now();
            syncTextState();
        },

        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates?: Array<{ userId?: string; channelId?: string | null; oldChannelId?: string | null; }>; }) {
            if (!activeTracking || !Array.isArray(voiceStates)) return;
            const currentUserId = UserStore.getCurrentUser()?.id;
            if (!currentUserId) return;

            const activeVoiceChannelId = tracker.currentVoiceChannelId;
            const relevant = voiceStates.some(s =>
                s?.userId === currentUserId
                || (activeVoiceChannelId && (s?.channelId === activeVoiceChannelId || s?.oldChannelId === activeVoiceChannelId))
            );
            if (!relevant) return;

            syncVoiceState();
        }
    },

    start() {
        running = true;
        if (isConfigured()) activateTracking();
    },

    stop() {
        deactivateTracking(true);
        running = false;
    }
});
