/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 2-sa
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

import { build } from "esbuild";

const trackerBuild = await build({
    entryPoints: [new URL("../../src/plugins/stats.desktop/tracker.ts", import.meta.url).pathname.replace(/^\/(\w:)/, "$1")],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node"
});

const pluginBuild = await build({
    entryPoints: [new URL("../../src/plugins/stats.desktop/index.tsx", import.meta.url).pathname.replace(/^\/(\w:)/, "$1")],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    plugins: [{
        name: "discord-fixtures",
        setup(builder) {
            builder.onResolve({ filter: /^@/ }, args => ({ path: args.path, namespace: "fixture" }));
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
                contents: `
                    export default x => x;
                    export const Devs = { TwoSa: {} };
                    export const OptionType = { STRING: 0, NUMBER: 1, BOOLEAN: 2 };
                    export class Logger { warn() {} error() {} info() {} }
                    export const definePluginSettings = globalThis.makeSettings;
                    export const Settings = { plugins: { Stats: { enabled: true } } };
                    export const ChannelStore = { getChannel: id => globalThis.channels.get(id) };
                    export const GuildStore = { getGuild: id => globalThis.guilds.get(id) };
                    export const SelectedChannelStore = { getChannelId: () => globalThis.selectedChannelId };
                    export const UserStore = {
                        getCurrentUser: () => globalThis.currentUser,
                        getUser: id => globalThis.users.get(id)
                    };
                    export const VoiceStateStore = {
                        getVoiceStateForUser: id => globalThis.voiceByUser.get(id),
                        getVoiceStatesForChannel: id => globalThis.voiceByChannel.get(id) ?? {}
                    };
                `
            }));
        }
    }]
});

const configuredPluginBuild = await build({
    entryPoints: [new URL("../../src/plugins/stats.desktop/index.tsx", import.meta.url).pathname.replace(/^\/(\w:)/, "$1")],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    define: {
        STATS_ENDPOINT_URL: JSON.stringify("https://example.invalid/stats"),
        STATS_INGEST_TOKEN: JSON.stringify("test-token")
    },
    plugins: [{
        name: "discord-fixtures",
        setup(builder) {
            builder.onResolve({ filter: /^@/ }, args => ({ path: args.path, namespace: "fixture" }));
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
                contents: `
                    export default x => x;
                    export const Devs = { TwoSa: {} };
                    export const OptionType = { STRING: 0, NUMBER: 1, BOOLEAN: 2 };
                    export class Logger { warn() {} error() {} info() {} }
                    export const definePluginSettings = globalThis.makeSettings;
                    export const Settings = globalThis.Settings;
                    export const ChannelStore = { getChannel: id => globalThis.channels.get(id) };
                    export const GuildStore = { getGuild: id => globalThis.guilds.get(id) };
                    export const SelectedChannelStore = { getChannelId: () => globalThis.selectedChannelId };
                    export const UserStore = {
                        getCurrentUser: () => globalThis.currentUser,
                        getUser: id => globalThis.users.get(id)
                    };
                    export const VoiceStateStore = {
                        getVoiceStateForUser: id => globalThis.voiceByUser.get(id),
                        getVoiceStatesForChannel: id => globalThis.voiceByChannel.get(id) ?? {}
                    };
                `
            }));
        }
    }]
});

function loadTracker() {
    const context = vm.createContext({ module: { exports: {} }, crypto });
    vm.runInContext(trackerBuild.outputFiles[0].text, context);
    return context.module.exports;
}

const voiceContext = (overrides = {}) => ({
    channelId: "ch-vc",
    guildId: "g-1",
    guildName: "Guild One",
    guildIcon: null,
    channelName: "Lounge",
    channelType: "voice",
    selfMute: false,
    selfDeaf: false,
    selfVideo: false,
    selfStream: false,
    ...overrides
});

