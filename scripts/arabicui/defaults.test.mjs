/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const result = await build({
    stdin: {
        contents: 'export * from "./src/utils/arabicUiDefaults.ts"; export { SettingsStore } from "./src/shared/SettingsStore.ts";',
        resolveDir: fileURLToPath(new URL("../../", import.meta.url)),
        loader: "ts"
    },
    bundle: true, write: false, format: "esm", platform: "node"
});
const { applyArabicUiDefaultsV1, ARABIC_UI_DEFAULTS_V1, SettingsStore } = await import(
    "data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64")
);
const desktop = Object.fromEntries(ARABIC_UI_DEFAULTS_V1.map(name => [name, {}]));

test("the agreed one-time rollout keeps its exact plugin list", () => {
    assert.deepEqual([...ARABIC_UI_DEFAULTS_V1], [
        "BetterYouTubeEmbeds", "BetterSettings", "CharacterCounter"
    ]);
});

test("rollout enables the agreed plugins and leaves disabled-by-default plugins off", () => {
    const disabledByDefault = [
        "ArabicUI", "RTL", "HideDMs", "FixImagesQuality",
        "ValidReply", "PermissionsViewer", "ReviewDB", "ImageZoom"
    ];
    const state = {
        plugins: Object.fromEntries([...ARABIC_UI_DEFAULTS_V1, ...disabledByDefault].map(name => [name, { enabled: false, isFavorite: true }])),
        themeLinks: ["custom-theme"],
    };
    state.plugins.HideDMs.hidden = false;
    applyArabicUiDefaultsV1(state, {
        ...desktop,
        ...Object.fromEntries(disabledByDefault.map(name => [name, {}]))
    });
    for (const name of ARABIC_UI_DEFAULTS_V1) {
        assert.equal(state.plugins[name].enabled, true);
        assert.equal(state.plugins[name].isFavorite, true);
    }
    assert.equal(state.plugins.HideDMs.hidden, false);
    for (const name of disabledByDefault) {
        assert.equal(state.plugins[name].enabled, false);
    }
    assert.deepEqual(state.themeLinks, ["custom-theme"]);
});

test("saved migration survives restart without overriding subsequent user choices or writing again", () => {
    const store = new SettingsStore({ plugins: {} });
    let saved;
    store.addGlobalChangeListener(data => { saved = JSON.stringify(data); });
    applyArabicUiDefaultsV1(store.store, desktop);
    assert.equal(JSON.parse(saved).arabicUiDefaultsV1Applied.length, ARABIC_UI_DEFAULTS_V1.length);
    for (const name of ARABIC_UI_DEFAULTS_V1) store.store.plugins[name].enabled = false;

    const restored = new SettingsStore(JSON.parse(saved));
    let writes = 0;
    restored.addGlobalChangeListener(() => writes++);
    applyArabicUiDefaultsV1(restored.store, desktop);
    for (const name of ARABIC_UI_DEFAULTS_V1) assert.equal(restored.store.plugins[name].enabled, false);
    assert.equal(writes, 0);
});

test("browser skips desktop-only plugins and migrates them once when available later", () => {
    const browser = { ...desktop };
    delete browser.BetterYouTubeEmbeds;
    const state = { plugins: {} };
    applyArabicUiDefaultsV1(state, browser);
    assert.equal(state.plugins.BetterYouTubeEmbeds, undefined);
    assert.equal(state.arabicUiDefaultsV1Applied.includes("BetterYouTubeEmbeds"), false);
    state.plugins.CharacterCounter.enabled = false;
    applyArabicUiDefaultsV1(state, desktop);
    assert.equal(state.plugins.BetterYouTubeEmbeds.enabled, true);
    assert.equal(state.plugins.CharacterCounter.enabled, false);
    state.plugins.BetterYouTubeEmbeds.enabled = false;
    applyArabicUiDefaultsV1(state, desktop);
    assert.equal(state.plugins.BetterYouTubeEmbeds.enabled, false);
});

test("initial migration writes arabicUiDefaultsV1Applied once after the loop", () => {
    const store = new SettingsStore({ plugins: {} });
    const paths = [];
    store.addGlobalChangeListener((_data, path) => paths.push(path));
    applyArabicUiDefaultsV1(store.store, desktop);
    assert.equal(paths.filter(path => path === "arabicUiDefaultsV1Applied").length, 1);
});

test("already-migrated empty plugins map does not re-enable or write", () => {
    const store = new SettingsStore({
        plugins: {},
        arabicUiDefaultsV1Applied: [...ARABIC_UI_DEFAULTS_V1]
    });
    let writes = 0;
    store.addGlobalChangeListener(() => writes++);
    applyArabicUiDefaultsV1(store.store, desktop);
    assert.equal(writes, 0);
    for (const name of ARABIC_UI_DEFAULTS_V1) {
        assert.equal(store.store.plugins[name], undefined);
    }
});

test("malformed arabicUiDefaultsV1Applied and missing plugins object are recovered safely", () => {
    const state = { arabicUiDefaultsV1Applied: "corrupted" };
    applyArabicUiDefaultsV1(state, desktop);
    assert.equal(Array.isArray(state.arabicUiDefaultsV1Applied), true);
    assert.equal(state.arabicUiDefaultsV1Applied.length, ARABIC_UI_DEFAULTS_V1.length);
    for (const name of ARABIC_UI_DEFAULTS_V1) {
        assert.equal(state.plugins[name].enabled, true);
    }
});
