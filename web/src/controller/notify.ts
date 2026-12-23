import {dirty, files, state} from "./context";
import {textOf} from "./types";
import {$} from "./dom";
import {goTo} from "./documents";
import {diagnostics,type SourcePaths} from "./diagnostics";

export function message(text: string, error = false) {
    $("messageBody").textContent = text;
    $("message").hidden = !error;
    $("message").classList.toggle("error", error);
}
$("closeMessage").onclick = () => message("");
export function report(error: unknown, paths?: SourcePaths) {
    const text = textOf(error);
    message(text, true);
    if (!state.project) return;
    const issue=diagnostics(text,state.project.files,paths).find(issue=>issue.file);
    if (!issue?.file) return;
    const file=issue.file;
    button($("messageBody"), "Go to " + file + " · line " + issue.line, () => {
        const index=state.project.files.indexOf(file);
        if(index>=0)goTo(index,issue.line-1).catch(report);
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
        node.dataset.dirty = String(!!file?.blocked);
    }
    $("state").textContent = dirty() ? "Unsaved changes" : "Saved";
    $("compile").disabled = state.running ? state.running.stopping : state.busy || !files.has(0);
    $("compile").textContent = state.running ? (state.running.stopping ? "Stopping…" : "Stop") : state.busy ? "Working…" : "Recompile";
}
