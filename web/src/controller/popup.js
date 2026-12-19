import {renderMenu} from "../ui/menus";
import {$, main, state} from "./context.js";
import {layout} from "./layout.js";
import {report} from "./notify.js";

export const item=(label,run,shortcut,disabled=false)=>({label,run,shortcut,disabled});
export const branch=(label,children)=>({label,children});
export const section=(label="")=>({label,heading:true});
export const toggle=(label,checked,run,radio=false)=>({label,checked,run,radio});
export function invoke(run){
    try{Promise.resolve(run()).catch(report);}catch(error){report(error);}
}
export let trigger;
export function hidePopup(restore=false){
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
document.addEventListener("keydown",event=>{
    if(!["ArrowDown","ArrowUp"].includes(event.key)||$("menuHost").contains(event.target))return;
    const anchor=event.target.closest('[aria-haspopup="menu"]');
    if(!anchor)return;
    event.preventDefault();
    anchor.click();
    if(event.key==="ArrowUp")$("popup")?.querySelector("button:last-child")?.focus();
});
