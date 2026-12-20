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
