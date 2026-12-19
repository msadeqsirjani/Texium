import {completion} from "../editor/completion";
import {dialogs} from "../ui/panels";
import {editEquation} from "../editor/equation";
import {renderMenu} from "../ui/menus";
import {review} from "../review/review";
import {showHistory} from "../history/history";
import {search} from "./search.js";
import {workspace} from "./workspace.js";
import {$, dialog, dirty, editor, files, main, projectId, request, state} from "./context.js";
import {clearCache, outputFiles, recompileFresh, run, settingsChanged, stopBuild} from "./build.js";
import {goTo, openFile, tree} from "./documents.js";
import {fromComputer, fromProject, fromUrl} from "./figures.js";
import {applyStyle, formatList, insertBlock, insertComment, insertKey, insertLink, insertSymbol, lineDialog, selectCase, wrap} from "./formatting.js";
import {historyData} from "./history.js";
import {message, report, result} from "./notify.js";
import {present, resize, setZoom, showPDF, viewer} from "./pdf.js";
import {convert, copyProject, exportProject, prepareSubmission, projects, renameProject, saved, wordCount} from "./project.js";
import {attachReview, refreshReviews, reviewComments} from "./reviews.js";

if (!/Mac|iPhone|iPad/.test(navigator.platform)) $("quick").querySelector("kbd").textContent = "Ctrl K";
$("quick").onclick = () => {
    if(state.project) dialogs.current.jump({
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
        requestAnimationFrame(()=>($("outline").querySelector("button") || $("toggleOutline")).focus()); },
    search: () => state.finder.show(false),
    projectSearch: () => { review.setOpen(false); state.finder.show(true); },
    save: () => run(false), compile: () => run(true),
    undo: () => editor.undo(), redo: () => editor.redo(),
    bold: () => wrap("textbf"), italic: () => wrap("textit"),underline:()=>wrap("underline"),
    bullets:()=>formatList("itemize"),numbered:()=>formatList("enumerate"),
    table:()=>insertBlock("table"),figure:()=>insertBlock("figure"),equation:()=>editEquation(editor.view),
    export: () => {
        const link = document.createElement("a");
        link.download = state.project.files[state.active].split(/[\\/]/).pop();
        link.href = URL.createObjectURL(new Blob([editor.getValue()]));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href),1000);
    },
    logs: () => state.panels.logs(),
    settings: () => state.panels.show("writing"),
    help: () => state.panels.show("shortcuts"),
    project: () => state.panels.show("overview"),
    history: () => {
        const open = $("history");
        if (open) open.close();
        else if (files.has(state.active)) showHistory(historyData());
    },
    comments:()=>review.toggle(),
    share: () => dialogs.current.export({source:actions.export,archive:async()=>{await saved();await exportProject();},
        review:async()=>{
            await saved();
            return new File([await (await request("review")).blob()],state.project.name+" - review.zip",{type:"application/zip"});
        },pdf:state.preview ? ()=>$("download").click() : undefined})
};
const item=(label,run,shortcut,disabled=false)=>({label,run,shortcut,disabled});
const branch=(label,children)=>({label,children});
const section=(label="")=>({label,heading:true});
const toggle=(label,checked,run,radio=false)=>({label,checked,run,radio});
const menuNames=["File","Edit","Insert","View","Format","Help"];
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
export function layout(mode){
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
        item("Open PDF in new tab",()=>window.open(state.preview,"_blank","noopener"),null,!state.preview),
        {...toggle("Focus mode",main.classList.contains("focusMode"),focusMode),shortcut:"Mod+Shift+M"}];
}
function downloads(){
    return branch("Download",[
        item("Source (.zip)",async()=>{await saved();await exportProject();}),
        item("PDF (.pdf)",()=>$("download").click(),null,!state.preview),
        section(),item("Word (.docx)",()=>convert("docx","docx")),
        item("Markdown (.md)",()=>convert("markdown","md")),item("HTML (.html)",()=>convert("html","html")),
        section(),item("Current file",actions.export)]);
}
const styles={"Normal text":"","Section":"section","Subsection":"subsection","Subsubsection":"subsubsection","Paragraph":"paragraph","Subparagraph":"subparagraph"};
const paragraphItems=()=>Object.entries(styles).map(([label,cmd])=>toggle(label,$("styleLabel").textContent===label,()=>applyStyle(cmd),true));
function headerMenus(){
    const {undo,redo}=editor.historySize();
    const add=name=>item(name,()=>document.querySelector('#addSlot [title="'+name+'"]').click());
    const zoom=branch("PDF zoom",[
        item("Zoom in",()=>resize(1.2),null,!state.pdf),item("Zoom out",()=>resize(1/1.2),null,!state.pdf),
        item("Fit width",()=>setZoom("width"),null,!state.pdf),item("Fit height",()=>setZoom("height"),null,!state.pdf)]);
    return {
        File:[add("New file"),add("New folder"),add("Upload file"),item("Make a copy",copyProject),
            section(),item("Version history",actions.history),item("Word count",wordCount),
            section(),item("Share",actions.share),item("Submit",prepareSubmission),section(),downloads(),section(),item("Settings",actions.settings),
            section(),item("Save all",actions.save,"Mod+S",state.busy),item("Recompile",actions.compile,"Mod+Enter",state.busy)],
        Edit:[item("Undo",actions.undo,"Mod+Z",!undo),item("Redo",actions.redo,"Mod+Shift+Z",!redo),
            section(),item("Find",actions.search,"Mod+F"),item("Select all",()=>editor.command("selectAll"),"Mod+A"),
            item("Search project",actions.projectSearch,"Mod+Shift+F"),item("Go to line",lineDialog,"Mod+Shift+L"),
            section(),item("Show suggestions",()=>{editor.focus();state.suggestions.show();},"Ctrl+Space"),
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
            section("PDF preview"),item("Presentation mode",present,null,!state.pdf||!document.fullscreenEnabled),
            zoom,item("Show in PDF",actions.locate,"Mod+Alt+J",!state.pdf)],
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
export function popup(anchor,options,last=false){
    if(trigger===anchor)return hidePopup(true);
    hidePopup();
    const current=anchor.classList.contains("style")?$("styleLabel").textContent:
        anchor.id==="zoom"?(state.zoom?Math.round(state.zoom*75)+"%":state.fitPage?"Fit page":"Fit width"):null;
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
    const open=last=>{if(state.project&&files.has(state.active))popup(anchor,headerMenus()[anchor.textContent],last);};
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
        [state.live?"Turn off automatic compilation":"Turn on automatic compilation"]:()=>$("live").click(),
        "Recompile from scratch":()=>invoke(recompileFresh),"Clear cached files":()=>invoke(clearCache),
        "Other logs and files":()=>invoke(outputFiles),
        "Compiler settings":()=>state.panels.show("compiler"),"Compilation details":actions.logs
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
$("compile").onclick = () => state.running ? stopBuild() : actions.compile();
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
        else if (main.classList.contains("searching")) state.finder.close();
        else if (!$("report").hidden) state.panels.logs(false);
        else if (state.comparing) $("compare").click();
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
    state.project = await (await request("project")).json();
    $("projectName").textContent = state.project.name;
    document.title = state.project.name + " · Texium";
    state.panels = workspace({dialogs,editor,request,project:state.project,files,goTo,apply:settingsChanged,report,clearCache,outputFiles});
    state.suggestions = completion({project:state.project,editor,files,active:()=>state.active,automatic:()=>$("autoSuggest").checked,
        read:async index=>(await request("source","GET",undefined,index)).text()});
    state.finder = search({editor,project:state.project,files,request,active:()=>state.active,openFile,report});
    tree();
    updateView();
    attachReview();
    await openFile(0);
    refreshReviews().catch(report);
    window.addEventListener("focus",()=>refreshReviews().catch(report));
    const requestedFile=new URLSearchParams(location.search).get("file");
    const requestedIndex=state.project.files.indexOf(requestedFile);
    if(requestedIndex>0)await openFile(requestedIndex);
    if ($("onOpen").checked) await run(true);
    else result("Ready to compile", "pending");
} catch (error) {
    if (!state.project && error.response?.status===404) location.replace("/");
    else report(error);
}
