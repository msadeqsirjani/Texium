import {review} from "../review/review";
import {renderMenu} from "../ui/menus";
import {commandDialog} from "../ui/commands";
import {figures} from "../editor/media";
import {editEquation} from "../editor/equation";
import {SourceEditor} from "../editor/source";
import {formattedGroups,listSource} from "../editor/format";
import {completion} from "../editor/completion";
import {renderFiles} from "../files/files";
import {showHistory} from "../history/history";
import {dialogs} from "../ui/panels";
import {workspace} from "./workspace.js";
import {search} from "./search.js";
import {changes, highlight} from "./compare.js";

import { getDocument, GlobalWorkerOptions } from "../../vendor/pdf.min.mjs";
import pdfWorker from "../../vendor/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = pdfWorker;
const $ = id => document.getElementById(id);
const main = document.querySelector("main");

const mobile = matchMedia("(max-width: 840px)");
let desktopClosed = false;
mobile.onchange = event => {
    if (event.matches) desktopClosed = main.classList.contains("closed");
    main.classList.toggle("closed", event.matches || desktopClosed);
};
const key = location.hash.slice(1) || sessionStorage.getItem("session");
if (key) sessionStorage.setItem("session", key);
const projectId = new URLSearchParams(location.search).get("project") || "root";
history.replaceState(null, "", location.pathname+location.search);

function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#icon-" + name);
    svg.append(use);
    return svg;
}
// Rail tabs carry both variants: the open tab shows the filled icon, others the outline.
document.querySelectorAll("[data-icon]").forEach(node => {
    if (!node.closest(".rail")) return node.prepend(icon(node.dataset.icon));
    const filled = icon(node.dataset.icon), outline = icon(node.dataset.icon + "-outline");
    filled.classList.add("fillIcon");
    outline.classList.add("lineIcon");
    node.prepend(filled, outline);
});

const editor = new SourceEditor($("surface"));
let project, panels, finder, suggestions, active = 0, busy = false, preview;
const files = new Map();

async function request(route, method = "GET", body, index = 0, buildId, revision) {
    const headers = { Authorization: "Bearer " + key, "X-Texium-Project":projectId, "X-Texium-File": index };
    if (project) headers["X-Texium-Tree"] = project.generation;
    if (buildId) headers["X-Texium-Build"] = buildId;
    if (method !== "GET" && route !== "preferences" && !route.startsWith("projects/")) headers["If-Match"] = revision ?? files.get(index).revision;
    const response = await fetch("/api/" + route, {method, headers, body});
    if (response.status === 403 && method === "GET") throw Error("Open the private URL printed by texium serve.");
    if (!response.ok) {
        const error = Error(await response.text() || response.statusText);
        error.response = response;
        throw error;
    }
    return response;
}

figures.assets=()=>project.assets;
figures.draw=async (file,canvas)=>{
    const index=project.assets.indexOf(file);
    if(index<0)throw Error("Missing figure");
    const blob=await (await request("figure/"+index)).blob();
    const canvasContext=canvas.getContext("2d");
    if(blob.type==="application/pdf"){
        const task=getDocument({data:await blob.arrayBuffer(),isEvalSupported:false});
        try{
            const page=await (await task.promise).getPage(1);
            const {width,height}=page.getViewport({scale:1});
            const viewport=page.getViewport({scale:1000/Math.max(width,height)});
            canvas.width=Math.ceil(viewport.width);
            canvas.height=Math.ceil(viewport.height);
            await page.render({canvasContext,viewport}).promise;
        }finally{await task.destroy();}
    }else{
        const bitmap=await createImageBitmap(blob);
        try{
            const scale=Math.min(1,1000/Math.max(bitmap.width,bitmap.height));
            canvas.width=Math.max(1,Math.round(bitmap.width*scale));
            canvas.height=Math.max(1,Math.round(bitmap.height*scale));
            canvasContext.drawImage(bitmap,0,0,canvas.width,canvas.height);
        }finally{bitmap.close();}
    }
};

function message(text, error = false) {
    $("messageBody").textContent = text;
    $("message").hidden = !error;
    $("message").classList.toggle("error", error);
}
$("closeMessage").onclick = () => message("");
function report(error) {
    message(error.message, true);
    const match = error.message.match(/(?:^|\n)(.+?\.tex):(\d+):/);
    if (!match || !project) return;
    const path = match[1].replaceAll("\\", "/");
    const index = project.files.findIndex(file => path === file || path.endsWith("/" + file.replaceAll("\\","/")));
    if (index < 0) return;
    button($("messageBody"), "Go to " + project.files[index] + " · line " + match[2], () => {
        goTo(index, Number(match[2])-1).catch(report);
    });
}

