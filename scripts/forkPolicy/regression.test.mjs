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
import vm from "node:vm";

import ts from "typescript";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = file => readFileSync(path.join(root, file), "utf8");

function sourceFiles(directory) {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(directory, entry.name);
        return entry.isDirectory() ? sourceFiles(file) : /\.(?:[cm]?[jt]sx?|css|html)$/.test(entry.name) ? [file] : [];
    });
}

test("removed service hosts stay absent from shipped source", () => {
    const hosts = /badges\.vencord\.dev|(?:ugc\.)?decor\.fieryflames\.dev|usrbg\.is-hardly\.online/i;
    const offenders = sourceFiles(path.join(root, "src"))
        .filter(file => hosts.test(readFileSync(file, "utf8")))
        .map(file => path.relative(root, file));
    assert.deepEqual(offenders, [], "Upstream restored a removed service; remove its requests before release");
});

test("Decor and USRBG cannot be restored to the plugin registry by an upstream merge", () => {
    for (const plugin of ["decor", "usrbg"]) {
        assert.equal(existsSync(path.join(root, "src/plugins", plugin)), false, `${plugin} must remain removed`);
    }
    const restored = sourceFiles(path.join(root, "src/plugins"))
        .filter(file => /\bname\s*:\s*["'`](?:Decor|USRBG)["'`]/.test(readFileSync(file, "utf8")));
    assert.deepEqual(restored, [], "Removed plugin was restored under another filename");
});

test("CSP allows VenCloud without restoring the wildcard for developer services", () => {
    const csp = read("src/main/csp/index.ts");
    assert.doesNotMatch(csp, /\*\.vencord\.dev/);
    assert.match(csp, /["']api\.vencord\.dev["']\s*:\s*ConnectSrc/);
});

test("patchInstaller rewrites all upstream Vencord and vencord.dev links to the ArabicUI fork", () => {
    const patcher = read("scripts/build/patchInstaller.py");
    for (const expected of [
        "2-sa/Vencord",
        "https://vencord-2-sa.vercel.app",
        "ArabicUI-Vencord-macOS-Universal.dmg",
        "patch_constants",
        "patch_self_updater",
        "patch_gui",
        "patch_cli",
        "assert_no_upstream_links",
        "github.com/Vendicated/Vencord",
        "github.com/Vencord/Installer",
        "vencord.dev"
    ]) {
        assert.equal(patcher.includes(expected), true, `Missing ${expected} in patchInstaller.py`);
    }
});

// Render the real settings component with Discord services stubbed. This catches
// the upstream card returning even if its helper or image constants are renamed.
const settingsCode = ts.transpileModule(read("src/components/settings/tabs/vencord/index.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React }
}).outputText;

for (const donor of [false, true]) {
    for (const contributor of [false, true]) {
        test(`settings omit donation cards (donor=${donor}, contributor=${contributor})`, () => {
            const h = (type, props, ...children) => ({ type, props: props ?? {}, children });
            const exports = {};
            const services = {
                React: { createElement: h },
                useMemo: fn => fn(),
                UserStore: { getCurrentUser: () => ({ id: "fixture-user" }) },
                isDonor: () => donor,
                isPluginDev: () => contributor,
                wrapTab: component => component,
                SpecialCard: "SpecialCard",
                Forms: { FormTitle: "FormTitle", FormText: "FormText" },
                Margins: {},
            };
            vm.runInNewContext(settingsCode, {
                exports,
                require: () => services,
                IS_DEV: false,
                IS_WEB: false,
                IS_WINDOWS: true,
                IS_DISCORD_DESKTOP: true,
            });
            const tree = exports.default();
            const cards = [];
            function visit(node) {
                if (!node || typeof node !== "object") return;
                if (Array.isArray(node)) return node.forEach(visit);
                if (node.type === "SpecialCard") cards.push(node.props.title);
                visit(node.children);
            }
            visit(tree);
            assert.deepEqual(cards, contributor ? ["Contributions"] : []);
            assert.doesNotMatch(JSON.stringify(tree), /Support the Project|Thank you for donating|supporting the development of Vencord by donating/);
        });
    }
}

test("AddonCard reserves two lines with min-height: 2lh for Arabic descriptions", () => {
    const css = read("src/components/settings/AddonCard.css");
    assert.match(css, /\.vc-addon-note\s*\{[^}]*min-height:\s*2lh;/s);
    assert.match(css, /\.vc-addon-note\s*\{[^}]*line-clamp:\s*2;/s);
});

test("RTL stylesheet keeps profiles, horizontal sliders, and guild rail LTR", () => {
    const css = read("src/plugins/rtl/style.css");
    assert.match(css, /\[class\*="guilds_"\]\s*\{[^}]*direction:\s*ltr;/s);
    assert.match(css, /\[role="slider"\]\[aria-orientation="horizontal"\]\s*\{[^}]*direction:\s*ltr;/s);
    assert.match(css, /\[role="dialog"\]:has\(main\[class\*="profile_"\]\)[\s\S]*?direction:\s*ltr;/);
});

test("download website points to 2-sa/Vencord releases and expected installer assets", () => {
    const appJs = read("website/app.js");
    assert.ok(appJs.includes("https://api.github.com/repos/2-sa/Vencord/releases/latest"));
    assert.ok(appJs.includes("VencordInstaller.exe"));
    assert.ok(appJs.includes("ArabicUI-Vencord-macOS-Universal.dmg"));
});

test("website GitHub blob/tree links resolve to existing repository paths", () => {
    for (const file of ["website/index.html", "website/llms.txt"]) {
        const content = read(file);
        for (const match of content.matchAll(/https:\/\/github\.com\/2-sa\/Vencord\/(?:blob|tree)\/main\/([^\s"'<>)]+)/g)) {
            assert.equal(existsSync(path.join(root, match[1])), true, `Broken repo link in ${file}: ${match[0]}`);
        }
    }
});

test("fork-owned source files avoid raw console calls and TODO/FIXME stubs", () => {
    const forkFiles = [
        "src/plugins/arabicDiscord/index.tsx",
        "src/plugins/rtl/index.ts",
        "src/plugins/hideDms/index.tsx",
        "src/plugins/replyTime/index.tsx",
        "src/plugins/replyTime/tracker.ts",
        "src/plugins/stats.desktop/index.tsx",
        "src/plugins/stats.desktop/tracker.ts",
        "src/plugins/stats.desktop/native.ts",
        "src/utils/arabicUiDefaults.ts"
    ];
    for (const file of forkFiles) {
        const content = read(file);
        assert.doesNotMatch(content, /\bconsole\./, `Use Logger instead of raw console.* in ${file}`);
        assert.doesNotMatch(content, /\b(?:TODO|FIXME|XXX)\b/, `Remove TODO/FIXME/XXX stub in ${file}`);
    }
});
