import { getDocument, GlobalWorkerOptions } from "/pdf.min.mjs";
GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
const $ = id => document.getElementById(id);
const main = document.querySelector("main");
const dialog = document.querySelector("dialog");
const key = location.hash.slice(1) || sessionStorage.getItem("session");
if (key) sessionStorage.setItem("session", key);
history.replaceState(null, "", "/");

function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#icon-" + name);
    svg.append(use);
    return svg;
}
document.querySelectorAll("[data-icon]").forEach(node => node.prepend(icon(node.dataset.icon)));

const editor = CodeMirror($("surface"), {
    mode: "stex", lineNumbers: true, lineWrapping: true, styleActiveLine: true,
    readOnly: true, tabSize: 2, indentUnit: 2
});
let project, active = 0, busy = false, preview, lastMessage = "Ready";
const files = new Map();

async function request(route, method = "GET", body, index = 0) {
    const headers = { Authorization: "Bearer " + key, "X-Texium-File": index };
    if (method !== "GET") headers["If-Match"] = files.get(index).revision;
    const response = await fetch("/api/" + route, {method, headers, body});
    if (response.status === 403 && method === "GET") throw Error("Open the private URL printed by texium serve.");
    if (!response.ok) throw Error(await response.text() || response.statusText);
    return response;
}

function message(text, error = false) {
    lastMessage = text;
    $("message").textContent = text;
    $("message").hidden = !error;
    $("message").classList.toggle("error", error);
}
function report(error) { message(error.message, true); }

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
function status() {
    $("state").textContent = dirty() ? "Unsaved changes" : "Saved";
    $("save").disabled = busy || !dirty();
    $("compile").disabled = busy || !files.has(0);
    $("compile").textContent = busy ? "Working…" : "Recompile";
}
function outline() {
    $("outline").replaceChildren();
    editor.eachLine(line => {
        const match = line.text.match(/^\s*\\(chapter|(?:sub)*section)\*?\{([^}]+)\}/);
        if (!match) return;
        const node = button($("outline"), match[2], () => {
            editor.setCursor(editor.getLineNumber(line), 0);
            editor.focus();
            if (innerWidth <= 760) main.classList.add("closed");
        });
        node.style.paddingLeft = 20 + 12 * (match[1].match(/sub/g) || []).length + "px";
    });
}
let refreshTimer;
editor.on("changes", () => {
    status();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { outline(); if (visual) formatView(); }, 160);
});
let opening = 0;
async function openFile(index) {
    const turn = ++opening;
    if (!files.has(index)) {
        const response = await request("source", "GET", undefined, index);
        const doc = new CodeMirror.Doc(await response.text(), "stex");
        if (turn !== opening) return;
        files.set(index, {doc, revision: response.headers.get("etag"), generation: doc.changeGeneration()});
    }
    setMode(false);
    active = index;
    editor.swapDoc(files.get(index).doc);
    editor.setOption("readOnly", false);
    $("filename").textContent = project.files[index];
    document.querySelectorAll("#tree button").forEach(b => b.classList.toggle("selected", +b.dataset.index === index));
    if (innerWidth <= 760) main.classList.add("closed");
    outline();
    status();
}
function tree() {
    const folders = new Map();
    project.files.forEach((path, index) => {
        const parts = path.split(/[\\/]/);
        const name = parts.pop();
        let parent = $("tree"), prefix = "";
        for (const part of parts) {
            prefix += "/" + part;
            if (!folders.has(prefix)) {
                const folder = document.createElement("details");
                const label = document.createElement("summary");
                label.append(icon("folder"), part);
                folder.append(label);
                folder.open = true;
                parent.append(folder);
                folders.set(prefix, folder);
            }
            parent = folders.get(prefix);
        }
        const node = button(parent, name, () => openFile(index).catch(report));
        node.dataset.index = index;
        node.prepend(icon(name.endsWith(".bib") ? "book-open" : "file-text"));
    });
}

async function run(build) {
    if (busy || !files.has(0)) return;
    busy = true;
    status();
    try {
        for (const [index, file] of files) {
            if (file.doc.isClean(file.generation)) continue;
            const snapshot = file.doc.changeGeneration(true);
            const res = await request("source", "PUT", file.doc.getValue(), index);
            file.revision = res.headers.get("etag");
            file.generation = snapshot;
        }
        message("Saved");
        if (build) {
            const response = await request("build", "POST", $("engine").value);
            const blob = await response.blob();
            const next = await getDocument({data: await blob.arrayBuffer(), isEvalSupported:false}).promise;
            if (preview) URL.revokeObjectURL(preview);
            preview = URL.createObjectURL(blob);
            $("download").href = preview;
            $("download").hidden = false;
            const previous = pdf;
            pdf = next;
            $("pages").textContent = "/ " + pdf.numPages;
            await render();
            previous?.destroy();
            message("Compilation succeeded.");
        }
    } catch (error) { report(error); }
    finally { busy = false; status(); }
}

