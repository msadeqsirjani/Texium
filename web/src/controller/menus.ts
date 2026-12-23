import {editEquation} from "../editor/equation";
import type {MenuItem} from "../ui/menus";
import {dialog, editor, files, state} from "./context";
import type {Choice} from "../ui/commands";
import {$, children} from "./dom";
import {actions} from "./actions";
import {fromComputer, fromProject, fromUrl} from "./figures";
import {applyStyle, insertComment, insertKey, insertLink, insertSymbol, insertTable, lineDialog, selectCase, wrap} from "./formatting";
import {layoutMenu, preference} from "./layout";
import {present, resize, setZoom} from "./pdf";
import {branch, invoke, item, popup, section, toggle, trigger, type Run} from "./popup";
import {convert, copyProject, exportProject, prepareSubmission, saved, wordCount} from "./project";
import {reviewComments} from "./reviews";
import {gitMenu} from "./git";
import {serverMode} from "../session";

export const menuNames=["File","Edit","Insert","View","Format","Help"] as const;
type MenuName=typeof menuNames[number];
export function downloads(){
    return branch("Download",[
        item("Source (.zip)",async()=>{await saved();await exportProject();}),
        item("PDF (.pdf)",()=>$("download").click(),null,!state.preview),
        section(),item("Word (.docx)",()=>convert("docx","docx")),
        item("Markdown (.md)",()=>convert("markdown","md")),item("HTML (.html)",()=>convert("html","html")),
        section(),item("Current file",actions.export)]);
}
const styles={"Normal text":"","Section":"section","Subsection":"subsection","Subsubsection":"subsubsection","Paragraph":"paragraph","Subparagraph":"subparagraph"};
export const paragraphItems=()=>Object.entries(styles).map(([label,cmd])=>toggle(label,$("styleLabel").textContent===label,()=>applyStyle(cmd),true));
export function headerMenus():Record<MenuName,MenuItem[]>{
    const {undo,redo}=editor.historySize();
    const add=(name:string)=>item(name,()=>document.querySelector<HTMLElement>('#addSlot [title="'+name+'"]')!.click());
    const zoom=branch("PDF zoom",[
        item("Zoom in",()=>resize(1.2),null,!state.pdf),item("Zoom out",()=>resize(1/1.2),null,!state.pdf),
        item("Fit width",()=>setZoom("width"),null,!state.pdf),item("Fit height",()=>setZoom("height"),null,!state.pdf)]);
    return {
        File:[add("New file"),add("New folder"),add("Upload file"),item("Make a copy",copyProject),
            section(),item("Version history",actions.history),item("Word count",wordCount),
            ...(state.project.git&&(!serverMode||state.project.role==="owner")?[branch("Git",gitMenu())]:[]),
            section(),item("Share",actions.share),item("Submit",prepareSubmission),section(),downloads(),section(),item("Settings",actions.settings),
            section(),item("Recompile",actions.compile,"Mod+Enter",state.busy)],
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
            item("Table",()=>insertTable()),item("Citation",()=>insertKey("Citation","cite")),item("Link",insertLink),
            item("Cross-reference",()=>insertKey("Label","ref")),section(),item("Comment",reviewComments,"Mod+Alt+M"),item("LaTeX comment",insertComment)],
        View:[...layoutMenu(),section("Editor settings"),preference("Show breadcrumbs","breadcrumbs"),preference("Show editor tabs","tabs"),
            preference("Show equation preview","equations"),section(),item("Command palette",palette,"Mod+Shift+P"),
            item("Jump to…",actions.jump,"Mod+K"),item("Toggle files",actions.files),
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
export function palette(){
    const commands:(Choice&{run:Run})[]=[];
    function collect(group:string,items:MenuItem[]){
        for(const entry of items){
            if(entry.children)collect(group+" › "+entry.label,entry.children);
            else if(entry.run&&!entry.disabled&&entry.run!==palette)commands.push({label:entry.label,detail:group,run:entry.run,value:String(commands.length)});
        }
    }
    for(const [label,entries] of Object.entries(headerMenus()))collect(label,entries);
    let chosen:Run|undefined;
    dialog({title:"Command palette",label:"Find a command",strict:true,choices:commands,
        run:value=>{chosen=commands[Number(value)].run;},done:()=>{const run=chosen;if(run)requestAnimationFrame(()=>invoke(run));}});
}
for(const anchor of children($("menus"))){
    const open=(last:boolean)=>{if(state.project&&files.has(state.active))popup(anchor,headerMenus()[anchor.textContent as MenuName],last);};
    anchor.onclick=()=>open(false);
    anchor.onpointerenter=e=>{
        if(e.pointerType==="mouse"&&trigger!==anchor&&trigger?.parentElement===$("menus"))open(false);
    };
    anchor.onkeydown=e=>{
        if(!["ArrowLeft","ArrowRight","ArrowDown","ArrowUp"].includes(e.key))return;
        e.preventDefault();e.stopPropagation();
        if(e.key==="ArrowLeft"||e.key==="ArrowRight"){
            const anchors=children($("menus"));
            anchors[(anchors.indexOf(anchor)+(e.key==="ArrowLeft"?-1:1)+anchors.length)%anchors.length].focus();
        }else open(e.key==="ArrowUp");
    };
}
