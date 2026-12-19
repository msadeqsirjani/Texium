import {dialogs} from "../ui/panels";
import {editEquation} from "../editor/equation";
import {review} from "../review/review";
import {showHistory} from "../history/history";
import {editor, files, request, state} from "./context";
import {$, main} from "./dom";
import {clearCache, outputFiles, recompileFresh, run} from "./build";
import {goTo} from "./documents";
import {formatList, insertBlock, insertKey, wrap} from "./formatting";
import {historyData} from "./history";
import {layoutMenu} from "./layout";
import {downloads, headerMenus, menuNames, paragraphItems} from "./menus";
import {report} from "./notify";
import {showPDF} from "./pdf";
import {branch, invoke, item, popup, section} from "./popup";
import {copyProject, exportProject, prepareSubmission, projects, renameProject, saved} from "./project";
import {reviewComments} from "./reviews";

if (!/Mac|iPhone|iPad/.test(navigator.platform)) $("quick").querySelector("kbd")!.textContent = "Ctrl K";
$("quick").onclick = () => {
    if(state.project) dialogs.current!.jump({
        files:[...state.project.files],
        symbols:index=>state.suggestions.symbols(index),
        open:(index,line)=>goTo(index,line).catch(report)
    });
};
export const actions = {
    projects,
    files: () => {
        if (review.isOpen) { review.setOpen(false); main.classList.remove("closed"); return; }
        main.classList.contains("searching") ? state.finder.close() : main.classList.toggle("closed");
    },
    locate: () => showPDF().catch(report),
    layout: () => main.classList.toggle("solo"),
    outline: () => { review.setOpen(false); state.finder.close(); main.classList.remove("closed");
        if ($("outline").hidden) $("toggleOutline").click();
        requestAnimationFrame(()=>($("outline").querySelector<HTMLElement>("button") || $("toggleOutline")).focus()); },
    search: () => state.finder.show(false),
    projectSearch: () => { review.setOpen(false); state.finder.show(true); },
    save: () => run(false), compile: () => run(true),
    undo: () => editor.undo(), redo: () => editor.redo(),
    bold: () => wrap("textbf"), italic: () => wrap("textit"),underline:()=>wrap("underline"),
    bullets:()=>formatList("itemize"),numbered:()=>formatList("enumerate"),
    table:()=>insertBlock("table"),figure:()=>insertBlock("figure"),equation:()=>editEquation(editor.view),
    export: () => {
        const link = document.createElement("a");
        link.download = state.project.files[state.active].split(/[\\/]/).pop()!;
        link.href = URL.createObjectURL(new Blob([editor.getValue()]));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href),1000);
    },
    logs: () => state.panels.logs(),
    settings: () => state.panels.show("writing"),
    help: () => state.panels.show("shortcuts"),
    project: () => state.panels.show("overview"),
    history: () => {
        const open = document.querySelector<HTMLDialogElement>("#history");
        if (open) open.close();
        else if (files.has(state.active)) showHistory(historyData());
    },
    comments:()=>review.toggle(),
    share: (): void => dialogs.current!.export({source:actions.export,archive:async()=>{await saved();await exportProject();},
        review:async()=>{
            await saved();
            return new File([await (await request("review")).blob()],state.project.name+" - review.zip",{type:"application/zip"});
        },pdf:state.preview ? ()=>$("download").click() : undefined}),
    // Menus opened by a toolbar or header button.
    projectMenu:(node:HTMLElement):void=>popup(node,[item("Submit",prepareSubmission),section(),...downloads().children,
        section(),item("Make a copy",copyProject),item("Rename",renameProject),section(),item("Project info",actions.project),
        item("Project settings",actions.settings),item("Version history",actions.history),item("Export a copy",actions.share),item("All projects",actions.projects)]),
    layoutMenu:(node:HTMLElement)=>popup(node,layoutMenu()),
    compiler:(node:HTMLElement):void=>popup(node,{
        [state.live?"Turn off automatic compilation":"Turn on automatic compilation"]:()=>$("live").click(),
        "Recompile from scratch":()=>invoke(recompileFresh),"Clear cached files":()=>invoke(clearCache),
        "Other logs and files":()=>invoke(outputFiles),
        "Compiler settings":()=>state.panels.show("compiler"),"Compilation details":actions.logs
    }),
    mobileMenu:(node:HTMLElement):void=>{
        const groups=headerMenus();
        popup(node,[...menuNames.map(name=>branch(name,groups[name])),section(),item("Version history",actions.history),
            item("Comments",reviewComments),item("Share",actions.share),item("Export",actions.share),item("Show in PDF",actions.locate),item("Project settings",actions.settings)]);
    },
    insert:(node:HTMLElement):void=>popup(node,{Table:actions.table,Figure:actions.figure,Equation:actions.equation,
        Section:()=>wrap("section"),Subsection:()=>wrap("subsection"),Citation:()=>insertKey("Citation","cite"),
        Reference:()=>insertKey("Label","ref"),Bold:actions.bold,Italic:actions.italic,Underline:actions.underline,
        Monospace:()=>wrap("texttt"),"Bulleted list":actions.bullets,"Numbered list":actions.numbered}),
    style:(node:HTMLElement)=>popup(node,paragraphItems())
};
