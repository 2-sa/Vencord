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

const pluginBuild = await build({
    entryPoints: [new URL("../../src/plugins/replyTime/index.tsx", import.meta.url).pathname.replace(/^\/(\w:)/, "$1")],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    jsx: "transform",
    jsxFactory: "h",
    plugins: [{
        name: "discord-fixtures",
        setup(builder) {
            builder.onResolve({ filter: /^@/ }, args => ({ path: args.path, namespace: "fixture" }));
            builder.onResolve({ filter: /\.css(?:\?managed)?$/ }, args => ({ path: args.path, namespace: "css" }));
            builder.onLoad({ filter: /.*/, namespace: "css" }, () => ({ contents: 'export default "reply-time-style";' }));
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
                contents: `
                    export default x => x;
                    export const Devs = { TwoSa: {} };
                    export const OptionType = { BOOLEAN: 0, NUMBER: 1, SELECT: 2 };
                    export const definePluginSettings = globalThis.makeSettings;
                    export const isPluginEnabled = name => globalThis.enabledPlugins.has(name);
                    export const addMessageDecoration = (id, fn) => globalThis.decorations.set(id, fn);
                    export const removeMessageDecoration = id => globalThis.decorations.delete(id);
                    export const ChannelStore = { getChannel: id => globalThis.channels.get(id) };
                    export const UserStore = {
                        getCurrentUser: () => globalThis.currentUser,
                        getUser: id => globalThis.users.get(id)
                    };
                `
            }));
        }
    }]
});

const trackerBuild = await build({
    entryPoints: [new URL("../../src/plugins/replyTime/tracker.ts", import.meta.url).pathname.replace(/^\/(\w:)/, "$1")],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node"
});

function loadTrackerModule() {
    const context = vm.createContext({ module: { exports: {} } });
    vm.runInContext(trackerBuild.outputFiles[0].text, context);
    return context.module.exports;
}

function createPluginFixture({ arabicEnabled = true } = {}) {
    const decorations = new Map();
    const channels = new Map([
        ["dm-1", { id: "dm-1", isDM: () => true, recipients: ["other-1"] }],
        ["dm-bot", { id: "dm-bot", isDM: () => true, recipients: ["bot-1"] }],
        ["guild-1", { id: "guild-1", isDM: () => false, recipients: [] }]
    ]);
    const users = new Map([
        ["me-1", { id: "me-1", bot: false }],
        ["other-1", { id: "other-1", bot: false }],
        ["bot-1", { id: "bot-1", bot: true }]
    ]);
    const enabledPlugins = new Set(arabicEnabled ? ["ArabicUI"] : []);

    let settingsStore;
    const context = vm.createContext({
        module: { exports: {} },
        decorations,
        channels,
        users,
        enabledPlugins,
        currentUser: users.get("me-1"),
        h: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        makeSettings(def) {
            const initial = {};
            for (const [key, option] of Object.entries(def)) {
                if ("default" in option) initial[key] = option.default;
                else if (Array.isArray(option.options)) {
                    initial[key] = option.options.find(o => o.default)?.value ?? option.options[0]?.value;
                }
            }
            settingsStore = initial;
            return { store: settingsStore, use: () => settingsStore };
        }
    });

    vm.runInContext(pluginBuild.outputFiles[0].text, context);
    const plugin = context.module.exports.default;

    function render(channelId, messageId) {
        const decorator = decorations.get("ReplyTime");
        assert.ok(decorator, "ReplyTime decoration should be registered");
        const el = decorator({ channel: channels.get(channelId), message: { id: messageId } });
        if (!el) return null;
        return typeof el.type === "function" ? el.type(el.props) : el;
    }

    return { plugin, settingsStore, decorations, enabledPlugins, channels, render };
}

