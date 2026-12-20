// One editor per file on a server. The editor holds the open file while it is
// open and renews the hold every 10 seconds. Others read it, see the newest
// saved text, and can edit once the holder leaves.
import {serverMode} from "../session";
import {editor, files, projectId, request, state} from "./context";
import {$} from "./dom";
import {permissions} from "./permissions";

const RENEW = 10000;
let held: number | undefined;
let timer: number | undefined;

// A closing page cannot wait for an answer, so the request outlives it.
function release(index: number) {
    if (held !== index) return;
    held = undefined;
    void fetch("/api/lease", {method: "DELETE", keepalive: true, headers: {"X-Texium-Project": projectId,
        "X-Texium-File": String(index), "X-Texium-Tree": String(state.project.generation)}}).catch(() => {});
}

function notice(holder: string | null) {
    const box = $("leaseNotice");
    box.hidden = !holder;
    box.textContent = holder ? holder + " is editing this file. It updates as they save, and you can edit it once they close it." : "";
    editor.setLocked(!!holder);
}

// Take or renew the hold of the open file. While someone else holds it, show
// what they saved last.
async function renew() {
    const index = state.active;
    const file = files.get(index);
    if (!file) return;
    try {
        const response = await request("lease", "POST", undefined, index, undefined, "");
        const {editor: holder, revision}: {editor: string | null; revision: string} = await response.json();
        if (index !== state.active) return;
        held = holder ? undefined : index;
        if (revision !== file.revision && file.doc.isClean(file.generation)) {
            const source = await request("source", "GET", undefined, index);
            const doc = editor.createBuffer(await source.text());
            if (index !== state.active || !file.doc.isClean(file.generation)) return;
            Object.assign(file, {doc, revision: source.headers.get("etag"), generation: doc.text});
            editor.open(doc);
        }
        notice(holder);
    } catch {
        // The next renewal tries again.
    }
}

/** Call when a file becomes the open one. */
export function leaseOpened(index: number) {
    if (!serverMode || !permissions.write) return;
    if (held !== undefined && held !== index) release(held);
    clearInterval(timer);
    void renew();
    timer = window.setInterval(() => { if (!document.hidden) void renew(); }, RENEW);
}

addEventListener("pagehide", () => { if (held !== undefined) release(held); });