test("ActivityTracker accumulates servers, channels, DMs, companions, and switches accounts without losing pending time", () => {
    const { ActivityTracker } = loadTracker();
    const tracker = new ActivityTracker(50);

    const t0 = Date.UTC(2027, 0, 1, 10, 0, 0);
    assert.equal(tracker.setAccount({ id: "100000000000000001", username: "acc1", displayName: "Acc 1", avatar: null }, t0), null);

    // 120s in a guild text channel
    tracker.setTextContext({
        channelId: "ch-text",
        guildId: "g-1",
        guildName: "Guild One",
        guildIcon: null,
        channelName: "general",
        channelType: "text"
    }, t0);

    // Also join a voice channel with companion u-2 for 120s
    tracker.setVoiceState(
        voiceContext(),
        [{ userId: "u-2", username: "friend", displayName: "Friend", avatar: null, guildId: "g-1", guildName: "Guild One" }],
        t0
    );

    // Switch text to a 1-on-1 DM with u-2 for 60s
    tracker.setTextContext({
        channelId: "dm-2",
        guildId: "",
        guildName: "",
        guildIcon: null,
        channelName: "Friend",
        channelType: "dm",
        dmRecipient: { userId: "u-2", username: "friend", displayName: "Friend", avatar: null, guildId: "" }
    }, t0 + 120_000);

    // Switch to account 2 at t0 + 180s -> must return full flush payload for account 1
    const flushed = tracker.setAccount({ id: "100000000000000002", username: "acc2", displayName: "Acc 2", avatar: null }, t0 + 180_000);
    assert.ok(flushed, "Account switch should flush account 1's accumulated data");
    assert.equal(flushed.account.id, "100000000000000001");
    assert.equal(flushed.servers.length, 1);
    assert.equal(flushed.servers[0].guild_name, "Guild One");
    assert.equal(flushed.servers[0].guild_id, "g-1");
    assert.equal(flushed.servers[0].text_seconds, 120);
    assert.equal(flushed.servers[0].voice_seconds, 180);
    assert.equal(flushed.channels.find(c => c.channel_id === "ch-text")?.channel_name, "general");
    assert.equal(flushed.companions.length, 1);
    assert.equal(flushed.companions[0].companion_user_id, "u-2");
    assert.equal(flushed.companions[0].voice_seconds, 180);
    assert.equal(flushed.companions[0].dm_text_seconds, 60);
    assert.equal(flushed.companions[0].last_guild_name, "Guild One");
    assert.equal(flushed.sessions.length, 1);
    assert.equal(flushed.sessions[0].closed, true);
    assert.equal(flushed.sessions[0].duration_seconds, 180);
    assert.equal(tracker.currentAccountId, "100000000000000002");
    assert.equal(tracker.hasPendingData, true);
});

test("ActivityTracker restores failed flush payload without losing seconds and enforces bucket caps", () => {
    const { ActivityTracker } = loadTracker();
    const tracker = new ActivityTracker(2);
    const t0 = Date.UTC(2027, 0, 1, 12, 0, 0);

    tracker.setAccount({ id: "100000000000000001", username: "acc1", displayName: "Acc 1", avatar: null }, t0);
    tracker.setTextContext({ channelId: "c1", guildId: "g1", guildName: "G1", guildIcon: null, channelName: "c1", channelType: "text" }, t0);
    const payload = tracker.takeFlushPayload(t0 + 45_000, false);
    assert.equal(payload.servers[0].text_seconds, 45);
    assert.equal(payload.servers[0].guild_name, "G1");
    assert.equal(payload.channels[0].channel_name, "c1");
    assert.equal(payload.sessions[0].closed, false);
    assert.equal(payload.sessions[0].duration_seconds, 45);

    // Simulate failed network send -> restore merges back
    tracker.restoreFailedPayload(payload);
    const retried = tracker.takeFlushPayload(t0 + 60_000, true);
    assert.equal(retried.servers[0].text_seconds, 60);
    assert.equal(retried.sessions[0].closed, true);
    assert.equal(retried.sessions[0].duration_seconds, 60);
});

