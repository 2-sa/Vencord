/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 2-sa
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IpcMainInvokeEvent } from "electron";

export interface StatsSendResult {
    ok: boolean;
    status: number;
    error?: string;
}

export interface StatsKeywordResult {
    ok: boolean;
    status: number;
    keywords?: string[];
    error?: string;
}

function isAllowedEndpoint(url: string): boolean {
    try {
        const parsed = new URL(url);
        if (parsed.protocol === "https:") return true;
        return parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
    } catch {
        return false;
    }
}

export async function sendActivityBatch(
    _: IpcMainInvokeEvent,
    endpointUrl: string,
    token: string,
    payloadJson: string
): Promise<StatsSendResult> {
    const trimmedUrl = endpointUrl.trim();
    const trimmedToken = token.trim();

    if (!isAllowedEndpoint(trimmedUrl) || !trimmedToken) {
        return { ok: false, status: 0, error: "Invalid endpoint URL or token" };
    }

    try {
        const res = await fetch(trimmedUrl, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${trimmedToken}`
            },
            body: payloadJson,
            signal: AbortSignal.timeout(10_000)
        });

        if (!res.ok) {
            return { ok: false, status: res.status, error: (await res.text()).slice(0, 200) };
        }

        return { ok: true, status: res.status };
    } catch (err) {
        return { ok: false, status: -1, error: String(err).slice(0, 200) };
    }
}

export async function fetchKeywords(
    _: IpcMainInvokeEvent,
    endpointUrl: string,
    token: string
): Promise<StatsKeywordResult> {
    const trimmedUrl = endpointUrl.trim();
    const trimmedToken = token.trim();

    if (!isAllowedEndpoint(trimmedUrl) || !trimmedToken) {
        return { ok: false, status: 0, error: "Invalid endpoint URL or token" };
    }

    try {
        const res = await fetch(trimmedUrl, {
            method: "GET",
            headers: {
                "Authorization": `Bearer ${trimmedToken}`
            },
            signal: AbortSignal.timeout(10_000)
        });

        if (!res.ok) {
            return { ok: false, status: res.status, error: (await res.text()).slice(0, 200) };
        }

        const body = await res.json() as { keywords?: unknown; };
        const keywords = Array.isArray(body?.keywords)
            ? body.keywords.filter((item): item is string => typeof item === "string").map(item => item.trim().slice(0, 64)).filter(Boolean).slice(0, 64)
            : [];
        return { ok: true, status: res.status, keywords };
    } catch (err) {
        return { ok: false, status: -1, error: String(err).slice(0, 200) };
    }
}
