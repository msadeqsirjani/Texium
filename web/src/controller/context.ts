import {SourceEditor} from "../editor/source";
import {authorization, refused} from "../session";
import {commandDialog, type Command} from "../ui/commands";
import type {PDFDocumentProxy} from "pdfjs-dist";
import type {completion} from "../editor/completion";
import {$, all, icon, main} from "./dom";
import type {search} from "./search";
import {RequestError, type Files, type Project, type Request} from "./types";
import type {workspace} from "./workspace";

export const mobile = matchMedia("(max-width: 840px)");
let desktopClosed = false;
mobile.onchange = event => {
    if (event.matches) desktopClosed = main.classList.contains("closed");
    main.classList.toggle("closed", event.matches || desktopClosed);
};
export const projectId = new URLSearchParams(location.search).get("project") || "root";
// Names this tab, so the events it causes do not come back to it.
export const clientId = Math.random().toString(36).slice(2) + Date.now().toString(36);

// Rail tabs carry both variants: the open tab shows the filled icon, others the outline.
for (const node of all("[data-icon]")) {
    const name = node.dataset.icon!;
    if (!node.closest(".rail")) { node.prepend(icon(name)); continue; }
    const filled = icon(name), outline = icon(name + "-outline");
    filled.classList.add("fillIcon");
    outline.classList.add("lineIcon");
    node.prepend(filled, outline);
}

export const editor = new SourceEditor($("surface"));
export const files: Files = new Map();
class State {
    // The entry module sets these four in order during startup, before any action can run.
    project!: Project;
    panels!: ReturnType<typeof workspace>;
    finder!: ReturnType<typeof search>;
    suggestions!: ReturnType<typeof completion>;
    active = 0;
    /** The asset shown in place of the editor. */
    viewing?: string;
    busy = false;
    /** Settles when the automatic save in progress ends. */
    saving?: Promise<void>;
    running: {id: string; stopping: boolean} | null = null;
    live = false;
    delay = 1200;
    liveTimer?: number;
    editNumber = 0;
    preview?: string;
    pdf?: PDFDocumentProxy;
    previous?: PDFDocumentProxy;
    zoom = 0;
    fitPage = false;
    comparing = false;
    reviewId = 0;
    syncId: string | null = null;
    syncEdit?: number;
}
export const state = new State();

export const request: Request = async (route, method = "GET", body, index = 0, buildId, revision) => {
    // Saves hold the project lock for a moment. Let one finish before any other request.
    if (!(method === "PUT" && route.startsWith("source"))) await state.saving;
    const headers: Record<string, string> = {...authorization(), "X-Texium-Project": projectId, "X-Texium-File": String(index), "X-Texium-Client": clientId};
    if (state.project) headers["X-Texium-Tree"] = String(state.project.generation);
    if (route === "git" && method === "POST") headers["Content-Type"] = "application/json";
    if (buildId) headers["X-Texium-Build"] = buildId;
    if (method !== "GET" && route !== "preferences" && !route.startsWith("projects/")) headers["If-Match"] = String(revision ?? files.get(index)!.revision);
    const response = await fetch("/api/" + route, {method, headers, body});
    const reason = refused(response.status);
    if (reason && (method === "GET" || response.status === 401)) throw Error(reason);
    if (!response.ok) throw new RequestError(await response.text() || response.statusText, response);
    return response;
};
export function dirty() {
    return [...files.values()].some(file => !file.doc.isClean(file.generation));
}
export function dialog(options: Command) {
    commandDialog.current!(options);
}
