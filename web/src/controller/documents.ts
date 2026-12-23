import {openLive} from "./live";
import {showCursors} from "./presence";
import {permissions} from "./permissions";
import {formattedGroups} from "../editor/format";
import {renderFileView} from "../files/file-view";
import {clearPicked, renderFiles, type Change} from "../files/files";
import {flatOutline, nestOutline, outlineHierarchy, type Outline} from "../outline/nest";
import {renderOutline} from "../outline/outline";
import {clientId, dirty, editor, files, projectId, request, state} from "./context";
import {$, all, children, icon, main} from "./dom";
import {delayedFlush, flush} from "./autosave";
import {authorization} from "../session";
import {schedule} from "./build";
import {button, message, report, result, status} from "./notify";
import {showPDF} from "./pdf";
import {popup} from "./popup";
import {markReviews} from "./reviews";
import {fileRemoved} from "../live/connection-notice";
import type {Tree} from "./types";

let sections: Outline[] = [], headings: number[] = [];
const texFile = () => !state.viewing && /\.tex$/i.test(state.project.files[state.active]);
function outline() {
    const flat = texFile() ? flatOutline(editor.getValue()) : [];
    sections = nestOutline(flat);
    headings = flat.map(item => item.line);
    $("toggleOutline").disabled = !texFile();
}
// Select the heading, and show it in the PDF after a double click.
function jumpToLine(line: number, syncToPdf: boolean) {
    editor.setCursor(line - 1, 0);
    editor.focus();
    if (syncToPdf) showPDF().catch(report);
    else if (innerWidth <= 840) main.classList.add("closed");
}
function cursor() {
    const {line, ch} = editor.getCursor();
    const heading = editor.getLine(line).match(/^\s*\\(section|subsection|subsubsection|paragraph|subparagraph)\*?\{/);
    $("styleLabel").textContent = heading ? heading[1][0].toUpperCase()+heading[1].slice(1) : "Normal text";
    const highlighted = headings.filter(number => number <= line+1).at(-1) ?? null;
    if(state.project){
        renderOutline(sections, highlighted, jumpToLine);
        $("crumbSection").replaceChildren(...outlineHierarchy(sections, highlighted ?? 0).flatMap(section=>
            [icon("crumb-chevron"),document.createTextNode(section.title)]));
    }
    $("cursor").textContent = "Ln " + (line+1) + "   Col " + (ch+1);
    const from=editor.getCursor("from"),to=editor.getCursor("to");
    const groups=from.line===to.line?formattedGroups(editor.getLine(from.line)):[];
    for(const [action,command] of [["bold","textbf"],["italic","textit"]]){
        const pressed=groups.some(g=>g.command===command && g.from<=from.ch && to.ch<=g.to);
        document.querySelector('.tools [data-action="'+action+'"]')!.setAttribute("aria-pressed",String(pressed));
    }
}
editor.on("cursorActivity", cursor);
editor.on("cursorActivity", () => files.get(state.active)?.live?.moved());
let refreshTimer: number | undefined;
editor.on("changes", () => {
    files.get(state.active)?.live?.changed();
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
    closeFileView();
    if (!files.has(index)) {
        const file = await openLive(index);
        if (turn !== opening) {file.live?.stop();return;}
        files.set(index, file);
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
    file.live?.moved();
    showCursors();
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
// Show an image, PDF or other asset in place of the editor.
function viewFile(path: string) {
    opening++;
    state.viewing = path;
    $("editor").classList.add("viewingFile");
    main.classList.remove("pdfOnly");
    const index = state.project.assets.indexOf(path);
    renderFileView(path, async () => (await request("figure/"+index)).blob());
    if (innerWidth <= 840) main.classList.add("closed");
    outline();
    cursor();
}
export function closeFileView() {
    clearPicked();
    if (!state.viewing) return;
    state.viewing = undefined;
    $("editor").classList.remove("viewingFile");
    renderFileView();
    outline();
    cursor();
}
export function tree() {
    renderFiles({project:state.project,popup,open:index=>openFile(index).catch(report),view:viewFile,change:changeFile,report,readOnly:!permissions.write});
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
    const headers: Record<string, string> = {...authorization(), "X-Texium-Project":projectId, "X-Texium-Tree":String(state.project.generation), "X-Texium-Client":clientId};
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
        if (action === "move" || action === "remove") state.panels.moveMain(item, action === "move" ? target : "");
        await applyTree(next, name => action==="move" && (name===item || name.startsWith(item+"/")) ? target+name.slice(item.length) : name);
        const destination = ["create","upload"].includes(action) ? next.files.indexOf(target) : -1;
        if (destination >= 0) await openFile(destination).catch(report);
    } finally {
        state.busy = false;
        status();
        delayedFlush();
        if (dirty()) schedule();
    }
};
/** Show a new file tree. Open files keep their edits and undo history under their
 * new positions; `rename` maps old paths to new ones after a move. */
export async function applyTree(next: Tree, rename: (name: string) => string = name => name) {
    const positions = new Map(next.files.map((name,i)=>[name,i]));
    const remap = state.project.files.map(name=>positions.get(rename(name)));
    const previous = [...files];
    const selected = remap[state.active] ?? 0;
    opening++;
    files.clear();
    $("tabs").replaceChildren();
    for (const [i,file] of previous) {
        const moved = remap[i];
        if (moved !== undefined) files.set(moved,file);
        else {
            if(!file.doc.isClean(file.generation))fileRemoved(state.project.files[i],file.doc.getValue());
            file.live?.stop();
        }
    }
    Object.assign(state.project,next);
    state.syncId = null;
    state.editNumber++;
    result("Preview needs a build","pending");
    message("");
    tree();
    for (const [i,file] of files) if(!file.closed)addTab(i);
    await openFile(selected);
}
export async function goTo(index: number, line: number) {
    main.classList.remove("pdfOnly");
    closeFileView();
    if (index !== state.active && !await openFile(index)) return;
    editor.setCursor(line, 0);
    editor.scrollIntoView({line, ch:0}, 100);
    editor.focus();
    if (innerWidth <= 840) main.classList.add("closed");
}
