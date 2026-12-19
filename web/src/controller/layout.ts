import {editor, projectId, state} from "./context";
import {$, main} from "./dom";
import {item, section, toggle} from "./popup";

const menuPreferences={breadcrumbs:true,tabs:false,equations:true};
const viewKey="texium.view."+projectId;
try{Object.assign(menuPreferences,JSON.parse(localStorage.getItem(viewKey)!));}catch{}
export function updateView(){
    $("breadcrumbs").hidden=!menuPreferences.breadcrumbs;
    $("tabs").hidden=!menuPreferences.tabs;
    editor.previewMath(menuPreferences.equations);
}
export function preference(label:string,key:keyof typeof menuPreferences){
    return toggle(label,menuPreferences[key],()=>{
        menuPreferences[key]=!menuPreferences[key];
        updateView();
        localStorage.setItem(viewKey,JSON.stringify(menuPreferences));
    });
}
export function layout(mode:"split"|"editor"|"pdf"){
    main.classList.remove("focusMode");
    main.classList.toggle("solo",mode==="editor");
    main.classList.toggle("pdfOnly",mode==="pdf");
    editor.refresh();
}
export function focusMode(){
    const enabled=main.classList.contains("focusMode");
    if(main.classList.contains("pdfOnly"))layout("split");
    main.classList.toggle("focusMode",!enabled);
}
export function layoutMenu(){
    const solo=main.classList.contains("solo"),only=main.classList.contains("pdfOnly");
    return [section("Layout options"),
        toggle("Split view",!solo&&!only,()=>layout("split"),true),
        toggle("Editor only",solo,()=>layout("editor"),true),
        toggle("PDF only",only,()=>layout("pdf"),true),
        item("Open PDF in new tab",()=>window.open(state.preview,"_blank","noopener"),null,!state.preview),
        {...toggle("Focus mode",main.classList.contains("focusMode"),focusMode),shortcut:"Mod+Shift+M"}];
}
for (const bar of document.querySelectorAll<HTMLElement>(".split")) {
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