let pdf, zoom = 0, rendering = 0;
const viewer = $("pdf");
async function render() {
    if (!pdf || !viewer.clientWidth) return;
    const version = ++rendering;
    const ratio = viewer.scrollTop / viewer.scrollHeight;
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number++) {
        const page = await pdf.getPage(number);
        if (version !== rendering) return;
        const fit = (viewer.clientWidth - 32) / page.getViewport({scale:1}).width;
        const scale = zoom || fit;
        const viewport = page.getViewport({scale});
        const canvas = document.createElement("canvas");
        canvas.style.width = viewport.width + "px";
        canvas.style.height = viewport.height + "px";
        canvas.dataset.scale = scale;
        canvas.setAttribute("aria-label", "Page " + number);
        pages.push({page, viewport, canvas});
    }
    viewer.replaceChildren(...pages.map(p => p.canvas));
    viewer.scrollTop = ratio * viewer.scrollHeight;
    $("zoom").textContent = Math.round(pages[0].viewport.scale * 75) + "% ⌄";
    observer.disconnect();
    pages.forEach(({canvas}, i) => {
        canvas.paint = async () => {
            const {page, viewport} = pages[i];
            const dpr = Math.min(2, devicePixelRatio, 4096 / Math.max(viewport.width, viewport.height));
            canvas.width = viewport.width * dpr;
            canvas.height = viewport.height * dpr;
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
            canvas.paint().catch(report);
        }
    }
}, {root:viewer, rootMargin:"400px"});
function updatePage() {
    if (!pdf || document.activeElement === $("page")) return;
    const middle = viewer.getBoundingClientRect().top + viewer.clientHeight / 2;
    const index = [...viewer.children].findIndex(c => c.getBoundingClientRect().bottom > middle);
    $("page").value = index < 0 ? pdf.numPages : index + 1;
}
viewer.onscroll = updatePage;
function jump(delta) {
    if (!pdf) return;
    const n = Math.max(1,Math.min(pdf.numPages, (parseInt($("page").value,10)||1) + delta));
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
$("zoom").onclick = () => resize(0);
let resizeTimer;
new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {editor.refresh();render().catch(report);},120);
}).observe(viewer);

