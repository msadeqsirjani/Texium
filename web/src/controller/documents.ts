import {formattedGroups} from "../editor/format";
import {renderFiles, type Change} from "../files/files";
import {dirty, editor, files, key, projectId, request, state} from "./context";
import {$, all, children, icon, main} from "./dom";
import {delayedFlush, flush} from "./autosave";
import {schedule} from "./build";
import {button, message, report, result, status} from "./notify";
import {popup} from "./popup";
import {markReviews} from "./reviews";
import type {Tree} from "./types";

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
        node.dataset.line = String(n);
        const depth = match[1] === "chapter" ? 0 : 1 + (match[1].match(/sub/g) || []).length;
        node.dataset.depth = String(depth);
        node.style.paddingLeft = 24 * Math.max(1, depth) + "px";
    }
}
function cursor() {
    const {line, ch} = editor.getCursor();
    const heading = editor.getLine(line).match(/^\s*\\(section|subsection|subsubsection|paragraph|subparagraph)\*?\{/);
    $("styleLabel").textContent = heading ? heading[1][0].toUpperCase()+heading[1].slice(1) : "Normal text";
    if(state.project){
        const headings=all("button", $("outline")).filter(b=>Number(b.dataset.line)<=line);
        // Show the current heading below its parents, each after a chevron.
        const sections:string[]=[];
        let depth=Infinity;
        for(const heading of headings.reverse()){
            if(Number(heading.dataset.depth)>=depth)continue;
            depth=Number(heading.dataset.depth);
            sections.unshift(heading.textContent!);
        }
        $("crumbSection").replaceChildren(...sections.flatMap(name=>[icon("crumb-chevron"),document.createTextNode(name)]));
    }
    $("cursor").textContent = "Ln " + (line+1) + "   Col " + (ch+1);
    const from=editor.getCursor("from"),to=editor.getCursor("to");
    const groups=from.line===to.line?formattedGroups(editor.getLine(from.line)):[];
    for(const [action,command] of [["bold","textbf"],["italic","textit"]]){
        const pressed=groups.some(g=>g.command===command && g.from<=from.ch && to.ch<=g.to);
        document.querySelector('.tools [data-action="'+action+'"]')!.setAttribute("aria-pressed",String(pressed));
    }
    const nodes = children($("outline"));
    const current = nodes.filter(n => Number(n.dataset.line) <= line).pop();
    nodes.forEach(n => n.classList.toggle("current", n === current));
}
editor.on("cursorActivity", cursor);
let refreshTimer: number | undefined;
editor.on("changes", () => {
    status();
    state.editNumber++;
    result("Preview needs a build", "pending");
    delayedFlush();
    schedule();
    clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => { outline(); cursor(); }, 160);
});
let opening = 0;
export async function openFile(index: number) {
    const turn = ++opening;
    if (!files.has(index)) {
        const response = await request("source", "GET", undefined, index);
        const doc = editor.createBuffer(await response.text());
        if (turn !== opening) return;
        files.set(index, {doc, revision: response.headers.get("etag"), generation: doc.text});
    }
    const file = files.get(index)!;
    file.closed=false;
    const tab=addTab(index);
    for (const item of $("tabs").children) {
        item.classList.toggle("active",item===tab);
        item.firstElementChild!.setAttribute("aria-pressed",String(item===tab));
    }
    tab.scrollIntoView({block:"nearest",inline:"nearest"});
    state.active = index;
    editor.open(file.doc);
    markReviews();
    const path = state.project.files[index].split("/");
    $("filename").textContent = path.pop()!;
    $("filename").title = state.project.files[index];
    $("crumbFolders").replaceChildren(...path.flatMap(name=>[document.createTextNode(name),icon("crumb-chevron")]));
    all("#tree button[data-index]").forEach(b => b.classList.toggle("selected", Number(b.dataset.index) === index));
    if (innerWidth <= 840) main.classList.add("closed");
    outline();
    cursor();
    status();
    state.finder?.switched();
    return true;
}
function addTab(index: number): Element {
    const existing=$("tabs").querySelector('[data-index="'+index+'"]');
    if(existing)return existing.parentElement!;
    const path=state.project.files[index];
    const group=document.createElement("div");
    group.className="fileTab";
    const tab=button(group,path.split(/[\\/]/).pop()!,()=>openFile(index).catch(report));
    tab.title=path;
    tab.dataset.index=String(index);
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
async function closeTab(index: number,group: HTMLElement){
    const file=files.get(index);
    if(!file || state.busy)return;
    if(!file.doc.isClean(file.generation)){
        try{await flush();}catch(error){return report(error);}
    }
    const next=group.nextElementSibling??group.previousElementSibling;
    if(!next)return;
    file.closed=true;
    group.remove();
    if(index===state.active)openFile(Number((next.firstElementChild as HTMLElement).dataset.index)).catch(report);
    else editor.focus();
}
export function tree() {
    renderFiles({project:state.project,popup,open:index=>openFile(index).catch(report),change:changeFile,report});
}

export const changeFile: Change = async (action, item, target, upload) => {
    if (state.busy) throw Error("Wait for the current operation to finish.");
    // Keep the last edits in the history before the file goes away.
    if (action === "remove") await flush();
    if (state.busy) throw Error("Wait for the current operation to finish.");
    const path = ["move","remove"].includes(action) ? item : target;
    if (path.split("/").some(part => !part || part.startsWith(".") || part.includes("\\"))) {
        throw Error("Enter a project path without hidden files or empty segments.");
    }
    const method = {create:"PUT",upload:"PUT",folder:"POST",move:"PATCH",remove:"DELETE"}[action];
    const headers: Record<string, string> = {Authorization:"Bearer "+key, "X-Texium-Project":projectId, "X-Texium-Tree":String(state.project.generation)};
    const index = state.project.files.indexOf(item);
    const file = files.get(index);
    state.busy = true;
    clearTimeout(state.liveTimer);
    status();
    try {
        await state.saving;
        if (action === "remove" && index >= 0) {
            headers["If-Match"] = String(file?.revision ?? (await request("source","GET",undefined,index)).headers.get("etag"));
        }
        const url = "/api/files/"+path.split("/").map(encodeURIComponent).join("/");
        const response = await fetch(url,{method,headers,body:action==="move"?target:upload});
        if (!response.ok) throw Error(await response.text());
        const next: Tree = await response.json();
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
        for (const [i,file] of previous) {
            const moved = remap[i];
            if (moved !== undefined) files.set(moved,file);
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
        delayedFlush();
        if (dirty()) schedule();
    }
};
export async function goTo(index: number, line: number) {
    main.classList.remove("pdfOnly");
    if (index !== state.active && !await openFile(index)) return;
    editor.setCursor(line, 0);
    editor.scrollIntoView({line, ch:0}, 100);
    editor.focus();
    if (innerWidth <= 840) main.classList.add("closed");
}
