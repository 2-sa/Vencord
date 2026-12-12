/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { auditTranslations } from "./audit-translations.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const translations = JSON.parse(readFileSync(new URL("../../src/plugins/arabicDiscord/ar.json", import.meta.url), "utf8"));

test("Arabic UI copy avoids recurring auxiliary verbs and translation calques", () => {
    const discouraged = [
        /(?:^|[\s،؛.!؟])(?:تم|تمت|يتم|تتم|سيتم|ستتم)\s/u,
        /(?:^|\s)(?:يرجى|يُرجى|الرجاء|للقيام بذلك|من خلال)\s/u,
        /(?:^|\s)(?:يقوم|تقوم|قم)\s+ب/u,
        /(?:^|\s)(?:عن طريق|عندك)(?=\s|[،.!؟]|$)/u,
        /(?:بشكل|بصورة)\s+(?:تلقائي|مؤقت|نهائي|مستمر|منفصل)/u,
        /(?:الخاص|الخاصة)\s+(?:بك|بهم|بها|بي)(?=\s|[،.!؟]|$)/u
    ];
    const violations = Object.entries(translations)
        .filter(([, value]) => discouraged.some(pattern => pattern.test(value)))
        .map(([key, value]) => `${key}: ${value}`);
    assert.deepEqual(violations, [], violations.join("\n"));
});

test("editorial changes preserve interpolation placeholders", () => {
    const placeholders = value => [...value.matchAll(/\{\{?\w+\}?\}/g)].map(match => match[0]).sort();
    for (const [key, value] of Object.entries(translations)) {
        assert.deepEqual(placeholders(value), placeholders(key), `Placeholders in ${key}`);
    }
});

test("case and apostrophe variants keep consistent Arabic copy", () => {
    assert.deepEqual(auditTranslations(JSON.stringify(translations)).conflictingVariants, []);
});

test("plugin names from definePlugin stay untranslated in ar.json", () => {
    const pluginsDir = path.join(root, "src/plugins");
    const translatedPluginNames = [];
    for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        for (const indexFile of ["index.ts", "index.tsx"]) {
            const fullPath = path.join(pluginsDir, entry.name, indexFile);
            if (!existsSync(fullPath)) continue;
            const match = readFileSync(fullPath, "utf8").match(/definePlugin\s*\(\s*\{[\s\S]*?\bname\s*:\s*["']([^"']+)["']/);
            if (match && Object.hasOwn(translations, match[1])) {
                translatedPluginNames.push(`${match[1]} -> ${translations[match[1]]}`);
            }
        }
    }
    assert.deepEqual(translatedPluginNames, [], `Plugin names must stay untranslated:\n${translatedPluginNames.join("\n")}`);
});