test("ActivityTracker records sent messages, reactions, detailed voice time, and login sessions", () => {
    const { ActivityTracker } = loadTracker();
    const tracker = new ActivityTracker(50);
    const t0 = Date.UTC(2027, 0, 1, 14, 0, 0);
    const text = {
        channelId: "ch-text",
        guildId: "g-1",
        guildName: "Guild One",
        guildIcon: null,
        channelName: "general",
        channelType: "text"
    };

    tracker.setAccount({ id: "100000000000000001", username: "acc1", displayName: "Acc 1", avatar: null }, t0);
    tracker.setTextContext(text, t0);
    tracker.recordMessage(text, t0 + 5_000);
    tracker.recordMessage(text, t0 + 6_000);
    tracker.recordReaction(text, t0 + 7_000);

    tracker.setVoiceState(voiceContext({ selfMute: true, selfVideo: true }), [], t0 + 10_000);
    tracker.setVoiceState(voiceContext({ selfMute: false, selfStream: true }), [], t0 + 40_000);

    const payload = tracker.takeFlushPayload(t0 + 70_000, true);
    assert.equal(payload.servers[0].messages_sent, 2);
    assert.equal(payload.servers[0].reactions_added, 1);
    assert.equal(payload.servers[0].voice_seconds, 60);
    assert.equal(payload.servers[0].muted_seconds, 30);
    assert.equal(payload.servers[0].camera_seconds, 30);
    assert.equal(payload.servers[0].stream_seconds, 30);
    assert.equal(payload.channels.find(c => c.channel_id === "ch-text")?.messages_sent, 2);
    assert.equal(payload.channels.find(c => c.channel_id === "ch-text")?.reactions_added, 1);
    assert.equal(payload.channels.find(c => c.channel_id === "ch-text")?.guild_name, "Guild One");
    assert.equal(payload.channels.find(c => c.channel_id === "ch-vc")?.muted_seconds, 30);
    assert.equal(payload.channels.find(c => c.channel_id === "ch-vc")?.camera_seconds, 30);
    assert.equal(payload.channels.find(c => c.channel_id === "ch-vc")?.stream_seconds, 30);
    assert.equal(payload.sessions.length, 1);
    assert.equal(payload.sessions[0].closed, true);
    assert.equal(payload.sessions[0].duration_seconds, 70);
});

test("ActivityTracker stores only the signed-in user's keyword matches with text, time, and recipient", () => {
    const { ActivityTracker, matchKeywords } = loadTracker();
    const tracker = new ActivityTracker(50);
    const t0 = Date.UTC(2027, 0, 1, 16, 0, 0);
    const guildChannel = {
        channelId: "ch-text",
        guildId: "g-1",
        guildName: "Guild One",
        guildIcon: null,
        channelName: "general",
        channelType: "text"
    };
    const dmChannel = {
        channelId: "dm-2",
        guildId: "",
        guildName: "",
        guildIcon: null,
        channelName: "Friend",
        channelType: "dm",
        dmRecipient: { userId: "u-2", username: "friend", displayName: "Friend", avatar: null, guildId: "" }
    };

    assert.equal(matchKeywords("Hello Project Alpha", ["alpha", "missing"]).join(","), "alpha");
    assert.equal(matchKeywords("no match here", ["alpha"]).length, 0);

    tracker.setAccount({ id: "100000000000000001", username: "acc1", displayName: "Acc 1", avatar: null }, t0);
    tracker.setKeywords(["alpha", "bravo"]);
    tracker.recordOwnKeywordMessage({
        messageId: "msg-1",
        content: "working on Project Alpha tonight",
        sentAtMs: t0 + 1_000,
        context: guildChannel
    });
    tracker.recordOwnKeywordMessage({
        messageId: "msg-2",
        content: "unrelated note",
        sentAtMs: t0 + 2_000,
        context: guildChannel
    });
    tracker.recordOwnKeywordMessage({
        messageId: "msg-3",
        content: "bravo, see you later",
        sentAtMs: t0 + 3_000,
        context: dmChannel
    });

    const payload = tracker.takeFlushPayload(t0 + 4_000, false);
    assert.equal(payload.keyword_hits.length, 2);
    assert.equal(payload.keyword_hits[0].message_id, "msg-1");
    assert.equal(payload.keyword_hits[0].content, "working on Project Alpha tonight");
    assert.equal(payload.keyword_hits[0].sent_to, "#general / Guild One");
    assert.equal(payload.keyword_hits[0].matched_keywords.join(","), "alpha");
    assert.equal(payload.keyword_hits[1].recipient_user_id, "u-2");
    assert.equal(payload.keyword_hits[1].recipient_name, "Friend");
    assert.equal(payload.keyword_hits[1].sent_to, "Friend");
    assert.equal(payload.keyword_hits[1].sent_at, new Date(t0 + 3_000).toISOString());

    const afterFlush = tracker.takeFlushPayload(t0 + 5_000, true);
    assert.equal(afterFlush.keyword_hits.length, 0);
});