// Show compiler errors that name a project file beside the matching source lines.
let buildIssues = new Map();
function annotate(log) {
    buildIssues = new Map();
    for (const line of (log || "").split(/\r?\n/)) {
        const match = line.match(/^(.+?\.(?:tex|sty|cls|bib)):(\d+): (.*)$/);
        if (!match) continue;
        const path = match[1].replace(/^\.\//, "").replaceAll("\\", "/");
        const file = project.files.find(name => path === name || path.endsWith("/" + name));
        if (!file) continue;
        if (!buildIssues.has(file)) buildIssues.set(file, []);
        buildIssues.get(file).push({line: Number(match[2]), message: match[3], severity: "error"});
    }
    editor.refreshDiagnostics();
}
// Code check reads LaTeX documents only. Bibliographies, classes and packages use other rules.
editor.checkable = buffer => {
    for (const [index, file] of files) if (file.doc === buffer) return project.files[index].endsWith(".tex");
    return false;
};
editor.issues = buffer => {
    for (const [index, file] of files) if (file.doc === buffer) return buildIssues.get(project.files[index]) ?? [];
    return [];
};

async function clearCache() {
    if (busy) throw Error("Wait for the current operation to finish.");
    await request("output", "DELETE");
    syncId = null;
    message("Cached files cleared. The next build starts from scratch.");
    result("Cached files cleared", "pending");
}
async function recompileFresh() {
    await clearCache();
    await run(true);
}
async function outputFiles() {
    const {files: list} = await (await request("output")).json();
    if (!list.length) throw Error("Compile to create logs and output files.");
    const size = bytes => bytes < 1024 ? bytes + " B" : bytes < 1048576 ? Math.ceil(bytes / 1024) + " KB" : (bytes / 1048576).toFixed(1) + " MB";
    let chosen;
    dialog({title: "Other logs and files", label: "Search output files", strict: true,
        choices: list.map((file, i) => ({label: file.name, detail: file.engine + " · " + size(file.size), value: String(i)})),
        run: value => { chosen = list[Number(value)]; },
        done: () => {
            if (!chosen) return;
            request("output/" + chosen.engine + "/" + encodeURIComponent(chosen.name)).then(r => r.blob()).then(blob => {
                const a = document.createElement("a");
                a.download = chosen.name;
                a.href = URL.createObjectURL(blob);
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            }).catch(report);
        }});
}

function result(text, kind) {
    $("result").textContent = text;
    $("result").dataset.kind = kind;
}

let liveTimer;
let live = false, delay = 1200;
let editNumber = 0;
function schedule() {
    clearTimeout(liveTimer);
    if (live && !busy) liveTimer = setTimeout(() => run(true), delay);
}
function settingsChanged(settings, id) {
    live = settings.automatic;
    delay = Number(settings.delay);
    $("live").setAttribute("aria-pressed", String(live));
    if (["initial","sizing","preview"].includes(id)) setZoom(settings.sizing);
    if (["engine","compiler","mainFile","compileMode","stopOnError"].includes(id)) {
        editNumber++;
        result("Compiler changed", "pending");
    }
    if (["automatic","delay","engine","compiler","mainFile","compileMode","stopOnError"].includes(id) &&
        (dirty() || $("result").dataset.kind === "pending")) schedule();
    if (!live) clearTimeout(liveTimer);
}

async function buildData(response) {
    const id = response?.headers.get("x-texium-report");
    if (!id) return null;
    try {
        return await (await request("report/"+id)).json();
    } catch {
        return null;
    }
}

function button(parent, text, action) {
    const node = document.createElement("button");
    node.textContent = text;
    node.onclick = action;
    parent.append(node);
    return node;
}
function dirty() {
    return [...files.values()].some(file => !file.doc.isClean(file.generation));
}
let running;
async function stopBuild() {
    const job = running;
    if (!job || job.stopping) return;
    job.stopping = true;
    status();
    try {
        // The stop request can arrive before the build has registered.
        for (let attempt = 0; running === job; attempt++) {
            try {
                await request("build/"+job.id, "DELETE");
                return;
            } catch (error) {
                if (error.response?.status !== 404 || attempt >= 4) throw error;
                await new Promise(resolve => setTimeout(resolve, 80));
            }
        }
    } catch (error) {
        if (running !== job) return;
        job.stopping = false;
        status();
        report(error);
    }
}
function status() {
    for (const node of document.querySelectorAll("button[data-index]")) {
        const file = files.get(+node.dataset.index);
        node.dataset.dirty = String(!!file && !file.doc.isClean(file.generation));
    }
    $("state").textContent = dirty() ? "Unsaved changes" : "Saved";
    $("save").disabled = busy || !dirty();
    $("compare").disabled = !previous || (busy && !comparing);
    $("compile").disabled = running ? running.stopping : busy || !files.has(0);
    $("compile").textContent = running ? (running.stopping ? "Stopping…" : "Stop") : busy ? "Working…" : "Recompile";
}
function outline() {
    $("outline").replaceChildren();
    for(let n=0;n<=editor.lastLine();n++){
        const match = editor.getLine(n).match(/^\s*\\(chapter|(?:sub)*section)\*?\{([^}]+)\}/);
        if (!match) continue;
        const node = button($("outline"), match[2], () => {
            editor.setCursor(n, 0);
            editor.focus();
            if (innerWidth <= 840) main.classList.add("closed");
        });
        node.dataset.line = n;
        node.style.paddingLeft = 20 + 12 * (match[1].match(/sub/g) || []).length + "px";
    }
}
function cursor() {
    const {line, ch} = editor.getCursor();
    const heading = editor.getLine(line).match(/^\s*\\(section|subsection|subsubsection|paragraph|subparagraph)\*?\{/);
    $("styleLabel").textContent = heading ? heading[1][0].toUpperCase()+heading[1].slice(1) : "Normal text";
    if(project){
        const headings=[...$("outline").querySelectorAll("button")].filter(b=>Number(b.dataset.line)<=line);
        const section=headings.at(-1)?.textContent;
        $("crumbSection").textContent=section?"›  "+section:"";
    }
    $("cursor").textContent = "Ln " + (line+1) + "   Col " + (ch+1);
    const from=editor.getCursor("from"),to=editor.getCursor("to");
    const groups=from.line===to.line?formattedGroups(editor.getLine(from.line)):[];
    for(const [action,command] of [["bold","textbf"],["italic","textit"],["underline","underline"]]){
        const pressed=groups.some(g=>g.command===command && g.from<=from.ch && to.ch<=g.to);
        document.querySelector('.tools [data-action="'+action+'"]').setAttribute("aria-pressed",String(pressed));
    }
    const nodes = [...$("outline").children];
    const current = nodes.filter(n => +n.dataset.line <= line).pop();
    nodes.forEach(n => n.classList.toggle("current", n === current));
}
editor.on("cursorActivity", cursor);
let refreshTimer;
editor.on("changes", () => {
    status();
    editNumber++;
    result("Preview needs a build", "pending");
    schedule();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { outline(); cursor(); }, 160);
});
let opening = 0;
async function openFile(index) {
    const turn = ++opening;
    if (!files.has(index)) {
        const response = await request("source", "GET", undefined, index);
        const doc = editor.createBuffer(await response.text());
        if (turn !== opening) return;
        files.set(index, {doc, revision: response.headers.get("etag"), generation: doc.text});
    }
    files.get(index).closed=false;
    const tab=addTab(index);
    for (const item of $("tabs").children) {
        item.classList.toggle("active",item===tab);
        item.firstElementChild.setAttribute("aria-pressed",String(item===tab));
    }
    tab.scrollIntoView({block:"nearest",inline:"nearest"});
    active = index;
    editor.open(files.get(index).doc);
    markReviews();
    $("filename").textContent = project.files[index];
    document.querySelectorAll("#tree button[data-index]").forEach(b => b.classList.toggle("selected", +b.dataset.index === index));
    if (innerWidth <= 840) main.classList.add("closed");
    outline();
    cursor();
    status();
    finder?.switched();
    return true;
}
function addTab(index) {
    const existing=$("tabs").querySelector('[data-index="'+index+'"]');
    if(existing)return existing.parentElement;
    const path=project.files[index];
    const group=document.createElement("div");
    group.className="fileTab";
    const tab=button(group,path.split(/[\\/]/).pop(),()=>openFile(index).catch(report));
    tab.title=path;
    tab.dataset.index=index;
    tab.prepend(icon("file-text"));
    const close=button(group,"",()=>closeTab(index,group));
    close.className="closeTab";
    close.title="Close "+path;
    close.setAttribute("aria-label",close.title);
    close.append(icon("x"));
    group.onauxclick=event=>{
        if(event.button===1 && $("tabs").childElementCount>1)closeTab(index,group);
    };
    $("tabs").append(group);
    return group;
}
function closeTab(index,group){
    const file=files.get(index);
    if(!file || busy)return;
    if(!file.doc.isClean(file.generation))return report(Error("Save "+project.files[index]+" before closing its tab."));
    const next=group.nextElementSibling??group.previousElementSibling;
    if(!next)return;
    file.closed=true;
    group.remove();
    if(index===active)openFile(Number(next.firstElementChild.dataset.index)).catch(report);
    else editor.focus();
}
function tree() {
    renderFiles({project,popup,open:index=>openFile(index).catch(report),change:changeFile,report});
}

async function changeFile(action, item, target, upload) {
    if (busy) throw Error("Wait for the current operation to finish.");
    const path = ["move","remove"].includes(action) ? item : target;
    if (path.split("/").some(part => !part || part.startsWith(".") || part.includes("\\"))) {
        throw Error("Enter a project path without hidden files or empty segments.");
    }
    const method = {create:"PUT",upload:"PUT",folder:"POST",move:"PATCH",remove:"DELETE"}[action];
    const headers = {Authorization:"Bearer "+key, "X-Texium-Project":projectId, "X-Texium-Tree":project.generation};
    const index = project.files.indexOf(item);
    const file = files.get(index);
    busy = true;
    clearTimeout(liveTimer);
    status();
    try {
        if (action === "remove" && index >= 0) {
            if (file && !file.doc.isClean(file.generation)) throw Error("Save your edits before deleting this file.");
            headers["If-Match"] = file?.revision ?? (await request("source","GET",undefined,index)).headers.get("etag");
        }
        const url = "/api/files/"+path.split("/").map(encodeURIComponent).join("/");
        const response = await fetch(url,{method,headers,body:action==="move"?target:upload});
        if (!response.ok) throw Error(await response.text());
        const next = await response.json();
        // Rebind existing CodeMirror documents, including unsaved edits and undo history.
        const positions = new Map(next.files.map((name,i)=>[name,i]));
        const remap = project.files.map(name=>{
            if (action==="move" && (name===item || name.startsWith(item+"/"))) name=target+name.slice(item.length);
            return positions.get(name);
        });
        const previous = [...files];
        const selected = remap[active] ?? 0;
        opening++;
        files.clear();
        $("tabs").replaceChildren();
        for (const [i,doc] of previous) {
            if (remap[i] !== undefined) files.set(remap[i],doc);
        }
        Object.assign(project,next);
        if (action === "move" || action === "remove") panels.moveMain(item, action === "move" ? target : "");
        syncId = null;
        editNumber++;
        result("Preview needs a build","pending");
        message("");
        tree();
        for (const [i,file] of files) if(!file.closed)addTab(i);
        const destination = ["create","upload"].includes(action) ? positions.get(target) : undefined;
        await openFile(selected);
        if (destination !== undefined) await openFile(destination).catch(report);
    } finally {
        busy = false;
        status();
        if (dirty()) schedule();
    }
}

