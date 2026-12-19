import {getDocument} from "pdfjs-dist";
import {dialog, dirty, editor, files, request, state} from "./context";
import {$} from "./dom";
import type {BuildIssue, SourceBuffer} from "../editor/source";
import {message, report, result, status} from "./notify";
import {render, setZoom} from "./pdf";
import {responseOf, textOf, type BuildData, type Settings} from "./types";

// Show compiler errors that name a project file beside the matching source lines.
let buildIssues = new Map<string, BuildIssue[]>();
function annotate(log?: string) {
    buildIssues = new Map();
    for (const line of (log || "").split(/\r?\n/)) {
        const match = line.match(/^(.+?\.(?:tex|sty|cls|bib)):(\d+): (.*)$/);
        if (!match) continue;
        const path = match[1].replace(/^\.\//, "").replaceAll("\\", "/");
        const file = state.project.files.find(name => path === name || path.endsWith("/" + name));
        if (!file) continue;
        if (!buildIssues.has(file)) buildIssues.set(file, []);
        buildIssues.get(file)!.push({line: Number(match[2]), message: match[3], severity: "error"});
    }
    editor.refreshDiagnostics();
}
// Code check reads LaTeX documents only. Bibliographies, classes and packages use other rules.
editor.checkable = (buffer: SourceBuffer) => {
    for (const [index, file] of files) if (file.doc === buffer) return state.project.files[index].endsWith(".tex");
    return false;
};
editor.issues = buffer => {
    for (const [index, file] of files) if (file.doc === buffer) return buildIssues.get(state.project.files[index]) ?? [];
    return [];
};

export async function clearCache() {
    if (state.busy) throw Error("Wait for the current operation to finish.");
    await request("output", "DELETE");
    state.syncId = null;
    message("Cached files cleared. The next build starts from scratch.");
    result("Cached files cleared", "pending");
}
export async function recompileFresh() {
    await clearCache();
    await run(true);
}
type OutputFile = {engine: string; name: string; size: number};
export async function outputFiles() {
    const {files: list}: {files: OutputFile[]} = await (await request("output")).json();
    if (!list.length) throw Error("Compile to create logs and output files.");
    const size = (bytes: number) => bytes < 1024 ? bytes + " B" : bytes < 1048576 ? Math.ceil(bytes / 1024) + " KB" : (bytes / 1048576).toFixed(1) + " MB";
    let chosen: OutputFile | undefined;
    dialog({title: "Other logs and files", label: "Search output files", strict: true,
        choices: list.map((file, i) => ({label: file.name, detail: file.engine + " · " + size(file.size), value: String(i)})),
        run: value => { chosen = list[Number(value)]; },
        done: () => {
            if (!chosen) return;
            const {engine, name} = chosen;
            request("output/" + engine + "/" + encodeURIComponent(name)).then(r => r.blob()).then(blob => {
                const a = document.createElement("a");
                a.download = name;
                a.href = URL.createObjectURL(blob);
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            }).catch(report);
        }});
}

export function schedule() {
    clearTimeout(state.liveTimer);
    if (state.live && !state.busy) state.liveTimer = window.setTimeout(() => run(true), state.delay);
}
export function settingsChanged(settings: Settings, id: string) {
    state.live = settings.automatic;
    state.delay = Number(settings.delay);
    $("live").setAttribute("aria-pressed", String(state.live));
    if (["initial","sizing","preview"].includes(id)) setZoom(settings.sizing);
    if (["engine","compiler","mainFile","compileMode","stopOnError"].includes(id)) {
        state.editNumber++;
        result("Compiler changed", "pending");
    }
    if (["automatic","delay","engine","compiler","mainFile","compileMode","stopOnError"].includes(id) &&
        (dirty() || $("result").dataset.kind === "pending")) schedule();
    if (!state.live) clearTimeout(state.liveTimer);
}

async function buildData(response?: Response): Promise<BuildData | null> {
    const id = response?.headers.get("x-texium-report");
    if (!id) return null;
    try {
        return await (await request("report/"+id)).json();
    } catch {
        return null;
    }
}

export async function stopBuild() {
    const job = state.running;
    if (!job || job.stopping) return;
    job.stopping = true;
    status();
    try {
        // The stop request can arrive before the build has registered.
        for (let attempt = 0; state.running === job; attempt++) {
            try {
                await request("build/"+job.id, "DELETE");
                return;
            } catch (error) {
                if (responseOf(error)?.status !== 404 || attempt >= 4) throw error;
                await new Promise(resolve => setTimeout(resolve, 80));
            }
        }
    } catch (error) {
        if (state.running !== job) return;
        job.stopping = false;
        status();
        report(error);
    }
}
export async function run(build: boolean) {
    if (state.busy || !files.has(0)) return;
    clearTimeout(state.liveTimer);
    const started = performance.now();
    const snapshotNumber = state.editNumber;
    let submitted = false;
    if (build) {
        result("Compiling…", "pending");
        $("viewer").classList.add("building");
        $("duration").textContent = "";
    }
    state.busy = true;
    status();
    try {
        for (const [index, file] of files) {
            if (file.doc.isClean(file.generation)) continue;
            const snapshot = file.doc.text;
            const res = await request("source", "PUT", file.doc.getValue(), index);
            file.revision = res.headers.get("etag");
            file.generation = snapshot;
        }
        message("Saved");
        if (build) {
            submitted = true;
            state.running = {id: crypto.randomUUID(), stopping:false};
            status();
            const response = await request("build", "POST", $("engine").value, 0, state.running.id);
            state.running = null;
            status();
            const [blob, data] = await Promise.all([response.blob(), buildData(response)]);
            const next = await getDocument({data: await blob.arrayBuffer(), isEvalSupported:false}).promise;
            if (state.preview) URL.revokeObjectURL(state.preview);
            state.preview = URL.createObjectURL(blob);
            $("download").href = state.preview;
            $("download").hidden = false;
            const expired = state.previous;
            state.previous = state.pdf;
            state.comparing = false;
            state.reviewId++;
            $("compare").disabled = true;
            $("compare").title = state.previous ? "Compare with the previous successful build" : "Compile a change to enable comparison";
            $("compare").setAttribute("aria-pressed", "false");
            $("review").hidden = true;
            state.pdf = next;
            state.syncId = response.headers.get("x-texium-report");
            state.syncEdit = snapshotNumber;
            $("pages").textContent = "/ " + state.pdf.numPages;
            await render();
            expired?.destroy();
            $("duration").textContent = ((performance.now()-started)/1000).toFixed(1) + " s";
            const partial = response.headers.get("x-texium-partial");
            if (partial) result("PDF has errors", "error");
            else if (snapshotNumber === state.editNumber) result("PDF up to date", "ok");
            else result("Preview needs a build", "pending");
            state.panels.record(data, state.pdf.numPages, blob.size);
            annotate(data?.log);
            message(partial ? "LaTeX reported errors. The PDF may be incomplete." : "Compilation succeeded.", !!partial);
        }
    } catch (error) {
        if (responseOf(error)?.headers.get("x-texium-cancelled")) {
            result("Build cancelled", "pending");
            return;
        }
        if (submitted) {
            const data = await buildData(responseOf(error));
            state.panels.record(data, 0, 0, textOf(error));
            annotate(data?.log);
        }
        result(submitted ? "Build failed" : "Save failed", "error");
        // When the logs pane shows the failure, rely on it and the error badge instead of a banner.
        if (submitted && !$("report").hidden) message("");
        else report(error);
    } finally {
        $("viewer").classList.remove("building");
        const stopped = state.running?.stopping;
        state.running = null;
        state.busy = false;
        status();
        if (!stopped && (snapshotNumber !== state.editNumber || (!build && $("result").dataset.kind === "pending"))) schedule();
    }
}
