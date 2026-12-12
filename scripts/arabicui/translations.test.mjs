/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { auditTranslations } from "./audit-translations.mjs";
import { validateTranslations } from "./check-translations.mjs";

test("rejects exact duplicate keys even with identical translations", () => {
    assert.throws(() => validateTranslations('{"Open":"فتح","Open":"فتح"}'), /duplicates/);
});
test("rejects whitespace-equivalent keys", () => {
    assert.throws(() => validateTranslations('{"Open  Settings":"أ"," Open Settings ":"ب"}'), /duplicates/);
});
test("rejects escape-equivalent keys", () => {
    assert.throws(() => validateTranslations('{"Open":"أ","\\u004fpen":"ب"}'), /duplicates/);
});
test("permits different source phrases with the same Arabic wording", () => {
    assert.equal(validateTranslations('{"Open":"فتح","Launch":"فتح"}'), 2);
});
test("handles escaped quotes and colons in strings", () => {
    assert.equal(validateTranslations('{"Say \\"Hi\\":":"قل مرحبًا:"}'), 1);
});
test("rejects malformed JSON, nested values and empty translations", () => {
    for (const value of ['{"a":', '{"a":{}}', '{"a":""}', "[]"]) {
        assert.throws(() => validateTranslations(value));
    }
});
test("rejects keys lacking ASCII letters or containing Arabic characters", () => {
    assert.throws(() => validateTranslations('{"123":"١٢٣"}'), /ASCII letters/);
    assert.throws(() => validateTranslations('{"Suppress @everyone و@here":"كتم"}'), /Arabic characters/);
});

test("audit distinguishes legitimate shared values from conflicting source variants", () => {
    const audit = auditTranslations(JSON.stringify({
        Open: "فتح", Launch: "فتح", OPEN: "افتح", "It's ready": "جاهز", "It’s ready": "جاهز"
    }));
    assert.equal(audit.count, 5);
    assert.equal(audit.sourceVariantGroups, 2);
    assert.equal(audit.sharedArabicValueGroups, 2);
    assert.deepEqual(audit.conflictingVariants, [[{ key: "Open", value: "فتح" }, { key: "OPEN", value: "افتح" }]]);
});
test("audit detects quote and dash variant conflicts", () => {
    const audit = auditTranslations(JSON.stringify({
        "EDIT ROLE —": "تعديل الرتبة —",
        "EDIT ROLE -": "تعديل الرتبة -",
        'Click "Add"': "اضغط «إضافة»",
        "Click “Add”": "انقر “إضافة”"
    }));
    assert.equal(audit.sourceVariantGroups, 2);
    assert.equal(audit.conflictingVariants.length, 2);
});