async function run(build) {
    if (busy || !files.has(0)) return;
    clearTimeout(liveTimer);
    const started = performance.now();
    const snapshotNumber = editNumber;
    let submitted = false;
    if (build) {
        result("Compiling…", "pending");
        $("viewer").classList.add("building");
        $("duration").textContent = "";
    }
    busy = true;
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
            running = {id: crypto.randomUUID(), stopping:false};
            status();
            const response = await request("build", "POST", $("engine").value, 0, running.id);
            running = null;
            status();
            const [blob, data] = await Promise.all([response.blob(), buildData(response)]);
            const next = await getDocument({data: await blob.arrayBuffer(), isEvalSupported:false}).promise;
            if (preview) URL.revokeObjectURL(preview);
            preview = URL.createObjectURL(blob);
            $("download").href = preview;
            $("download").hidden = false;
            const expired = previous;
            previous = pdf;
            comparing = false;
            reviewId++;
            $("compare").disabled = true;
            $("compare").title = previous ? "Compare with the previous successful build" : "Compile a change to enable comparison";
            $("compare").setAttribute("aria-pressed", "false");
            $("review").hidden = true;
            pdf = next;
            syncId = response.headers.get("x-texium-report");
            syncEdit = snapshotNumber;
            $("pages").textContent = "/ " + pdf.numPages;
            await render();
            expired?.destroy();
            $("duration").textContent = ((performance.now()-started)/1000).toFixed(1) + " s";
            const partial = response.headers.get("x-texium-partial");
            if (partial) result("PDF has errors", "error");
            else if (snapshotNumber === editNumber) result("PDF up to date", "ok");
            else result("Preview needs a build", "pending");
            panels.record(data, pdf.numPages, blob.size);
            annotate(data?.log);
            message(partial ? "LaTeX reported errors. The PDF may be incomplete." : "Compilation succeeded.", !!partial);
        }
    } catch (error) {
        if (error.response?.headers.get("x-texium-cancelled")) {
            result("Build cancelled", "pending");
            return;
        }
        if (submitted) {
            const data = await buildData(error.response);
            panels.record(data, 0, 0, error.message);
            annotate(data?.log);
        }
        result(submitted ? "Build failed" : "Save failed", "error");
        // When the logs pane shows the failure, rely on it and the error badge instead of a banner.
        if (submitted && !$("report").hidden) message("");
        else report(error);
    } finally {
        $("viewer").classList.remove("building");
        const stopped = running?.stopping;
        running = null;
        busy = false;
        status();
        if (!stopped && (snapshotNumber !== editNumber || (!build && $("result").dataset.kind === "pending"))) schedule();
    }
}

let pdf, previous, zoom = 0, fitPage = false, fitHeight=false, rendering = 0;
let comparing = false, reviewId = 0, versionView = "diff";
function selectVersion(view) {
    versionView = view;
    $("review").classList.toggle("single", view !== "diff");
    for (const node of $("versions").children) {
        node.classList.toggle("active", node.dataset.version === view);
    }
}
for (const node of $("versions").children) {
    node.onclick = () => {
        selectVersion(node.dataset.version);
        render().catch(report);
    };
}
function pageCount() {
    return comparing ? Math.max(previous.numPages, pdf.numPages) : pdf.numPages;
}
$("closeReview").onclick = () => $("compare").click();
$("compare").onclick = async () => {
    if (!previous || (busy && !comparing)) return;
    const id = ++reviewId;
    comparing = !comparing;
    status();
    selectVersion("diff");
    $("compare").setAttribute("aria-pressed", String(comparing));
    $("review").hidden = !comparing;
    $("changes").disabled = true;
    $("changes").textContent = "Checking pages…";
    render().catch(report);
    if (!comparing) return;
    try {
        const numbers = await changes(previous, pdf, () => reviewId === id);
        if (reviewId !== id) return;
        $("changes").disabled = !numbers.length;
        if (!numbers.length) {
            $("changes").textContent = "No visible changes";
            return;
        }
        let index = 0;
        const show = () => {
            $("page").value = numbers[index];
            jump(0);
            $("changes").textContent = "Changed pages · " + (index + 1) + "/" + numbers.length + " →";
            index = (index + 1) % numbers.length;
        };
        $("changes").onclick = show;
        show();
    } catch (error) {
        if (reviewId === id) report(error);
    }
};