test("SessionReplyTracker tracks live DM turn switches, burst anchors, and enforces memory caps", () => {
    const { SessionReplyTracker } = loadTrackerModule();
    const tracker = new SessionReplyTracker(2, 3);

    const t0 = Date.UTC(2026, 11, 29, 10, 0, 0);
    // Burst of 2 messages from me
    assert.equal(tracker.recordMessage({ id: "m1", channelId: "c1", authorId: "me", timestampMs: t0, isSelf: true }), null);
    assert.equal(tracker.recordMessage({ id: "m2", channelId: "c1", authorId: "me", timestampMs: t0 + 120_000, isSelf: true }), null);

    // Other person replies 10m after m1 (8m after m2)
    const reply = tracker.recordMessage({ id: "m3", channelId: "c1", authorId: "them", timestampMs: t0 + 600_000, isSelf: false });
    assert.deepEqual({ ...reply }, {
        channelId: "c1",
        isSelfReply: false,
        firstOriginMs: t0,
        lastOriginMs: t0 + 120_000,
        replyMs: t0 + 600_000
    });

    // Consecutive message from the other person does not get a badge
    assert.equal(tracker.recordMessage({ id: "m4", channelId: "c1", authorId: "them", timestampMs: t0 + 630_000, isSelf: false }), null);

    // Duplicate message dispatch is ignored
    assert.deepEqual(tracker.recordMessage({ id: "m3", channelId: "c1", authorId: "them", timestampMs: t0 + 600_000, isSelf: false }), reply);

    // Memory caps: maxChannels = 2, maxReplies = 3
    tracker.recordMessage({ id: "c2-1", channelId: "c2", authorId: "me", timestampMs: t0, isSelf: true });
    tracker.recordMessage({ id: "c2-2", channelId: "c2", authorId: "them", timestampMs: t0 + 60_000, isSelf: false });
    tracker.recordMessage({ id: "c3-1", channelId: "c3", authorId: "me", timestampMs: t0, isSelf: true });
    tracker.recordMessage({ id: "c3-2", channelId: "c3", authorId: "them", timestampMs: t0 + 60_000, isSelf: false });
    assert.equal(tracker.channelCount, 2);

    tracker.recordMessage({ id: "c3-3", channelId: "c3", authorId: "me", timestampMs: t0 + 120_000, isSelf: true });
    assert.equal(tracker.replyCount, 3);
    assert.equal(tracker.getTiming("m3"), undefined, "Oldest reply should be evicted once cap is exceeded");
});

test("Arabic and English duration formatting handles duals, plurals, and instant replies", () => {
    const { formatShortReplyLabel, formatDetailedDuration } = loadTrackerModule();

    assert.equal(formatShortReplyLabel(400, true), "· فورًا");
    assert.equal(formatShortReplyLabel(400, false), "· instantly");
    assert.equal(formatShortReplyLabel(2_000, true), "· بعد ثانيتين");
    assert.equal(formatShortReplyLabel(120_000, true), "· بعد دقيقتين");
    assert.equal(formatShortReplyLabel(720_000, true), "· بعد 12 د");
    assert.equal(formatShortReplyLabel(7_200_000, true), "· بعد ساعتين");
    assert.equal(formatShortReplyLabel(7_200_000, false), "· in 2h");
    assert.equal(formatShortReplyLabel(172_800_000, true), "· بعد يومين");

    assert.equal(formatDetailedDuration(750_000, true), "12 دقيقة و30 ثانية");
    assert.equal(formatDetailedDuration(7_320_000, true), "ساعتين ودقيقتين");
    assert.equal(formatDetailedDuration(750_000, false), "12 minutes, 30 seconds");
});

