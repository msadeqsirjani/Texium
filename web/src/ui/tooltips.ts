// Delegation covers icons created after startup, including file and project rows.
const shortcuts:Record<string,string>={
    undo:"Z",redo:"Shift Z",bold:"B",italic:"I",save:"S",search:"F",
    projectSearch:"Shift F",comments:"Alt M",quick:"K",locate:"Alt J"
};
const modifier=/Mac|iPhone|iPad/.test(navigator.platform)?"⌘":"Ctrl";
const tip=document.createElement("div");
tip.id="iconHint";
tip.popover="manual";
tip.setAttribute("role","tooltip");
let owner:HTMLElement|null=null;
let timer=0;
let restore=()=>{};
const observer=new MutationObserver(()=>{
    if(!owner?.isConnected||!owner.getClientRects().length)hide();
});
function hide(){
    clearTimeout(timer);
    observer.disconnect();
    tip.remove();
    restore();
    restore=()=>{};
    owner=null;
}
function button(target:EventTarget|null){
    return target instanceof Element?target.closest<HTMLElement>("button,a"):null;
}
function schedule(node:HTMLElement|null,keyboard=false){
    if(node&&node===owner)return;
    hide();
    if(!node||node.getAttribute("aria-expanded")==="true")return;
    if(!node.querySelector("svg")&&!node.matches("#sensitive,#whole"))return;
    if(node.matches("[data-index],.choiceTrigger,.editorMenu button"))return;
    const title=node.getAttribute("title");
    const label=title||node.getAttribute("aria-label");
    if(!label)return;
    owner=node;
    timer=window.setTimeout(()=>{
        if(!node.isConnected||!node.getClientRects().length||node.getAttribute("title")!==title)return hide();
        const shortcut=shortcuts[node.dataset.action||node.id];
        tip.textContent=label;
        if(shortcut){
            const keys=document.createElement("kbd");
            keys.textContent=modifier+" "+shortcut;
            tip.append(keys);
        }
        // Suppress the second, native tooltip while keeping the accessible name.
        const named=node.hasAttribute("aria-label");
        const description=node.getAttribute("aria-describedby");
        if(!named)node.setAttribute("aria-label",label);
        if(title)node.removeAttribute("title");
        if(shortcut)node.setAttribute("aria-describedby",[description,tip.id].filter(Boolean).join(" "));
        restore=()=>{
            if(title&&!node.hasAttribute("title"))node.title=title;
            if(!named)node.removeAttribute("aria-label");
            if(shortcut){
                if(description)node.setAttribute("aria-describedby",description);
                else node.removeAttribute("aria-describedby");
            }
        };
        (node.closest("dialog[open]")??document.body).append(tip);
        tip.showPopover();
        const r=node.getBoundingClientRect(),w=tip.offsetWidth,h=tip.offsetHeight;
        const left=Math.max(6,Math.min(innerWidth-w-6,r.left+(r.width-w)/2));
        const above=r.bottom+h+14>innerHeight;
        tip.style.left=left+"px";
        tip.style.top=Math.max(6,above?r.top-h-8:r.bottom+8)+"px";
        tip.dataset.above=String(above);
        tip.style.setProperty("--arrow",Math.max(10,Math.min(w-10,r.left+r.width/2-left))+"px");
        observer.observe(document.body,{childList:true,subtree:true});
    },keyboard?120:320);
}
document.addEventListener("pointerover",e=>{if(e.pointerType==="mouse")schedule(button(e.target));},true);
document.addEventListener("pointerout",e=>{
    if(owner&&button(e.target)===owner&&button(e.relatedTarget)!==owner)hide();
},true);
document.addEventListener("focusin",e=>{
    const node=button(e.target);
    if(node?.matches(":focus-visible"))schedule(node,true);
},true);
document.addEventListener("focusout",e=>{if(button(e.target)===owner)hide();},true);
document.addEventListener("keydown",e=>{
    if(e.key==="Escape"&&tip.isConnected){
        e.preventDefault();
        e.stopImmediatePropagation();
    }
    hide();
},true);
for(const name of ["pointerdown","click","scroll","close"])document.addEventListener(name,hide,true);
window.addEventListener("blur",hide);
window.addEventListener("resize",hide);
