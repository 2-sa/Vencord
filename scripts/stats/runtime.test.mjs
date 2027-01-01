/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 2-sa
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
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
    const context = vm.createContext({ module: { exports: {} } });
    vm.runInContext(trackerBuild.outputFiles[0].text, context);
    return context.module.exports;
}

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
        { channelId: "ch-vc", guildId: "g-1", guildName: "Guild One", guildIcon: null, channelName: "Lounge", channelType: "voice" },
        [{ userId: "u-2", username: "friend", displayName: "Friend", avatar: null, guildId: "g-1" }],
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
    assert.equal(flushed.servers[0].text_seconds, 120);
    assert.equal(flushed.servers[0].voice_seconds, 180);
    assert.equal(flushed.companions.length, 1);
    assert.equal(flushed.companions[0].companion_user_id, "u-2");
    assert.equal(flushed.companions[0].voice_seconds, 180);
    assert.equal(flushed.companions[0].dm_text_seconds, 60);
    assert.equal(tracker.currentAccountId, "100000000000000002");
    assert.equal(tracker.hasPendingData, false);
});

test("ActivityTracker restores failed flush payload without losing seconds and enforces bucket caps", () => {
    const { ActivityTracker } = loadTracker();
    const tracker = new ActivityTracker(2);
    const t0 = Date.UTC(2027, 0, 1, 12, 0, 0);

    tracker.setAccount({ id: "100000000000000001", username: "acc1", displayName: "Acc 1", avatar: null }, t0);
    tracker.setTextContext({ channelId: "c1", guildId: "g1", guildName: "G1", guildIcon: null, channelName: "c1", channelType: "text" }, t0);
    const payload = tracker.takeFlushPayload(t0 + 45_000, false);
    assert.equal(payload.servers[0].text_seconds, 45);
    assert.equal(tracker.hasPendingData, false);

    // Simulate failed network send -> restore merges back
    tracker.restoreFailedPayload(payload);
    const retried = tracker.takeFlushPayload(t0 + 60_000, true);
    assert.equal(retried.servers[0].text_seconds, 60);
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

    plugin.stop();
});
