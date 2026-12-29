/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 2-sa
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addMessageDecoration, MessageDecorationProps, removeMessageDecoration } from "@api/MessageDecorations";
import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Message } from "@vencord/discord-types";
import { ChannelStore, UserStore } from "@webpack/common";

import managedStyle from "./style.css?managed";
import {
    formatReplyTooltip,
    formatShortReplyLabel,
    isTrackableMessageType,
    parseTimestampMs,
    ReplyAnchor,
    ReplyDirection,
    ReplyTiming,
    resolveVisibleDurationMs,
    SessionReplyTracker
} from "./tracker";

const settings = definePluginSettings({
    showOnHoverOnly: {
        type: OptionType.BOOLEAN,
        description: "إظهار مدة الرد عند تمرير الماوس على الرسالة فقط لإبقاء المحادثة نظيفة.",
        default: true
    },
    direction: {
        type: OptionType.SELECT,
        description: "الردود التي تُعرض مدتها في الرسائل الخاصة.",
        options: [
            { label: "الطرفان معًا", value: "both" as ReplyDirection, default: true },
            { label: "ردودهم فقط", value: "theirs" as ReplyDirection },
            { label: "ردودي فقط", value: "mine" as ReplyDirection }
        ]
    },
    anchor: {
        type: OptionType.SELECT,
        description: "نقطة بداية حساب مدة الرد عند إرسال عدة رسائل متتالية.",
        options: [
            { label: "أول رسالة في الدور", value: "first" as ReplyAnchor, default: true },
            { label: "آخر رسالة قبل الرد", value: "last" as ReplyAnchor }
        ]
    },
    minMinutes: {
        type: OptionType.NUMBER,
        description: "الحد الأدنى بالدقائق لإظهار مدة الرد (0 لعرض كل الردود).",
        default: 0,
        min: 0
    },
    maxHours: {
        type: OptionType.NUMBER,
        description: "الحد الأقصى بالساعات لإظهار مدة الرد (0 بدون حد أقصى).",
        default: 0,
        min: 0
    },
    includeBots: {
        type: OptionType.BOOLEAN,
        description: "تضمين محادثات البوتات في الرسائل الخاصة.",
        default: false
    }
});

let running = false;
const tracker = new SessionReplyTracker();

function ReplyTimeLabel({ timing }: { timing: ReplyTiming; }) {
    const { showOnHoverOnly, direction, anchor, minMinutes, maxHours } = settings.use([
        "showOnHoverOnly",
        "direction",
        "anchor",
        "minMinutes",
        "maxHours"
    ]);

    const durationMs = resolveVisibleDurationMs(timing, {
        direction,
        anchor,
        minMinutes,
        maxHours
    });

    if (durationMs === null) return null;

    const isArabic = isPluginEnabled("ArabicUI");
    const label = formatShortReplyLabel(durationMs, isArabic);
    const tooltip = formatReplyTooltip(timing, anchor, isArabic);
    const className = showOnHoverOnly ? "vc-reply-time vc-reply-time-hover" : "vc-reply-time";

    return (
        <span className={className} title={tooltip}>
            {label}
        </span>
    );
}

function renderReplyTimeDecoration({ channel, message }: MessageDecorationProps) {
    // Fast-path exit: zero React hooks or allocations outside 1-on-1 DMs or untracked/old messages.
    if (!running || !channel?.isDM?.() || !message?.id) return null;

    const timing = tracker.getTiming(message.id);
    if (!timing) return null;

    return <ReplyTimeLabel timing={timing} />;
}

export default definePlugin({
    name: "ReplyTime",
    description: "يعرض بهدوء مدة الرد بينك وبين الطرف الآخر في الرسائل الخاصة للجلسة الحالية فقط.",
    authors: [Devs.TwoSa],
    tags: ["Chat", "Utility"],
    dependencies: ["MessageDecorationsAPI"],
    managedStyle,
    settings,

    flux: {
        MESSAGE_CREATE({ message, optimistic }: { message?: Message; optimistic?: boolean; }) {
            if (!running || optimistic || !message?.id || !message.channel_id || !message.author?.id) return;
            if (!isTrackableMessageType(message.type)) return;

            const channel = ChannelStore.getChannel(message.channel_id);
            if (!channel?.isDM?.()) return;

            if (!settings.store.includeBots) {
                if (message.author.bot) return;
                const recipientId = channel.recipients?.[0];
                if (recipientId && UserStore.getUser(recipientId)?.bot) return;
            }

            const timestampMs = parseTimestampMs(message.timestamp);
            if (timestampMs === null) return;

            const currentUserId = UserStore.getCurrentUser()?.id;
            tracker.recordMessage({
                id: message.id,
                channelId: message.channel_id,
                authorId: message.author.id,
                timestampMs,
                isSelf: Boolean(currentUserId && message.author.id === currentUserId)
            });
        },

        MESSAGE_DELETE({ id }: { id?: string; }) {
            if (id) tracker.deleteMessage(id);
        },

        CHANNEL_DELETE({ channel }: { channel?: { id?: string; }; }) {
            if (channel?.id) tracker.deleteChannel(channel.id);
        }
    },

    start() {
        running = true;
        addMessageDecoration("ReplyTime", renderReplyTimeDecoration);
    },

    stop() {
        running = false;
        removeMessageDecoration("ReplyTime");
        tracker.clear();
    }
});
