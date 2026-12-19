import {dirty, files, state} from "./context";
import {textOf} from "./types";
import {$} from "./dom";
import {goTo} from "./documents";

export function message(text: string, error = false) {
    $("messageBody").textContent = text;
    $("message").hidden = !error;
    $("message").classList.toggle("error", error);
}
$("closeMessage").onclick = () => message("");
export function report(error: unknown) {
    const text = textOf(error);
    message(text, true);
    const match = text.match(/(?:^|\n)(.+?\.tex):(\d+):/);
    if (!match || !state.project) return;
    const path = match[1].replaceAll("\\", "/");
    const index = state.project.files.findIndex(file => path === file || path.endsWith("/" + file.replaceAll("\\","/")));
    if (index < 0) return;
    button($("messageBody"), "Go to " + state.project.files[index] + " · line " + match[2], () => {
        goTo(index, Number(match[2])-1).catch(report);
    });
}
export function result(text: string, kind: "ok" | "pending" | "error") {
    $("result").textContent = text;
    $("result").dataset.kind = kind;
}
export function button(parent: Element, text: string, action: () => void) {
    const node = document.createElement("button");
    node.textContent = text;
    node.onclick = action;
    parent.append(node);
    return node;
}
export function status() {
    for (const node of document.querySelectorAll<HTMLButtonElement>("button[data-index]")) {
        const file = files.get(Number(node.dataset.index));
        node.dataset.dirty = String(!!file && !file.doc.isClean(file.generation));
    }
    $("state").textContent = dirty() ? "Unsaved changes" : "Saved";
    $("save").disabled = state.busy || !dirty();
    $("compare").disabled = !state.previous || (state.busy && !state.comparing);
    $("compile").disabled = state.running ? state.running.stopping : state.busy || !files.has(0);
    $("compile").textContent = state.running ? (state.running.stopping ? "Stopping…" : "Stop") : state.busy ? "Working…" : "Recompile";
}
