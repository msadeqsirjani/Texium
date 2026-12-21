// Automatic saving, adapted from Overleaf (share-js-doc.ts, unsaved-docs-context.tsx).
// Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import {showUnsavedDocs} from "../ui/unsaved-docs";
import {files, request, state} from "./context";
import {flushLive} from "./live";
import {report, status} from "./notify";
import {responseOf} from "./types";

const FLUSH_DELAY = 2000;
const MAX_UNSAVED_ALERT_SECONDS = 15;

let flushTimeout: number | undefined;

async function save(automatic: boolean) {
    let failure: unknown;
    for (const [index, file] of files) {
        if (file.live || file.doc.isClean(file.generation)) continue;
        const snapshot = file.doc.text;
        try {
            const response = await request("source" + (automatic ? "?automatic" : ""), "PUT", file.doc.getValue(), index);
            file.revision = response.headers.get("etag");
            file.generation = snapshot;
            file.blocked = false;
            file.unsavedSince = file.doc.isClean(snapshot) ? undefined : performance.now();
        } catch (error) {
            // Retry when the server is busy or unreachable. Other refusals need the user.
            const response = responseOf(error);
            file.blocked = !!response && response.status !== 409;
            failure ??= error;
        }
    }
    status();
    if (failure) throw failure;
}

// Write every unsaved file now. An automatic save can join the newest history version.
export async function flush(automatic = true) {
    clearTimeout(flushTimeout);
    flushTimeout = undefined;
    await state.saving;
    await flushLive(true, !automatic);
    const saving = save(automatic);
    const settled = saving.then(() => {}, () => {});
    state.saving = settled;
    try {
        await saving;
    } finally {
        if (state.saving === settled) state.saving = undefined;
    }
}

const waiting = () => [...files.values()].some(file => !file.live && !file.blocked && !file.doc.isClean(file.generation));

// Save two seconds after the first unsaved edit, not after the last one, so
// continuous typing is saved too.
export function delayedFlush() {
    for (const file of files.values())
        if (!file.doc.isClean(file.generation)) file.unsavedSince ??= performance.now();
    if (flushTimeout === undefined && waiting()) flushTimeout = window.setTimeout(flushQuietly, FLUSH_DELAY);
}
function flushQuietly() {
    clearTimeout(flushTimeout);
    flushTimeout = undefined;
    if (state.busy || state.saving) return delayedFlush();
    flush().catch(error => {
        const response = responseOf(error);
        if (response && response.status !== 409) report(error);
    }).finally(delayedFlush);
}
document.addEventListener("visibilitychange", () => {
    if (document.hidden && waiting()) flushQuietly();
});

window.setInterval(() => {
    const unsaved = new Map<string, {seconds: number; blocked?: boolean}>();
    for (const [index, file] of files) {
        if (file.doc.isClean(file.generation)) file.unsavedSince = undefined;
        if (file.unsavedSince === undefined) continue;
        const seconds = Math.floor((performance.now() - file.unsavedSince) / 1000);
        if (seconds >= MAX_UNSAVED_ALERT_SECONDS) unsaved.set(state.project.files[index], {seconds, blocked: file.blocked});
    }
    showUnsavedDocs(unsaved);
}, 1000);
