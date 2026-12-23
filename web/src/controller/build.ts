import {getDocument} from "pdfjs-dist";
import {serverMode} from "../session";
import {delayedFlush, flush} from "./autosave";
import {dialog, dirty, editor, files, request, state} from "./context";
import {$} from "./dom";
import type {BuildIssue, SourceBuffer} from "../editor/source";
import {message, report, result, status} from "./notify";
import {render, setZoom} from "./pdf";
import {responseOf, textOf, type BuildData, type Settings} from "./types";
import {diagnostics} from "./diagnostics";

// Show compiler errors that name a project file beside the matching source lines.
let buildIssues = new Map<string, BuildIssue[]>();
function annotate(data: BuildData | null, failure="") {
    buildIssues = new Map();
    for (const issue of diagnostics(data?.log || failure,state.project.files,data?.sourcePaths)) {
        if (!issue.file || (issue.level!=="error" && issue.level!=="warning")) continue;
        if (!buildIssues.has(issue.file)) buildIssues.set(issue.file, []);
        buildIssues.get(issue.file)!.push({line:issue.line,message:issue.title,severity:issue.level});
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
    await compile();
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
    if (state.live && !state.busy) state.liveTimer = window.setTimeout(() => compile(), state.delay);
}
export function settingsChanged(settings: Settings, id: string) {
    state.live = settings.automatic;
    state.delay = Number(settings.delay);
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
// The compile response still delivers the PDF and logs. A separate status
// request keeps the editor informed while a server job waits for its slot.
async function watchBuild(job: NonNullable<typeof state.running>) {
    while (state.running === job) {
        await new Promise(resolve => setTimeout(resolve, 400));
        if (state.running !== job) return;
        try {
            const progress = await (await request("build/" + job.id)).json();
            if (state.running !== job || job.stopping) return;
            if (progress.state === "queued") result("Queued for compilation…", "pending");
            if (progress.state === "running") result("Compiling…", "pending");
        } catch {
            // The status request can race ahead of registration. The original
            // build request remains the source of errors and the final result.
        }
    }
}

export async function compile() {
    if (state.busy || !files.has(0)) return;
    clearTimeout(state.liveTimer);
    const started = performance.now();
    const snapshotNumber = state.editNumber;
    let submitted = false;
    result("Compiling…", "pending");
    $("viewer").classList.add("building");
    $("duration").textContent = "";
    state.busy = true;
    status();
    try {
        await flush();
        submitted = true;
        state.running = {id: crypto.randomUUID(), stopping:false};
        if (serverMode) void watchBuild(state.running);
        status();
        const response = await request("build", "POST", $("engine").value, 0, state.running.id);
        state.running = null;
        status();
        const [blob, data] = await Promise.all([response.blob(), buildData(response)]);
        const next = await getDocument({data: await blob.arrayBuffer(), isEvalSupported:false}).promise;
        const old = {pdf:state.pdf,previous:state.previous,comparing:state.comparing,reviewHidden:$("review").hidden};
        try {
            // Validate at least the first page even if the preview pane is hidden.
            await next.getPage(1);
            state.previous = old.pdf;
            state.comparing = false;
            state.reviewId++;
            $("review").hidden = true;
            state.pdf = next;
            $("pages").textContent = "/ " + next.numPages;
            await render();
        } catch (error) {
            // A PDF parsing/rendering failure must not publish an unreadable PDF
            // or revoke the last usable download and comparison history.
            state.pdf=old.pdf;state.previous=old.previous;state.comparing=old.comparing;
            $("review").hidden=old.reviewHidden;
            $("pages").textContent="/ "+(old.pdf?.numPages??"–");
            await next.destroy().catch(()=>{});
            await render().catch(()=>{});
            throw error;
        }
        if (state.preview) URL.revokeObjectURL(state.preview);
        state.preview = URL.createObjectURL(blob);
        $("download").href = state.preview;
        $("download").hidden = false;
        $("previewNotice").hidden = true;
        state.syncId = response.headers.get("x-texium-report");
        state.syncEdit = snapshotNumber;
        void old.previous?.destroy().catch(()=>{});
        $("duration").textContent = ((performance.now()-started)/1000).toFixed(1) + " s";
        const partial = response.headers.get("x-texium-partial");
        if (partial) result("PDF has errors", "error");
        else if (snapshotNumber === state.editNumber) result("PDF up to date", "ok");
        else result("Preview needs a build", "pending");
        state.panels.record(data, state.pdf.numPages, blob.size);
        annotate(data);
        message(partial ? "LaTeX reported errors. The PDF may be incomplete." : "Compilation succeeded.", !!partial);
    } catch (error) {
        $("previewNotice").hidden = !state.pdf;
        if (responseOf(error)?.headers.get("x-texium-cancelled")) {
            result("Build cancelled", "pending");
            return;
        }
        const data = submitted ? await buildData(responseOf(error)) : null;
        if (submitted) {
            state.panels.record(data, 0, 0, textOf(error));
            annotate(data,textOf(error));
        }
        result(submitted ? "Build failed" : "Save failed", "error");
        // When the logs pane shows the failure, rely on it and the error badge instead of a banner.
        if (submitted && !$("report").hidden) message("");
        else report(error,data?.sourcePaths);
    } finally {
        $("viewer").classList.remove("building");
        const stopped = state.running?.stopping;
        state.running = null;
        state.busy = false;
        status();
        delayedFlush();
        if (!stopped && snapshotNumber !== state.editNumber) schedule();
    }
}
