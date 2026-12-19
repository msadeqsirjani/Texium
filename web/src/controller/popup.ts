import {renderMenu, type MenuItem} from "../ui/menus";
import {state} from "./context";
import {$, children, main} from "./dom";
import {layout} from "./layout";
import {report} from "./notify";

export type Run=()=>unknown;
export const item=(label:string,run:Run,shortcut?:string|null,disabled=false):MenuItem=>({label,run,shortcut:shortcut??undefined,disabled});
export const branch=(label:string,children:MenuItem[])=>({label,children});
export const section=(label=""):MenuItem=>({label,heading:true});
export const toggle=(label:string,checked:boolean,run:Run,radio=false):MenuItem=>({label,checked,run,radio});
export function invoke(run:Run){
    try{Promise.resolve(run()).catch(report);}catch(error){report(error);}
}
export let trigger:HTMLElement|null=null;
export function hidePopup(restore=false){
    if(!trigger)return;
    const old=trigger;
    trigger=null;
    old.setAttribute("aria-expanded","false");
    old.removeAttribute("aria-controls");
    renderMenu();
    if(restore===true)old.focus({preventScroll:true});
}
function switchMenu(delta:number){
    const anchors=children($("menus")).filter(b=>b.offsetWidth);
    const index=anchors.indexOf(trigger!);
    if(index>=0)anchors[(index+delta+anchors.length)%anchors.length].click();
}
export function popup(anchor:HTMLElement,options:MenuItem[]|Record<string,Run>,last=false){
    if(trigger===anchor)return hidePopup(true);
    hidePopup();
    const current=anchor.classList.contains("style")?$("styleLabel").textContent:
        anchor.id==="zoom"?(state.zoom?Math.round(state.zoom*75)+"%":state.fitPage?"Fit page":"Fit width"):null;
    const header=Array.isArray(options)&&!!anchor.closest("header");
    const showEditor=anchor.parentElement===$("menus")&&["Edit","Insert","Format"].includes(anchor.textContent!);
    const entries=Array.isArray(options)?options:Object.entries(options).map(([name,run])=>
        current?toggle(name,name===current,run,true):item(name,run));
    function prepare(items:MenuItem[]):MenuItem[]{
        return items.map(({run,...entry})=>entry.children?{...entry,children:prepare(entry.children)}:
            run?{...entry,run:()=>{
                if(showEditor&&main.classList.contains("pdfOnly"))layout("split");
                invoke(run);
            }}:entry);
    }
    trigger=anchor;
    anchor.setAttribute("aria-expanded","true");
    anchor.setAttribute("aria-controls","popup");
    renderMenu({anchor,items:prepare(entries),close:hidePopup,switchMenu,header,last});
}
document.addEventListener("click",event=>{
    if(trigger&&!trigger.contains(event.target as Node)&&!$("menuHost").contains(event.target as Node))hidePopup();
},true);
window.addEventListener("resize",()=>hidePopup());
document.addEventListener("keydown",event=>{
    if(!["ArrowDown","ArrowUp"].includes(event.key)||$("menuHost").contains(event.target as Node))return;
    const anchor=(event.target as Element).closest<HTMLElement>('[aria-haspopup="menu"]');
    if(!anchor)return;
    event.preventDefault();
    anchor.click();
    if(event.key==="ArrowUp")document.querySelector<HTMLElement>("#popup button:last-child")?.focus();
});