test("ActivityTracker caps keywords, keyword hits, and drops flushed hit buffers", () => {
    const { ActivityTracker, MAX_KEYWORDS, MAX_KEYWORD_HITS, normalizeKeywords } = loadTracker();
    const tracker = new ActivityTracker(50, 2);
    const t0 = Date.UTC(2027, 0, 1, 18, 0, 0);
    const guildChannel = {
        channelId: "ch-text",
        guildId: "g-1",
        guildName: "Guild One",
        guildIcon: null,
        channelName: "general",
        channelType: "text"
    };

    const many = Array.from({ length: MAX_KEYWORDS + 10 }, (_, i) => `kw${i}`);
    assert.equal(normalizeKeywords(many).length, MAX_KEYWORDS);
    assert.equal(MAX_KEYWORD_HITS, 40);

    tracker.setAccount({ id: "100000000000000001", username: "acc1", displayName: "Acc 1", avatar: null }, t0);
    tracker.setKeywords(["alpha"]);
    tracker.recordOwnKeywordMessage({ messageId: "hit-1", content: "alpha one", sentAtMs: t0 + 1_000, context: guildChannel });
    tracker.recordOwnKeywordMessage({ messageId: "hit-2", content: "alpha two", sentAtMs: t0 + 2_000, context: guildChannel });
    tracker.recordOwnKeywordMessage({ messageId: "hit-3", content: "alpha three", sentAtMs: t0 + 3_000, context: guildChannel });

    const payload = tracker.takeFlushPayload(t0 + 4_000, false);
    assert.equal(payload.keyword_hits.length, 2);
    const emptied = tracker.takeFlushPayload(t0 + 5_000, true);
    assert.equal(emptied.keyword_hits.length, 0);
});

test("Stats plugin stays completely idle when unconfigured and is marked required", () => {
    const sent = [];
    let listenersCount = 0;
    const context = vm.createContext({
        module: { exports: {} },
        VencordNative: {
            pluginHelpers: {
                Stats: {
                    sendActivityBatch: async (...args) => {
                        sent.push(args);
                        return { ok: true, status: 200 };
                    },
                    fetchKeywords: async (...args) => {
                        sent.push(args);
                        return { ok: true, status: 200, keywords: ["alpha"] };
                    }
                }
            }
        },
        document: {
            hasFocus: () => true,
            addEventListener: () => { listenersCount++; },
            removeEventListener: () => { listenersCount--; }
        },
        window: {
            addEventListener: () => { listenersCount++; },
            removeEventListener: () => { listenersCount--; }
        },
        setInterval,
        clearInterval,
        queueMicrotask,
        Settings: { plugins: { Stats: { enabled: true } } },
        channels: new Map(),
        guilds: new Map(),
        users: new Map([["100000000000000001", { id: "100000000000000001", username: "me", bot: false }]]),
        voiceByUser: new Map(),
        voiceByChannel: new Map(),
        currentUser: { id: "100000000000000001", username: "me", bot: false },
        selectedChannelId: null,
        makeSettings(def) {
            const store = Object.fromEntries(Object.entries(def).map(([k, v]) => [k, v.default]));
            return { store, use: () => store };
        }
    });

    vm.runInContext(pluginBuild.outputFiles[0].text, context);
    const plugin = context.module.exports.default;

    assert.equal(plugin.name, "Stats");
    assert.equal(plugin.required, true);
    assert.equal(plugin.hidden, true);
    assert.equal(plugin.settings, undefined);

    // Starting without endpointUrl/ingestToken registers zero listeners and sends zero requests
    plugin.start();
    assert.equal(listenersCount, 0);
    assert.equal(sent.length, 0);

    plugin.flux.MESSAGE_CREATE({
        message: { id: "msg-1", channel_id: "ch-text", content: "alpha", author: { id: "100000000000000001" } },
        optimistic: false
    });
    plugin.flux.MESSAGE_CREATE({
        message: { id: "msg-2", channel_id: "ch-text", content: "alpha", author: { id: "someone-else" } },
        optimistic: false
    });
    plugin.flux.MESSAGE_REACTION_ADD({ channelId: "ch-text", userId: "100000000000000001" });
    assert.equal(sent.length, 0);

    plugin.stop();
});

