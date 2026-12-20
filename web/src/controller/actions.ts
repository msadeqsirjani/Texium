import {dialogs} from "../ui/panels";
import {serverMode} from "../session";
import {permissions} from "./permissions";
import {editEquation} from "../editor/equation";
import {review} from "../review/review";
import {showHistory} from "../history/history";
import {editor, files, projectId, request, state} from "./context";
import {$, main} from "./dom";
import {compile, recompileFresh, stopBuild} from "./build";
import {goTo} from "./documents";
import {fromComputer, fromProject, fromUrl} from "./figures";
import {formatList, insertFigure, insertKey, insertLink, insertSymbol, insertTable, wrap} from "./formatting";
import {historyData} from "./history";
import {layoutMenu} from "./layout";
import {downloads, headerMenus, menuNames, paragraphItems} from "./menus";
import {report} from "./notify";
import {compare, showPDF, showVisibleSource} from "./pdf";
import {branch, item, popup, section, toggle} from "./popup";
import {copyProject, exportProject, prepareSubmission, projects, renameProject, saved} from "./project";
import {reviewComments} from "./reviews";

export const actions = {
    projects,
    jump: () => {
        if(state.project) dialogs.current!.jump({
            files:[...state.project.files],
            symbols:index=>state.suggestions.symbols(index),
            open:(index,line)=>goTo(index,line).catch(report)
        });
    },
    files: () => {
        if (review.isOpen) { review.setOpen(false); main.classList.remove("closed"); return; }
        main.classList.contains("searching") ? state.finder.close() : main.classList.toggle("closed");
    },
    locate: () => showPDF().catch(report),
    locateSource: () => showVisibleSource().catch(report),
    layout: () => main.classList.toggle("solo"),
    search: () => state.finder.show(false),
    projectSearch: () => { review.setOpen(false); state.finder.show(true); },
    compile,
    undo: () => editor.undo(), redo: () => editor.redo(),
    bold: () => wrap("textbf"), italic: () => wrap("textit"),underline:()=>wrap("underline"),
    bullets:()=>formatList("itemize"),numbered:()=>formatList("enumerate"),
    link:insertLink,comment:reviewComments,symbol:insertSymbol,
    citation:()=>insertKey("Citation","cite"),crossReference:()=>insertKey("Label","ref"),
    tableMenu:(node:HTMLElement)=>popup(node,[{label:"Insert table",grid:insertTable}]),figure:()=>insertFigure(),equation:()=>editEquation(editor.view),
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
        else if (files.has(state.active)) saved().catch(report).then(() => showHistory(historyData()));
    },
    comments:()=>review.toggle(),
    // On a server, Share manages who can open the project. Locally it exports a copy.
    share: (): void => serverMode ? dialogs.current!.share({project:projectId,name:state.project.name,role:state.project.role??"owner"}) : actions.exportCopy(),
    exportCopy: (): void => dialogs.current!.export({source:actions.export,archive:async()=>{await saved();await exportProject();},
        review:async()=>{
            await saved();
            return new File([await (await request("review")).blob()],state.project.name+" - review.zip",{type:"application/zip"});
        },pdf:state.preview ? ()=>$("download").click() : undefined}),
    // Menus opened by a toolbar or header button.
    projectMenu:(node:HTMLElement):void=>popup(node,[item("Submit",prepareSubmission),section(),...downloads().children,
        section(),item("Make a copy",copyProject),...(permissions.owner?[item("Rename",renameProject)]:[]),section(),item("Project info",actions.project),
        item("Project settings",actions.settings),item("Version history",actions.history),item("Export a copy",actions.exportCopy),item("All projects",actions.projects)]),
    layoutMenu:(node:HTMLElement)=>popup(node,layoutMenu()),
    compiler:(node:HTMLElement):void=>{
        const option=(label:string,id:"automatic"|"compileMode"|"stopOnError",value:string|boolean)=>
            ({...toggle(label,state.panels.setting(id)===value,()=>state.panels.set(id,value),true),trailing:true});
        popup(node,[section("Auto compile"),option("On","automatic",true),option("Off","automatic",false),
            section("Compile mode"),option("Normal","compileMode","normal"),option("Fast [draft]","compileMode","draft"),
            section("Compile error handling"),option("Stop on first error","stopOnError",true),
            option("Try to compile despite errors","stopOnError",false),
            section(),item("Stop compilation",stopBuild,null,!state.running),
            item("Recompile from scratch",recompileFresh,null,state.busy),
            section(),item("Compare with previous PDF",compare,null,!state.previous||state.busy)]);
    },
    mobileMenu:(node:HTMLElement):void=>{
        const groups=headerMenus();
        popup(node,[...menuNames.map(name=>branch(name,groups[name])),section(),item("Version history",actions.history),
            item("Comments",reviewComments),item("Share",actions.share),item("Export",actions.exportCopy),item("Show in PDF",actions.locate),item("Project settings",actions.settings)]);
    },
    math:(node:HTMLElement)=>popup(node,[{...item("Inline",()=>editEquation(editor.view,false)),icon:"inline"},
        {...item("Display",()=>editEquation(editor.view,true)),icon:"display"}]),
    figureMenu:(node:HTMLElement)=>popup(node,[{...item("Upload from computer",fromComputer),icon:"upload"},
        {...item("From project files",actions.figure),icon:"inbox"},
        {...item("From another project",fromProject),icon:"folder"},{...item("From URL",fromUrl),icon:"web"}]),
    listMenu:(node:HTMLElement)=>popup(node,[{...item("Bulleted list",actions.bullets),icon:"bullets"},
        {...item("Numbered list",actions.numbered),icon:"numbers"}]),
    style:(node:HTMLElement)=>popup(node,paragraphItems())
};
