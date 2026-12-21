// A steady colour for each person. Adapted from Overleaf (shared/utils/colors.ts).
// Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
const ANONYMOUS_HUE = 100;
const OWN_HUE = 200; // We always appear in this colour to ourselves.
const OWN_HUE_BLOCKED_SIZE = 20; // No one else gets a hue this close to it.
const TOTAL_HUES = 360;

function hueFor(id: number) {
    // Spread neighbouring ids around the circle by the golden angle.
    return Math.round((id * 137.508) % TOTAL_HUES);
}

export function colorFor(id: number | undefined, me: number | undefined) {
    let hue = id === undefined ? ANONYMOUS_HUE : id === me ? OWN_HUE : hueFor(id);
    if (id !== undefined && id !== me && hue > OWN_HUE - OWN_HUE_BLOCKED_SIZE && hue < OWN_HUE + OWN_HUE_BLOCKED_SIZE)
        hue = hue - OWN_HUE + TOTAL_HUES - OWN_HUE_BLOCKED_SIZE;
    return `hsl(${hue}, 70%, 50%)`;
}

/** Whether light text reads better on a colour from `colorFor`. */
export function isDark(color: string) {
    const hue = Number(color.slice(4).split(",")[0]);
    // The channels of hsl(hue, 70%, 50%), weighted as the eye sees them.
    const channel = (n: number) => {
        const k = (n + hue / 30) % 12;
        return 0.5 - 0.35 * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    };
    return 0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4) < 0.5;
}