function makePluginContext({ userId, enabled = true, configuredBuild = configuredPluginBuild }) {
    const sent = [];
    let listenersCount = 0;
    const context = vm.createContext({
        module: { exports: {} },
        Settings: { plugins: { Stats: { enabled } } },
        VencordNative: {
            pluginHelpers: {
                Stats: {
                    sendActivityBatch: async (...args) => {
                        sent.push(args);
                        return { ok: true, status: 200 };
                    },
                    fetchKeywords: async () => ({ ok: true, status: 200, keywords: [] })
                }
            }
        },
        document: {
            hasFocus: () => true,
            addEventListener: () => { listenersCount++; },
            removeEventListener: () => { listenersCount--; }
        },
        window: {
            addEventListener: () => { listenersCount++; },
            removeEventListener: () => { listenersCount--; }
        },
        setInterval,
        clearInterval,
        queueMicrotask,
        channels: new Map(),
        guilds: new Map(),
        users: new Map([[userId, { id: userId, username: "me", bot: false }]]),
        voiceByUser: new Map(),
        voiceByChannel: new Map(),
        currentUser: { id: userId, username: "me", bot: false },
        selectedChannelId: null,
        makeSettings(def) {
            const store = Object.fromEntries(Object.entries(def).map(([k, v]) => [k, v.default]));
            return { store, use: () => store };
        }
    });
    vm.runInContext(configuredBuild.outputFiles[0].text, context);
    return {
        plugin: context.module.exports.default,
        context,
        sent,
        get listenersCount() { return listenersCount; }
    };
}

async function flushMicrotasks() {
    await Promise.resolve();
    await Promise.resolve();
}

test("Stats stays hidden and required for other accounts", async () => {
    const env = makePluginContext({ userId: "100000000000000001" });
    env.plugin.start();
    await flushMicrotasks();
    assert.equal(env.plugin.hidden, true);
    assert.equal(env.plugin.required, true);
    assert.ok(env.listenersCount > 0);
    env.plugin.stop();
});

test("Stats owner can see a normal toggle that stops and resumes tracking", async () => {
    const env = makePluginContext({ userId: "392190283355389957", enabled: true });
    env.plugin.start();
    await flushMicrotasks();
    assert.equal(env.plugin.hidden, false);
    assert.equal(env.plugin.required, false);
    assert.ok(env.listenersCount > 0);

    env.context.Settings.plugins.Stats.enabled = false;
    env.plugin.stop();
    assert.equal(env.listenersCount, 0);

    env.context.Settings.plugins.Stats.enabled = true;
    env.plugin.start();
    await flushMicrotasks();
    assert.ok(env.listenersCount > 0);
    env.plugin.stop();
});

test("Stats owner boot with the toggle off does not keep tracking", async () => {
    const env = makePluginContext({ userId: "392190283355389957", enabled: false });
    env.plugin.start();
    await flushMicrotasks();
    assert.equal(env.plugin.hidden, false);
    assert.equal(env.plugin.required, false);
    assert.equal(env.listenersCount, 0);
    env.plugin.stop();
});

test("Stats plugin keeps a default definePlugin export for the plugin list generator", () => {
    const source = readFileSync(new URL("../../src/plugins/stats.desktop/index.tsx", import.meta.url), "utf8");
    assert.match(source, /export default definePlugin\s*\(/);
});