let visual = false, marks = [];
function formatView() {
    editor.operation(() => {
        marks.forEach(mark => mark.clear());
        marks = [];
        if (!visual) return;
        editor.eachLine(line => {
            for (const match of line.text.matchAll(/\\(textbf|emph|textit|section|subsection)\{([^{}]+)\}/g)) {
                const pos = ch => ({line:editor.getLineNumber(line),ch});
                const start = match.index + match[1].length + 2;
                const end = start + match[2].length;
                const css = match[1].includes("section") ? "font-weight:bold;font-size:1.35em" :
                    match[1] === "textbf" ? "font-weight:bold" : "font-style:italic";
                marks.push(editor.markText(pos(match.index),pos(start),{collapsed:true}),
                    editor.markText(pos(start),pos(end),{css}),
                    editor.markText(pos(end),pos(end+1),{collapsed:true}));
            }
        });
    });
}
function setMode(value) {
    visual = value;
    $("code").classList.toggle("green",!visual);
    $("visual").classList.toggle("green",visual);
    $("surface").classList.toggle("visual",visual);
    formatView();
    editor.refresh();
}
$("code").onclick = () => setMode(false);
$("visual").onclick = () => setMode(true);
function wrap(command) {
    const text = editor.getSelection() || "text";
    editor.replaceSelection("\\" + command + "{" + text + "}", "end");
    const end = editor.indexFromPos(editor.getCursor()) - 1;
    editor.setSelection(editor.posFromIndex(end-text.length),editor.posFromIndex(end));
    editor.focus();
}
function info(title, text) {
    dialog.querySelector("h2").textContent = title;
    $("details").textContent = text;
    $("settings").hidden = title !== "Settings";
    dialog.showModal();
}
const actions = {
    files: () => main.classList.toggle("closed"),
    layout: () => main.classList.toggle("solo"),
    outline: () => { main.classList.remove("closed"); $("outline").querySelector("button")?.focus(); },
    search: () => { $("find").hidden = !$("find").hidden; if (!$("find").hidden) $("find").querySelector("input").focus(); },
    save: () => run(false), compile: () => run(true),
    undo: () => editor.undo(), redo: () => editor.redo(),
    bold: () => wrap("textbf"), italic: () => wrap("textit"),
    export: () => {
        const link = document.createElement("a");
        link.download = project.files[active].split(/[\\/]/).pop();
        link.href = URL.createObjectURL(new Blob([editor.getValue()]));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href),1000);
    },
    logs: () => info("Compilation details",lastMessage),
    help: () => info("Keyboard shortcuts","Ctrl / ⌘ S   Save all files\nCtrl / ⌘ Enter   Recompile\nCtrl / ⌘ F   Find in file\nCtrl / ⌘ B   Bold\nCtrl / ⌘ I   Italic"),
    settings: () => info("Settings",""),
    history: () => {
        const {undo,redo} = editor.historySize();
        info("Edit history",undo + " changes available to undo · " + redo + " to redo");
        button($("details"),"Undo",()=>{editor.undo();dialog.close();});
        button($("details"),"Redo",()=>{editor.redo();dialog.close();});
    },
    share: () => {
        info("Share a copy","Download a copy to share. Your editor session is private.");
        button($("details"),"Download current source",actions.export);
        if (preview) button($("details"),"Download PDF",()=>$("download").click());
    }
};
const menus = {
    File: {"Save all":actions.save,"Download source":actions.export,Recompile:actions.compile},
    Edit: {Undo:actions.undo,Redo:actions.redo,Find:actions.search},
    Insert: {Section:()=>wrap("section"),Subsection:()=>wrap("subsection"),Citation:()=>wrap("cite"),Reference:()=>wrap("ref"),Equation:()=>wrap("ensuremath")},
    View: {"Toggle files":actions.files,"Toggle PDF":actions.layout,"Fit width":()=>resize(0)},
    Format: {Bold:actions.bold,Italic:actions.italic,Underline:()=>wrap("underline")},
    Help: {"Keyboard shortcuts":actions.help,"Compilation details":actions.logs,Settings:actions.settings}
};
function popup(anchor, options) {
    const menu = $("popup");
    menu.replaceChildren();
    for (const [name, action] of Object.entries(options)) button(menu,name,action);
    const rect = anchor.getBoundingClientRect();
    menu.hidden = false;
    menu.style.left = Math.min(innerWidth-menu.offsetWidth-6,rect.left)+"px";
    menu.style.top = rect.bottom+"px";
}
document.addEventListener("click", () => $("popup").hidden = true,true);
for (const [name, options] of Object.entries(menus)) button($("menus"),name,e=>popup(e.currentTarget,options));
Object.assign(actions,{
    insert:node=>popup(node,menus.Insert),
    style:node=>popup(node,{Section:menus.Insert.Section,Subsection:menus.Insert.Subsection,Emphasis:()=>wrap("emph")}),
    project:node=>popup(node,menus.File)
});
document.querySelectorAll("[data-action]").forEach(node => node.onclick = () => actions[node.dataset.action](node));
$("compile").onclick = actions.compile;
$("size").oninput = e => {editor.getWrapperElement().style.fontSize=e.target.value+"px";editor.refresh();};
$("find").onsubmit = e => {
    e.preventDefault();
    const query = e.target.querySelector("input").value;
    const text = editor.getValue();
    let index = text.indexOf(query, editor.indexFromPos(editor.getCursor("to")));
    if (index < 0) index = text.indexOf(query);
    if (index >= 0) editor.setSelection(editor.posFromIndex(index),editor.posFromIndex(index+query.length));
    else message("No matches",true);
};
for (const bar of document.querySelectorAll(".split")) {
    bar.onpointerdown = e => {
        if (e.target !== bar) return;
        bar.setPointerCapture(e.pointerId);
        bar.onpointermove = event => {
            const x = event.clientX;
            if (bar.id === "sideSplit") main.style.setProperty("--side",Math.max(190,Math.min(innerWidth*.4,x-40))+"px");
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
    if (event.key === "Escape") $("popup").hidden = true;
    if (!event.metaKey && !event.ctrlKey) return;
    const action = {s:actions.save,Enter:actions.compile,f:actions.search,b:actions.bold,i:actions.italic}[event.key];
    if (action) {event.preventDefault(); action();}
},true);
try {
    project = await (await request("project")).json();
    $("title").textContent = project.name;
    document.title = project.name + " · Texium";
    tree();
    await openFile(0);
    await run(true);
} catch (error) {report(error);}