test("ReplyTime tracks live 1-on-1 DMs only, ignores old/non-DM/system/bot messages, and respects settings", () => {
    const { plugin, settingsStore, enabledPlugins, render } = createPluginFixture({ arabicEnabled: true });
    plugin.start();

    const base = Date.UTC(2026, 11, 29, 12, 0, 0);

    // Old / untracked message returns null immediately
    assert.equal(render("dm-1", "old-msg"), null);

    // Non-DM message is ignored
    plugin.flux.MESSAGE_CREATE({
        optimistic: false,
        message: { id: "g1", channel_id: "guild-1", type: 0, author: { id: "me-1", bot: false }, timestamp: new Date(base).toISOString() }
    });
    plugin.flux.MESSAGE_CREATE({
        optimistic: false,
        message: { id: "g2", channel_id: "guild-1", type: 0, author: { id: "other-1", bot: false }, timestamp: new Date(base + 60_000).toISOString() }
    });
    assert.equal(render("guild-1", "g2"), null);

    // Bot DM is ignored by default
    plugin.flux.MESSAGE_CREATE({
        optimistic: false,
        message: { id: "b1", channel_id: "dm-bot", type: 0, author: { id: "me-1", bot: false }, timestamp: new Date(base).toISOString() }
    });
    plugin.flux.MESSAGE_CREATE({
        optimistic: false,
        message: { id: "b2", channel_id: "dm-bot", type: 0, author: { id: "bot-1", bot: true }, timestamp: new Date(base + 5_000).toISOString() }
    });
    assert.equal(render("dm-bot", "b2"), null);

    // Live 1-on-1 DM: me sends 2 messages (plus 1 optimistic and 1 system call message that must be ignored)
    plugin.flux.MESSAGE_CREATE({
        optimistic: true,
        message: { id: "opt-1", channel_id: "dm-1", type: 0, author: { id: "me-1", bot: false }, timestamp: new Date(base - 10_000).toISOString() }
    });
    plugin.flux.MESSAGE_CREATE({
        optimistic: false,
        message: { id: "d1", channel_id: "dm-1", type: 0, author: { id: "me-1", bot: false }, timestamp: new Date(base).toISOString() }
    });
    plugin.flux.MESSAGE_CREATE({
        optimistic: false,
        message: { id: "d2", channel_id: "dm-1", type: 0, author: { id: "me-1", bot: false }, timestamp: new Date(base + 180_000).toISOString() }
    });
    plugin.flux.MESSAGE_CREATE({
        optimistic: false,
        message: { id: "sys-1", channel_id: "dm-1", type: 3, author: { id: "other-1", bot: false }, timestamp: new Date(base + 240_000).toISOString() }
    });

    // Other replies 12m after d1 (9m after d2)
    plugin.flux.MESSAGE_CREATE({
        optimistic: false,
        message: { id: "d3", channel_id: "dm-1", type: 0, author: { id: "other-1", bot: false }, timestamp: new Date(base + 720_000).toISOString() }
    });

    // Default: hover-only class, anchor=first, Arabic label
    let badge = render("dm-1", "d3");
    assert.equal(badge.type, "span");
    assert.equal(badge.props.className, "vc-reply-time vc-reply-time-hover");
    assert.deepEqual(badge.children, ["· بعد 12 د"]);
    assert.match(badge.props.title, /^الرد بعد 12 دقيقة/);

    // Switch anchor to "last" -> updates dynamically to 9m
    settingsStore.anchor = "last";
    badge = render("dm-1", "d3");
    assert.deepEqual(badge.children, ["· بعد 9 د"]);

    // Disable hover-only -> plain muted class
    settingsStore.showOnHoverOnly = false;
    badge = render("dm-1", "d3");
    assert.equal(badge.props.className, "vc-reply-time");

    // Disable ArabicUI -> switches automatically to English
    enabledPlugins.delete("ArabicUI");
    badge = render("dm-1", "d3");
    assert.deepEqual(badge.children, ["· in 9m"]);

    // Direction filter: mine only hides their reply
    settingsStore.direction = "mine";
    assert.equal(render("dm-1", "d3"), null);

    // Min/max filter checks
    settingsStore.direction = "both";
    settingsStore.minMinutes = 10;
    assert.equal(render("dm-1", "d3"), null);
    settingsStore.minMinutes = 0;

    // MESSAGE_DELETE and stop() clear memory cleanly
    plugin.flux.MESSAGE_DELETE({ id: "d3" });
    assert.equal(render("dm-1", "d3"), null);

    plugin.stop();
    assert.equal(plugin.flux !== undefined, true);
});

test("ReplyTime stylesheet stays unobtrusive with hover-only opacity reveal", () => {
    const css = readFileSync(new URL("../../src/plugins/replyTime/style.css", import.meta.url), "utf8");
    assert.match(css, /\.vc-reply-time\s*\{[^}]*color:\s*var\(--text-muted\);/s);
    assert.match(css, /\.vc-reply-time-hover\s*\{[^}]*opacity:\s*0;/s);
    assert.match(css, /\[class\*="message_"\]:hover\s+\.vc-reply-time-hover/);
});