const viewer = $("pdf");
let syncId, syncEdit, clearSpot;
function checkPreview() {
    if (busy) throw Error("Wait for the build or save to finish.");
    if (comparing) throw Error("Close Compare to navigate the current PDF.");
    if (!pdf || !syncId || syncEdit !== editNumber) throw Error("Compile to update source locations.");
}
async function syncLocation(route) {
    checkPreview();
    const id = syncId;
    const target = await (await request("sync/"+id+"/"+route, "GET", undefined, active)).json();
    checkPreview();
    if (id !== syncId) throw Error("The preview changed. Try again.");
    message("");
    return target;
}
async function showPDF() {
    const hit = await syncLocation("view/"+(editor.getCursor().line+1));
    if (main.classList.contains("solo") || main.classList.contains("focusMode") || !$("report").hidden) {
        panels.logs(false);
        await render();
    }
    const canvas = viewer.children[hit.page-1];
    if (!canvas?.geometry) throw Error("Page unavailable. Try again after rendering.");
    const {page, viewport} = canvas.geometry;
    const [x,y] = viewport.convertToViewportPoint(page.view[0]+hit.x, page.view[3]-hit.y);
    const left = canvas.offsetLeft+x, top = canvas.offsetTop+y;
    viewer.scrollTo(left-viewer.clientWidth/2, top-viewer.clientHeight/2);
    viewer.style.setProperty("--spot-x",left+"px");
    viewer.style.setProperty("--spot-y",top+"px");
    viewer.classList.add("located");
    clearTimeout(clearSpot);
    clearSpot = setTimeout(()=>viewer.classList.remove("located"),2200);
}
async function showSource(event) {
    const canvas = event.target;
    if (!canvas.geometry) return;
    const {page,viewport} = canvas.geometry;
    const bounds = canvas.getBoundingClientRect();
    const [x,y] = viewport.convertToPdfPoint(
        (event.clientX-bounds.left)*viewport.width/bounds.width,
        (event.clientY-bounds.top)*viewport.height/bounds.height);
    const hit = await syncLocation("edit/"+page.pageNumber+"/"+(x-page.view[0]).toFixed(3)+"/"+(page.view[3]-y).toFixed(3));
    await goTo(hit.index,hit.line-1);
}
viewer.ondblclick = event => {if(!document.fullscreenElement)showSource(event).catch(report);};
async function present(){
    if(!pdf)return;
    if(main.classList.contains("solo")||main.classList.contains("focusMode"))layout("split");
    panels.logs(false);
    await viewer.requestFullscreen();
    viewer.focus();
}
viewer.tabIndex=-1;
viewer.addEventListener("keydown",event=>{
    if(document.fullscreenElement!==viewer)return;
    const key=event.key;
    if(["PageDown","ArrowRight","ArrowDown"," ","PageUp","ArrowLeft","ArrowUp","Home","End"].includes(key)){
        event.preventDefault();
        jump(key==="Home"?-pageCount():key==="End"?pageCount():["PageUp","ArrowLeft","ArrowUp"].includes(key)?-1:1);
    }
});
async function render() {
    if (!pdf || !viewer.clientWidth) return;
    const version = ++rendering;
    const documentView = comparing && versionView === "before" ? previous : pdf;
    const alternate = documentView === previous ? pdf : previous;
    const overlay = comparing && versionView === "diff";
    const ratio = viewer.scrollTop / viewer.scrollHeight;
    const pages = [];
    const count = pageCount();
    $("pages").textContent = "/ " + count;
    for (let number = 1; number <= count; number++) {
        const page = await (number <= documentView.numPages ? documentView : alternate).getPage(number);
        if (version !== rendering) return;
        const fit = (viewer.clientWidth - 32) / page.getViewport({scale:1}).width;
        const heightFit = Math.max(1,viewer.clientHeight-36) / page.getViewport({scale:1}).height;
        const scale = zoom || (fitHeight?heightFit:fitPage ? Math.min(fit,heightFit) : fit);
        const viewport = page.getViewport({scale});
        const canvas = document.createElement("canvas");
        canvas.style.width = viewport.width + "px";
        canvas.style.height = viewport.height + "px";
        canvas.dataset.scale = scale;
        canvas.setAttribute("aria-label", "Page " + number);
        canvas.geometry = {page,viewport};
        canvas.title = "Double-click to jump to source";
        pages.push({page, viewport, canvas});
    }
    viewer.classList.remove("located");
    viewer.replaceChildren(...pages.map(p => p.canvas));
    viewer.scrollTop = ratio * viewer.scrollHeight;
    $("zoomLabel").textContent = Math.round(pages[0].viewport.scale * 75) + "%";
    observer.disconnect();
    pages.forEach(({canvas}, i) => {
        canvas.paint = async () => {
            const {page, viewport} = pages[i];
            const dpr = Math.min(2, devicePixelRatio, 4096 / Math.max(viewport.width, viewport.height));
            canvas.width = viewport.width * dpr;
            canvas.height = viewport.height * dpr;
            if (overlay) {
                await highlight(canvas, previous, pdf, i+1, viewport.scale*dpr);
                return;
            }
            if (i >= documentView.numPages) {
                const ctx = canvas.getContext("2d");
                ctx.fillStyle = "#67728a";
                ctx.font = "15px system-ui";
                ctx.textAlign = "center";
                ctx.scale(dpr,dpr);
                ctx.fillText("Page absent in this revision",viewport.width/2,viewport.height/2);
                return;
            }
            await page.render({canvasContext:canvas.getContext("2d"), viewport, transform:[dpr,0,0,dpr,0,0]}).promise;
        };
        observer.observe(canvas);
    });
    updatePage();
}
const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
        const canvas = entry.target;
        if (!canvas.isConnected) continue;
        if (entry.isIntersecting) {
            observer.unobserve(canvas);
            canvas.paint().catch(error => { if (canvas.isConnected) report(error); });
        }
    }
}, {root:viewer, rootMargin:"400px"});
function updatePage() {
    if (!pdf || document.activeElement === $("page")) return;
    const middle = viewer.getBoundingClientRect().top + viewer.clientHeight / 2;
    const index = [...viewer.children].findIndex(c => c.getBoundingClientRect().bottom > middle);
    $("page").value = index < 0 ? pageCount() : index + 1;
}
viewer.onscroll = updatePage;
function jump(delta) {
    if (!pdf) return;
    const n = Math.max(1,Math.min(pageCount(), (parseInt($("page").value,10)||1) + delta));
    $("page").value = n;
    viewer.children[n-1]?.scrollIntoView({block:"start"});
}
$("page").onchange = () => jump(0);
$("page").onkeydown = e => { if (e.key === "Enter") e.target.blur(); };
$("prev").onclick = () => jump(-1);
$("next").onclick = () => jump(1);
function resize(factor) {
    if (!pdf) return;
    zoom = factor ? Math.max(.25, Math.min(4, Number(viewer.firstChild.dataset.scale) * factor)) : 0;
    render().catch(report);
}
$("plus").onclick = () => resize(1.2);
$("minus").onclick = () => resize(1/1.2);
function setZoom(value) {
    fitPage = value === "page";
    fitHeight = value === "height";
    zoom = value === "width" || fitPage || fitHeight ? 0 : value === "actual" ? 4/3 : Number(value)/75;
    render().catch(report);
}
$("zoom").onclick = () => popup($("zoom"), {
    "Fit width":()=>setZoom("width"), "Fit page":()=>setZoom("page"),
    ...Object.fromEntries([75,100,125,150,200].map(n=>[n+"%",()=>setZoom(n)])),
    "Open PDF in new tab":()=>{if(preview) window.open(preview,"_blank","noopener");}
});
let resizeTimer;
new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {editor.refresh();render().catch(report);},120);
}).observe(viewer);

function setMode(visual) {
    editor.setVisual(visual);
    $("visual").setAttribute("aria-pressed",String(visual));
    $("code").setAttribute("aria-pressed",String(!visual));
    $("code").classList.toggle("active",!visual);
    $("visual").classList.toggle("active",visual);
    $("surface").classList.toggle("visual",visual);
    editor.refresh();
}
$("code").onclick = () => setMode(false);
$("visual").onclick = () => setMode(true);
function applyStyle(command) {
    const start = editor.getCursor("from");
    const end = editor.getCursor("to");
    if (start.line !== end.line) return report(Error("Choose one line to format as a heading."));
    const row = editor.getLine(start.line);
    const heading = row.match(/^(\s*)\\(?:section|subsection|subsubsection|paragraph|subparagraph)(\*?)\{((?:[^{}]|\{[^{}]*\})*)\}(.*)$/);
    const selected = !heading && editor.somethingSelected();
    const text = heading ? heading[3] : selected ? editor.getSelection() : row.trimStart();
    const indent = selected ? "" : heading?.[1] ?? row.match(/^\s*/)[0];
    const prefix = command ? "\\"+command+(heading?.[2] || "")+"{" : "";
    const content = command ? text || "Heading" : text;
    const offset = (selected ? start.ch : 0) + indent.length + prefix.length;
    editor.replaceRange(indent+prefix+content+(command ? "}" : "")+(heading?.[4] || ""),
        {line:start.line,ch:selected ? start.ch : 0}, {line:start.line,ch:selected ? end.ch : row.length});
    editor.setSelection({line:start.line,ch:offset},{line:start.line,ch:offset+content.length});
    editor.focus();
}
function replaceSelected(source,start=0,length=source.length){
    editor.replaceSelected(source,start,length);
    editor.focus();
}
function wrap(command) {
    const from=editor.getCursor("from"),to=editor.getCursor("to");
    const row=editor.getLine(from.line);
    if(from.line===to.line){
        const group=formattedGroups(row).find(g=>g.command===command &&
            ((from.ch===g.from && to.ch===g.to)||(from.ch===g.start&&to.ch===g.to+1)||
             (from.ch===to.ch&&from.ch>=g.from&&from.ch<=g.to)));
        if(group){
            editor.setSelection({line:from.line,ch:group.start},{line:from.line,ch:group.to+1});
            replaceSelected(row.slice(group.from,group.to));
            return;
        }
    }
    const text=editor.getSelection() || (command==="ensuremath"?"x":"text");
    const prefix="\\"+command+"{";
    replaceSelected(prefix+text+"}",prefix.length,text.length);
}
function formatList(kind){
    const from=editor.getCursor("from"),to=editor.getCursor("to");
    const last=to.line>from.line&&to.ch===0?to.line-1:to.line;
    editor.setSelection({line:from.line,ch:0},{line:last,ch:editor.getLine(last).length});
    const source=editor.getSelection();
    const list=listSource(source,kind);
    if(source)replaceSelected(list);
    else replaceSelected(list,list.indexOf("\\item ")+6,0);
}
function insertBlock(type,preferred){
    const index=active,version=editNumber;
    dialogs.current.insert({type,assets:preferred?[preferred,...project.assets.filter(p=>p!==preferred)]:project.assets,insert:source=>{
        if(index!==active || version!==editNumber)throw Error("The editor changed. Reopen this dialog to insert.");
        const start=editor.getCursor("from"),end=editor.getCursor("to");
        const prefix=start.ch?"\n":"";
        const suffix=end.ch<editor.getLine(end.line).length?"\n":"";
        const value=prefix+source+suffix;
        replaceSelected(value,value.length,0);
    }});
}
async function goTo(index, line) {
    main.classList.remove("pdfOnly");
    if (index !== active && !await openFile(index)) return;
    editor.setCursor(line, 0);
    editor.scrollIntoView({line, ch:0}, 100);
    editor.focus();
    if (innerWidth <= 840) main.classList.add("closed");
}

