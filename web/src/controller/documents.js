import {formattedGroups} from "../editor/format";
import {renderFiles} from "../files/files";
import {$, dirty, editor, files, icon, key, main, projectId, request, state} from "./context.js";
import {schedule} from "./build.js";
import {button, message, report, result, status} from "./notify.js";
import {popup} from "./popup.js";
import {markReviews} from "./reviews.js";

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
    if(state.project){
        const headings=[...$("outline").querySelectorAll("button")].filter(b=>Number(b.dataset.line)<=line);
        const section=headings.at(-1)?.textContent;
        // Hosted editors separate breadcrumb parts with a chevron icon.
        $("crumbSection").replaceChildren(...(section?[icon("crumb-chevron"),document.createTextNode(section)]:[]));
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
    state.editNumber++;
    result("Preview needs a build", "pending");
    schedule();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { outline(); cursor(); }, 160);
});
let opening = 0;
export async function openFile(index) {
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
    state.active = index;
    editor.open(files.get(index).doc);
    markReviews();
    $("filename").textContent = state.project.files[index];
    document.querySelectorAll("#tree button[data-index]").forEach(b => b.classList.toggle("selected", +b.dataset.index === index));
    if (innerWidth <= 840) main.classList.add("closed");
    outline();
    cursor();
    status();
    state.finder?.switched();
    return true;
}
function addTab(index) {
    const existing=$("tabs").querySelector('[data-index="'+index+'"]');
    if(existing)return existing.parentElement;
    const path=state.project.files[index];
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
    if(!file || state.busy)return;
    if(!file.doc.isClean(file.generation))return report(Error("Save "+state.project.files[index]+" before closing its tab."));
    const next=group.nextElementSibling??group.previousElementSibling;
    if(!next)return;
    file.closed=true;
    group.remove();
    if(index===state.active)openFile(Number(next.firstElementChild.dataset.index)).catch(report);
    else editor.focus();
}
export function tree() {
    renderFiles({project:state.project,popup,open:index=>openFile(index).catch(report),change:changeFile,report});
}

export async function changeFile(action, item, target, upload) {
    if (state.busy) throw Error("Wait for the current operation to finish.");
    const path = ["move","remove"].includes(action) ? item : target;
    if (path.split("/").some(part => !part || part.startsWith(".") || part.includes("\\"))) {
        throw Error("Enter a project path without hidden files or empty segments.");
    }
    const method = {create:"PUT",upload:"PUT",folder:"POST",move:"PATCH",remove:"DELETE"}[action];
    const headers = {Authorization:"Bearer "+key, "X-Texium-Project":projectId, "X-Texium-Tree":state.project.generation};
    const index = state.project.files.indexOf(item);
    const file = files.get(index);
    state.busy = true;
    clearTimeout(state.liveTimer);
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
        const remap = state.project.files.map(name=>{
            if (action==="move" && (name===item || name.startsWith(item+"/"))) name=target+name.slice(item.length);
            return positions.get(name);
        });
        const previous = [...files];
        const selected = remap[state.active] ?? 0;
        opening++;
        files.clear();
        $("tabs").replaceChildren();
        for (const [i,doc] of previous) {
            if (remap[i] !== undefined) files.set(remap[i],doc);
        }
        Object.assign(state.project,next);
        if (action === "move" || action === "remove") state.panels.moveMain(item, action === "move" ? target : "");
        state.syncId = null;
        state.editNumber++;
        result("Preview needs a build","pending");
        message("");
        tree();
        for (const [i,file] of files) if(!file.closed)addTab(i);
        const destination = ["create","upload"].includes(action) ? positions.get(target) : undefined;
        await openFile(selected);
        if (destination !== undefined) await openFile(destination).catch(report);
    } finally {
        state.busy = false;
        status();
        if (dirty()) schedule();
    }
}
export async function goTo(index, line) {
    main.classList.remove("pdfOnly");
    if (index !== state.active && !await openFile(index)) return;
    editor.setCursor(line, 0);
    editor.scrollIntoView({line, ch:0}, 100);
    editor.focus();
    if (innerWidth <= 840) main.classList.add("closed");
}