if (!/Mac|iPhone|iPad/.test(navigator.platform)) $("quick").querySelector("kbd").textContent = "Ctrl K";
$("quick").onclick = () => {
    if(project) dialogs.current.jump({
        files:[...project.files],
        symbols:index=>suggestions.symbols(index),
        open:(index,line)=>goTo(index,line).catch(report)
    });
};

function requireSaved() {
    if (busy) throw Error("Wait for the current operation to finish.");
    if (dirty()) throw Error("Save your open files first.");
}
function projects() {
    try {requireSaved();location.assign("/");} catch(error){report(error);}
}
async function exportProject() {
    requireSaved();
    const blob=await (await request("archive")).blob();
    const link=document.createElement("a");
    link.download=project.name+".zip";
    link.href=URL.createObjectURL(blob);
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}
function historyData() {
    const index = active, file = files.get(index);
    if (!file) return;
    const {undo,redo} = editor.historySize();
    const current = file.doc.getValue();
    return {
        project:project.name,paths:project.files,
        select:async next=>{
            if(!await openFile(next))throw Error("Unable to open this file.");
            return historyData();
        },
        labels:async ()=>(await request("history/labels","GET",undefined,index)).json(),
        label:async (id,name)=>{await request("history/"+id+"/label","PUT",name,index);},
        path:project.files[index],current,live,dirty:!file.doc.isClean(file.generation),
        undo:undo ? actions.undo : undefined,redo:redo ? actions.redo : undefined,
        list:async ()=>(await request("history","GET",undefined,index)).json(),
        read:async id=>(await request(id ? "history/"+id : "source","GET",undefined,index)).text(),
        restore:text=>{
            if (busy || files.get(active)!==file || !file.doc.isClean(file.generation) || file.doc.getValue()!==current)
                throw Error("The editor changed or is busy. Reopen history and try again.");
            editor.replaceRange(text,{line:0,ch:0},{line:editor.lastLine(),ch:Infinity});
            editor.setCursor(0,0);
        }
    };
}
const actions = {
    projects,
    files: () => {
        if (review.isOpen) { review.setOpen(false); main.classList.remove("closed"); return; }
        main.classList.contains("searching") ? finder.close() : main.classList.toggle("closed");
    },
    locate: () => showPDF().catch(report),
    layout: () => main.classList.toggle("solo"),
    outline: () => { review.setOpen(false); finder.close(); main.classList.remove("closed");
        if ($("outline").hidden) $("toggleOutline").click();
        requestAnimationFrame(()=>($("outline").querySelector("button") || $("toggleOutline")).focus()); },
    search: () => finder.show(false),
    projectSearch: () => { review.setOpen(false); finder.show(true); },
    save: () => run(false), compile: () => run(true),
    undo: () => editor.undo(), redo: () => editor.redo(),
    bold: () => wrap("textbf"), italic: () => wrap("textit"),underline:()=>wrap("underline"),
    bullets:()=>formatList("itemize"),numbered:()=>formatList("enumerate"),
    table:()=>insertBlock("table"),figure:()=>insertBlock("figure"),equation:()=>editEquation(editor.view),
    export: () => {
        const link = document.createElement("a");
        link.download = project.files[active].split(/[\\/]/).pop();
        link.href = URL.createObjectURL(new Blob([editor.getValue()]));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href),1000);
    },
    logs: () => panels.logs(),
    settings: () => panels.show("writing"),
    help: () => panels.show("shortcuts"),
    project: () => panels.show("overview"),
    history: () => {
        const open = $("history");
        if (open) open.close();
        else if (files.has(active)) showHistory(historyData());
    },
    comments:()=>review.toggle(),
    share: () => dialogs.current.export({source:actions.export,archive:async()=>{await saved();await exportProject();},
        review:async()=>{
            await saved();
            return new File([await (await request("review")).blob()],project.name+" - review.zip",{type:"application/zip"});
        },pdf:preview ? ()=>$("download").click() : undefined})
};
const item=(label,run,shortcut,disabled=false)=>({label,run,shortcut,disabled});
const branch=(label,children)=>({label,children});
const section=(label="")=>({label,heading:true});
const toggle=(label,checked,run,radio=false)=>({label,checked,run,radio});
const menuNames=["File","Edit","Insert","View","Format","Help"];
const dialog=options=>commandDialog.current(options);
const menuPreferences={breadcrumbs:true,tabs:false,equations:true};
const viewKey="texium.view."+projectId;
try{Object.assign(menuPreferences,JSON.parse(localStorage.getItem(viewKey)));}catch{}
function updateView(){
    $("breadcrumbs").hidden=!menuPreferences.breadcrumbs;
    $("tabs").hidden=!menuPreferences.tabs;
    editor.previewMath(menuPreferences.equations);
}
function preference(label,key){
    return toggle(label,menuPreferences[key],()=>{
        menuPreferences[key]=!menuPreferences[key];
        updateView();
        localStorage.setItem(viewKey,JSON.stringify(menuPreferences));
    });
}
function layout(mode){
    main.classList.remove("focusMode");
    main.classList.toggle("solo",mode==="editor");
    main.classList.toggle("pdfOnly",mode==="pdf");
    editor.refresh();
}
function focusMode(){
    const enabled=main.classList.contains("focusMode");
    if(main.classList.contains("pdfOnly"))layout("split");
    main.classList.toggle("focusMode",!enabled);
}
function layoutMenu(){
    const solo=main.classList.contains("solo"),only=main.classList.contains("pdfOnly");
    return [section("Layout options"),
        toggle("Split view",!solo&&!only,()=>layout("split"),true),
        toggle("Editor only",solo,()=>layout("editor"),true),
        toggle("PDF only",only,()=>layout("pdf"),true),
        item("Open PDF in new tab",()=>window.open(preview,"_blank","noopener"),null,!preview),
        {...toggle("Focus mode",main.classList.contains("focusMode"),focusMode),shortcut:"Mod+Shift+M"}];
}
async function saved(){
    if(dirty()&&!busy)await run(false);
    requireSaved();
}
function download(blob,name){
    const link=document.createElement("a");
    link.href=URL.createObjectURL(blob);
    link.download=name;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),2000);
}
async function convert(format,suffix){
    await saved();
    const res=await request("document/"+format);
    download(await res.blob(),project.name+"."+suffix);
    if(res.headers.has("x-texium-warning"))message("Pandoc reported warnings. Check the downloaded document for missing content.",true);
}
function downloads(){
    return branch("Download",[
        item("Source (.zip)",async()=>{await saved();await exportProject();}),
        item("PDF (.pdf)",()=>$("download").click(),null,!preview),
        section(),item("Word (.docx)",()=>convert("docx","docx")),
        item("Markdown (.md)",()=>convert("markdown","md")),item("HTML (.html)",()=>convert("html","html")),
        section(),item("Current file",actions.export)]);
}
function renameProject(){
    dialog({title:"Rename project",label:"Project name",initial:project.name,submit:"Rename",
        description:"Updates the title in the editor and dashboard. The folder on disk keeps its name.",
        run:async displayName=>{
            const projects=await (await request("projects")).json();
            const entry=projects.find(item=>item.id===projectId);
            if(!entry)throw Error("The project is no longer available.");
            const meta={status:"active",tags:[],starred:false,...entry.meta,displayName};
            await request("projects/"+projectId,"PUT",JSON.stringify(meta));
            project.name=displayName;
            $("projectName").textContent=displayName;
            document.title=displayName+" · Texium";
        }});
}
function prepareSubmission(){
    dialog({title:"Prepare submission",label:"Search files",strict:true,
        description:"Download the files required by your publisher, then submit them through its website. Texium does not send files to a publisher.",
        choices:[{label:"Download project source",detail:"ZIP",value:"zip"},
            ...(preview?[{label:"Download last compiled PDF",detail:"PDF",value:"pdf"}]:[])],
        run:async value=>{
            if(value==="pdf")$("download").click();
            else{await saved();await exportProject();}
        }});
}
function copyProject(){
    dialog({title:"Make a copy",label:"Project name",initial:"Copy of "+project.name,submit:"Copy project",
        description:"Copies saved source files and assets. The copy starts with a new version history.",
        run:async name=>{
            if(/[\\/]/.test(name)||name.startsWith("."))throw Error("Enter a project name without a folder path.");
            await saved();
            const archive=await (await request("archive")).blob();
            const response=await fetch("/api/projects/import/"+encodeURIComponent(name),{method:"POST",headers:{Authorization:"Bearer "+key},body:archive});
            if(!response.ok)throw Error(await response.text());
            location.assign("/?project="+encodeURIComponent((await response.json()).id));
        }});
}
function wordCount(){
    dialog({title:"Word count",stats:true,description:"TeXcount reads the main document and its included files.",load:async()=>{
        await saved();
        const res=await request("document/count");
        const out=(await res.text()).trim();
        const values=out.split("|");
        if(values.length!==7||values.some(v=>!/^\d+$/.test(v)))throw Error(out||"TeXcount returned no totals.");
        const rows=["Words in text","Words in headers","Words in captions","Headers","Figures and tables","Inline equations","Displayed equations"]
            .map((label,i)=>({label,value:values[i]}));
        if(res.headers.has("x-texium-warning"))rows.push({label:"TeXcount reported warnings",value:"Check included files"});
        return rows;
    }});
}
function insertKey(kind,cmd){
    dialog({title:kind==="Citation"?"Insert citation":"Insert cross-reference",label:"Search or enter a key",
        initial:editor.getSelection(),submit:"Insert",empty:"Enter a key to insert it directly.",
        load:async()=>{
            const keys=new Map();
            for(const index of project.files.keys()){
                for(const entry of await suggestions.symbols(index)){
                    if(entry.kind===kind)keys.set(entry.name,{label:entry.name,value:entry.name,detail:project.files[index]});
                }
            }
            return [...keys.values()];
        },run:key=>{
            if(/[{}\\%\n]/.test(key))throw Error("Enter a LaTeX key without braces.");
            const text="\\"+cmd+"{"+key+"}";
            replaceSelected(text,text.length,0);
        }});
}
function insertSymbol(){
    const symbols="α alpha,β beta,γ gamma,δ delta,ε epsilon,ζ zeta,η eta,θ theta,ι iota,κ kappa,λ lambda,μ mu,ν nu,ξ xi,π pi,ρ rho,σ sigma,τ tau,υ upsilon,φ phi,χ chi,ψ psi,ω omega,Γ Gamma,Δ Delta,Θ Theta,Λ Lambda,Ξ Xi,Π Pi,Σ Sigma,Φ Phi,Ψ Psi,Ω Omega,± pm,× times,÷ div,· cdot,≤ leq,≥ geq,≠ neq,≈ approx,≡ equiv,∞ infty,∑ sum,∏ prod,∫ int,∂ partial,∇ nabla,∈ in,∉ notin,∪ cup,∩ cap,⊂ subset,⊆ subseteq,∅ emptyset,∀ forall,∃ exists,→ rightarrow,← leftarrow,↔ leftrightarrow,⇒ Rightarrow,⇔ Leftrightarrow,° circ";
    dialog({title:"Insert symbol",label:"Search symbols",strict:true,submit:"Insert",
        choices:symbols.split(",").map(pair=>{const [symbol,name]=pair.split(" ");return {symbol,label:"\\"+name,value:name};}),
        run:name=>{
            const text="\\ensuremath{\\"+name+"}";
            replaceSelected(text,text.length,0);
        }});
}
function insertLink(){
    const label=editor.getSelection();
    dialog({title:"Insert link",label:"URL",initial:"https://",description:"Include \\usepackage{hyperref} in your preamble.",submit:"Insert link",run:url=>{
        if(!/^(https?:\/\/|mailto:)\S+$/i.test(url)||/[{}\\]/.test(url))throw Error("Enter a web or email address.");
        const text=label?"\\href{"+url+"}{"+label+"}":"\\url{"+url+"}";
        replaceSelected(text,text.length,0);
    }});
}
let openThreads=[],reviewVersion=0,reviewRevision,treeClosed=false;
function markReviews(){
    review.refresh();
}
function showThreads(threads){
    ++reviewVersion;
    openThreads=threads.filter(t=>!t.resolved);
    const badge=$("commentCount");
    badge.hidden=!openThreads.length;
    badge.textContent=String(openThreads.length);
    badge.parentElement.title=openThreads.length?"Review · "+openThreads.length+" open comment"+(openThreads.length===1?"":"s"):"Review";
    review.threads(threads);
}
async function refreshReviews(){
    const version=reviewVersion;
    const response=await request("comments");
    const threads=await response.json();
    if(version===reviewVersion){reviewRevision=response.headers.get("etag");showThreads(threads);}
}
// Comment on the selection, or on the cursor line, in the review panel.
function reviewComments(){
    if(!project||!files.has(active))return;
    review.add();
}
function attachReview(){
    review.attach({
        editor,
        path:()=>project&&files.has(active)?project.files[active]:undefined,
        async load(){
            const [response,prefs]=await Promise.all([request("comments"),request("projects/settings").then(r=>r.json())]);
            reviewRevision=response.headers.get("etag");
            const threads=await response.json();
            showThreads(threads);
            return {threads,author:prefs.name||"Local author"};
        },
        async save(threads){
            const response=await request("comments","PUT",JSON.stringify(threads),active,undefined,reviewRevision);
            reviewRevision=response.headers.get("etag");
            showThreads(threads);
        },
        async jump({path,line,column,quote}){
            const index=project.files.indexOf(path);
            if(index<0)throw Error("This file was moved or deleted.");
            if(index!==active&&!await openFile(index))throw Error("Could not open this file.");
            const doc=editor.view.state.doc;
            const from=editor.locateReview({line,column,quote});
            if(from<0)throw Error("The quoted text has changed or was removed.");
            await goTo(index,doc.lineAt(from).number-1);
            editor.view.dispatch({selection:{anchor:from,head:from+quote.length},scrollIntoView:true});
            requestAnimationFrame(()=>editor.focus());
        },
        // The review tab replaces the left panel, as other rail tabs do.
        opened(open){
            main.classList.toggle("reviewing",open);
            if(open){treeClosed=main.classList.contains("closed");main.classList.add("closed");}
            else if(!treeClosed&&!mobile.matches)main.classList.remove("closed");
            editor.refresh();
        }
    });
}
function insertComment(){
    dialog({title:"Insert comment",label:"LaTeX comment",description:"Adds a % comment above the selected line in the source.",submit:"Insert comment",run:note=>{
        const line=editor.getCursor("from").line;
        const point={line,ch:0};
        editor.replaceRange("% "+note+"\n",point,point);editor.focus();
    }});
}
async function importImage(file,name){
    if(!file||!/\.(png|jpe?g|pdf)$/i.test(name)||/[\\{}%#$^~&/]/.test(name))throw Error("Choose a PNG, JPEG or PDF with a simple file name.");
    if(file.size>2097152)throw Error("Choose an image up to 2 MiB.");
    await changeFile("upload","",name,file);
    insertBlock("figure",name);
}
function fromComputer(){
    dialog({title:"Insert figure from computer",label:"Image file",accept:".png,.jpg,.jpeg,.pdf",submit:"Upload",
        run:(_,file)=>importImage(file,file.name)});
}
function fromProject(){
    const sources=[];
    dialog({title:"Insert figure from another project",label:"Search project images",strict:true,submit:"Copy file",
        empty:"No PNG, JPEG or PDF files found in other active projects.",
        load:async()=>{
            for(const other of await (await request("projects")).json()){
                if(other.id===projectId||(other.meta.status??"active")!=="active")continue;
                const headers={Authorization:"Bearer "+key,"X-Texium-Project":other.id};
                const res=await fetch("/api/figures",{headers});
                if(!res.ok)continue;
                const info=await res.json();
                info.assets.forEach((path,index)=>{
                    if(/\.(png|jpe?g|pdf)$/i.test(path))sources.push({path,index,headers:{...headers,"X-Texium-Tree":info.generation},project:other.name});
                });
            }
            return sources.map((s,i)=>({label:s.path,detail:s.project,value:String(i)}));
        },run:async value=>{
            const {path,index,headers}=sources[Number(value)];
            const res=await fetch("/api/figure/"+index,{headers});
            if(!res.ok)throw Error(await res.text());
            const name=path.split("/").pop();
            let target=name;
            for(let i=1;project.assets.includes(target);i++)target=name.replace(/\.[^.]+$/,ext=>"-"+i+ext);
            await importImage(await res.blob(),target);
        }});
}
function fromUrl(){
    dialog({title:"Insert figure from URL",label:"Public HTTPS image URL",submit:"Import",
        description:"Downloads a copy into the project. The site must allow browser access to the file.",
        run:async text=>{
            const url=new URL(text);
            if(url.protocol!=="https:"||url.username||url.password)throw Error("Use a public HTTPS link.");
            const worker=new Worker("/image-import.js");
            try{
                const blob=await new Promise((resolve,reject)=>{
                    worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data);
                    worker.onerror=()=>reject(Error("Image import failed."));
                    worker.postMessage(url.href);
                });
                const ext={"image/png":"png","image/jpeg":"jpg","application/pdf":"pdf"}[blob.type];
                const name=decodeURIComponent(url.pathname.split("/").pop()).replace(/\.[^.]*$/,"").replace(/[^\w.-]/g,"-");
                await importImage(blob,(name||"figure")+"."+ext);
            }finally{worker.terminate();}
        }});
}
function selectCase(upper){
    if(!editor.somethingSelected())return;
    const text=editor.getSelection();
    replaceSelected(upper?text.toUpperCase():text.toLowerCase());
}
function lineDialog(){
    dialog({title:"Go to line",label:"Line number",initial:String(editor.getCursor().line+1),submit:"Go to line",run:number=>{
        if(!/^\d+$/.test(number)||+number<1||+number>editor.lastLine()+1)throw Error("Enter a line from 1 to "+(editor.lastLine()+1)+".");
        return goTo(active,+number-1);
    }});
}
const styles={"Normal text":"","Section":"section","Subsection":"subsection","Subsubsection":"subsubsection","Paragraph":"paragraph","Subparagraph":"subparagraph"};
const paragraphItems=()=>Object.entries(styles).map(([label,cmd])=>toggle(label,$("styleLabel").textContent===label,()=>applyStyle(cmd),true));
function headerMenus(){
    const {undo,redo}=editor.historySize();
    const add=name=>item(name,()=>document.querySelector('#addSlot [title="'+name+'"]').click());
    const zoom=branch("PDF zoom",[
        item("Zoom in",()=>resize(1.2),null,!pdf),item("Zoom out",()=>resize(1/1.2),null,!pdf),
        item("Fit width",()=>setZoom("width"),null,!pdf),item("Fit height",()=>setZoom("height"),null,!pdf)]);
    return {
        File:[add("New file"),add("New folder"),add("Upload file"),item("Make a copy",copyProject),
            section(),item("Version history",actions.history),item("Word count",wordCount),
            section(),item("Share",actions.share),item("Submit",prepareSubmission),section(),downloads(),section(),item("Settings",actions.settings),
            section(),item("Save all",actions.save,"Mod+S",busy),item("Recompile",actions.compile,"Mod+Enter",busy)],
        Edit:[item("Undo",actions.undo,"Mod+Z",!undo),item("Redo",actions.redo,"Mod+Shift+Z",!redo),
            section(),item("Find",actions.search,"Mod+F"),item("Select all",()=>editor.command("selectAll"),"Mod+A"),
            item("Search project",actions.projectSearch,"Mod+Shift+F"),item("Go to line",lineDialog,"Mod+Shift+L"),
            section(),item("Show suggestions",()=>{editor.focus();suggestions.show();},"Ctrl+Space"),
            item("Toggle comment",()=>editor.command("toggleLineComment"),"Mod+/"),
            item("Delete line",()=>editor.command("deleteLine"),"Mod+D")],
        Insert:[branch("Math",[item("Inline math",()=>editEquation(editor.view,false)),item("Display math",()=>editEquation(editor.view,true))]),
            item("Symbol",insertSymbol),
            branch("Figure",[item("From computer",fromComputer),item("From project files",actions.figure),
                item("From another project",fromProject),item("From URL",fromUrl)]),
            item("Table",actions.table),item("Citation",()=>insertKey("Citation","cite")),item("Link",insertLink),
            item("Cross-reference",()=>insertKey("Label","ref")),section(),item("Comment",reviewComments,"Mod+Alt+M"),item("LaTeX comment",insertComment)],
        View:[...layoutMenu(),section("Editor settings"),preference("Show breadcrumbs","breadcrumbs"),preference("Show editor tabs","tabs"),
            preference("Show equation preview","equations"),section(),item("Command palette",palette,"Mod+Shift+P"),
            item("Jump to…",()=>$("quick").click(),"Mod+K"),item("Toggle files",actions.files),
            section("PDF preview"),item("Presentation mode",present,null,!pdf||!document.fullscreenEnabled),
            zoom,item("Show in PDF",actions.locate,"Mod+Alt+J",!pdf)],
        Format:[item("Bold",actions.bold,"Mod+B"),item("Italics",actions.italic,"Mod+I"),item("Underline",actions.underline),item("Monospace",()=>wrap("texttt")),
            section(),item("Bulleted list",actions.bullets),item("Numbered list",actions.numbered),
            item("Increase indentation",()=>editor.command("indentMore"),"Tab"),item("Decrease indentation",()=>editor.command("indentLess"),"Shift+Tab"),
            section("Paragraph styles"),...paragraphItems(),section(),item("Uppercase",()=>selectCase(true),"Mod+U",!editor.somethingSelected()),
            item("Lowercase",()=>selectCase(false),"Mod+Shift+U",!editor.somethingSelected())],
        Help:[item("Keyboard shortcuts",actions.help),item("Documentation",()=>window.open("https://www.learnlatex.org/en/","_blank","noopener,noreferrer")),
            section(),item("Compilation details",actions.logs),item("Project info",actions.project)]
    };
}
function palette(){
    const commands=[];
    function collect(group,items){
        for(const entry of items){
            if(entry.children)collect(group+" › "+entry.label,entry.children);
            else if(entry.run&&!entry.disabled&&entry.run!==palette)commands.push({label:entry.label,detail:group,run:entry.run,value:String(commands.length)});
        }
    }
    for(const [label,entries] of Object.entries(headerMenus()))collect(label,entries);
    let chosen;
    dialog({title:"Command palette",label:"Find a command",strict:true,choices:commands,
        run:value=>{chosen=commands[Number(value)];},done:()=>{if(chosen)requestAnimationFrame(()=>invoke(chosen.run));}});
}
function invoke(run){
    try{Promise.resolve(run()).catch(report);}catch(error){report(error);}
}
let trigger;
function hidePopup(restore=false){
    if(!trigger)return;
    const old=trigger;
    trigger=null;
    old.setAttribute("aria-expanded","false");
    old.removeAttribute("aria-controls");
    renderMenu();
    if(restore===true)old.focus({preventScroll:true});
}
function switchMenu(delta){
    const anchors=[...$("menus").children].filter(b=>b.offsetWidth);
    const index=anchors.indexOf(trigger);
    if(index>=0)anchors[(index+delta+anchors.length)%anchors.length].click();
}
function popup(anchor,options,last=false){
    if(trigger===anchor)return hidePopup(true);
    hidePopup();
    const current=anchor.classList.contains("style")?$("styleLabel").textContent:
        anchor.id==="zoom"?(zoom?Math.round(zoom*75)+"%":fitPage?"Fit page":"Fit width"):null;
    const header=Array.isArray(options)&&!!anchor.closest("header");
    const showEditor=anchor.parentElement===$("menus")&&["Edit","Insert","Format"].includes(anchor.textContent);
    const entries=Array.isArray(options)?options:Object.entries(options).map(([name,run])=>
        current?toggle(name,name===current,run,true):item(name,run));
    function prepare(items){
        return items.map(entry=>entry.children?{...entry,children:prepare(entry.children)}:
            entry.run?{...entry,run:()=>{
                if(showEditor&&main.classList.contains("pdfOnly"))layout("split");
                invoke(entry.run);
            }}:entry);
    }
    trigger=anchor;
    anchor.setAttribute("aria-expanded","true");
    anchor.setAttribute("aria-controls","popup");
    renderMenu({anchor,items:prepare(entries),close:hidePopup,switchMenu,header,last});
}
document.addEventListener("click",event=>{
    if(trigger&&!trigger.contains(event.target)&&!$("menuHost").contains(event.target))hidePopup();
},true);
window.addEventListener("resize",()=>hidePopup());
for(const anchor of $("menus").children){
    const open=last=>{if(project&&files.has(active))popup(anchor,headerMenus()[anchor.textContent],last);};
    anchor.onclick=()=>open(false);
    anchor.onpointerenter=e=>{
        if(e.pointerType==="mouse"&&trigger!==anchor&&trigger?.parentElement===$("menus"))open(false);
    };
    anchor.onkeydown=e=>{
        if(!["ArrowLeft","ArrowRight","ArrowDown","ArrowUp"].includes(e.key))return;
        e.preventDefault();e.stopPropagation();
        if(e.key==="ArrowLeft"||e.key==="ArrowRight"){
            const anchors=[...$("menus").children];
            anchors[(anchors.indexOf(anchor)+(e.key==="ArrowLeft"?-1:1)+anchors.length)%anchors.length].focus();
        }else open(e.key==="ArrowUp");
    };
}
document.addEventListener("keydown",event=>{
    if(!["ArrowDown","ArrowUp"].includes(event.key)||$("menuHost").contains(event.target))return;
    const anchor=event.target.closest('[aria-haspopup="menu"]');
    if(!anchor)return;
    event.preventDefault();
    anchor.click();
    if(event.key==="ArrowUp")$("popup")?.querySelector("button:last-child")?.focus();
});
Object.assign(actions,{
    projectMenu:node=>popup(node,[item("Submit",prepareSubmission),section(),...downloads().children,
        section(),item("Make a copy",copyProject),item("Rename",renameProject),section(),item("Project info",actions.project),
        item("Project settings",actions.settings),item("Version history",actions.history),item("Export a copy",actions.share),item("All projects",actions.projects)]),
    layoutMenu:node=>popup(node,layoutMenu()),
    compiler:node=>popup(node,{
        [live?"Turn off automatic compilation":"Turn on automatic compilation"]:()=>$("live").click(),
        "Recompile from scratch":()=>invoke(recompileFresh),"Clear cached files":()=>invoke(clearCache),
        "Other logs and files":()=>invoke(outputFiles),
        "Compiler settings":()=>panels.show("compiler"),"Compilation details":actions.logs
    }),
    mobileMenu:node=>{
        const groups=headerMenus();
        popup(node,[...menuNames.map(name=>branch(name,groups[name])),section(),item("Version history",actions.history),
            item("Comments",reviewComments),item("Share",actions.share),item("Export",actions.share),item("Show in PDF",actions.locate),item("Project settings",actions.settings)]);
    },
    insert:node=>popup(node,{Table:actions.table,Figure:actions.figure,Equation:actions.equation,
        Section:()=>wrap("section"),Subsection:()=>wrap("subsection"),Citation:()=>insertKey("Citation","cite"),
        Reference:()=>insertKey("Label","ref"),Bold:actions.bold,Italic:actions.italic,Underline:actions.underline,
        Monospace:()=>wrap("texttt"),"Bulleted list":actions.bullets,"Numbered list":actions.numbered}),
    style:node=>popup(node,paragraphItems())
});
for(const node of document.querySelectorAll('[data-action="style"],[data-action="insert"],[data-action="mobileMenu"],#zoom')){
    node.setAttribute("aria-haspopup","menu");
    node.setAttribute("aria-expanded","false");
}
document.querySelectorAll("[data-action]").forEach(node => node.onclick = () => actions[node.dataset.action](node));
$("compile").onclick = () => running ? stopBuild() : actions.compile();
for (const bar of document.querySelectorAll(".split")) {
    bar.onpointerdown = e => {
        if (e.target !== bar) return;
        bar.setPointerCapture(e.pointerId);
        bar.onpointermove = event => {
            const x = event.clientX;
            if (bar.id === "sideSplit") main.style.setProperty("--side",Math.max(190,Math.min(innerWidth*.4,x-48))+"px");
            else {
                const width = x - $("editor").getBoundingClientRect().left;
                main.style.setProperty("--ratio",Math.min(4,Math.max(.25,width/Math.max(1,innerWidth-x)))+"fr");
            }
        };
        bar.onlostpointercapture = () => bar.onpointermove=null;
    };
}
window.addEventListener("beforeunload", event => {
    if (dirty()) {event.preventDefault();event.returnValue = true;}
});
window.addEventListener("keydown", event => {
    if (document.querySelector("dialog[open]") || document.querySelector(".choiceList")) return;
    if(trigger&&$("menuHost").contains(event.target)){
        if(!event.ctrlKey&&!event.metaKey)return;
        hidePopup();
        editor.focus();
    }
    if(document.fullscreenElement===viewer)return;
    if (event.key === "Escape") {
        if (editor.completing) return;
        if (trigger) { trigger.focus(); hidePopup(); }
        else if (main.classList.contains("searching")) finder.close();
        else if (!$("report").hidden) panels.logs(false);
        else if (comparing) $("compare").click();
        else message("");
        return;
    }
    if (!event.metaKey && !event.ctrlKey) return;
    if(event.target.closest("textarea,input,select"))return;
    if(event.altKey&&event.code==="KeyM"){event.preventDefault();reviewComments();return;}
    if (event.altKey && event.code === "KeyJ") {
        event.preventDefault();
        actions.locate();
        return;
    }
    if (event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        actions.projectSearch();
        return;
    }
    if(editor.view.hasFocus){
        const cmd={KeyL:event.shiftKey?lineDialog:null,KeyD:()=>editor.command("deleteLine"),
            Slash:()=>editor.command("toggleLineComment"),KeyU:()=>selectCase(!event.shiftKey)}[event.code];
        if(cmd){event.preventDefault();event.stopPropagation();cmd();return;}
    }
    if(event.shiftKey&&event.code==="KeyM"){event.preventDefault();focusMode();return;}
    if(event.shiftKey&&event.code==="KeyP"){event.preventDefault();palette();return;}
    const action = {k:()=>$("quick").click(),s:actions.save,Enter:actions.compile,f:actions.search,b:actions.bold,i:actions.italic}[event.key];
    if (action) {event.preventDefault(); action();}
},true);
try {
    project = await (await request("project")).json();
    $("projectName").textContent = project.name;
    document.title = project.name + " · Texium";
    panels = workspace({dialogs,editor,request,project,files,goTo,apply:settingsChanged,report,clearCache,outputFiles});
    suggestions = completion({project,editor,files,active:()=>active,automatic:()=>$("autoSuggest").checked,
        read:async index=>(await request("source","GET",undefined,index)).text()});
    finder = search({editor,project,files,request,active:()=>active,openFile,report});
    tree();
    updateView();
    attachReview();
    await openFile(0);
    refreshReviews().catch(report);
    window.addEventListener("focus",()=>refreshReviews().catch(report));
    const requestedFile=new URLSearchParams(location.search).get("file");
    const requestedIndex=project.files.indexOf(requestedFile);
    if(requestedIndex>0)await openFile(requestedIndex);
    if ($("onOpen").checked) await run(true);
    else result("Ready to compile", "pending");
} catch (error) {
    if (!project && error.response?.status===404) location.replace("/");
    else report(error);
}
