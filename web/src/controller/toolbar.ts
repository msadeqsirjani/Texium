import {$, all} from "./dom";
import {trigger} from "./popup";

// Formatting groups that do not fit move into a popover behind the "more" button.
const bar=document.querySelector<HTMLElement>(".tools")!;
const more=$("moreTools"),overflow=$("toolOverflow");
const groups=all("[data-overflow]",bar);

function close(){
    overflow.hidden=true;
    more.setAttribute("aria-expanded","false");
}
function measure(){
    if(!bar.clientWidth)return;
    close();
    for(const group of groups)group.hidden=false;
    more.hidden=true;
    for(const group of [...groups].reverse()){
        if(bar.scrollWidth<=bar.clientWidth)break;
        more.hidden=false;
        group.hidden=true;
    }
}
export function attachToolbar(run:(node:HTMLElement)=>void){
    new ResizeObserver(measure).observe(bar);
    more.onclick=()=>{
        if(!overflow.hidden)return close();
        overflow.replaceChildren(...groups.filter(group=>group.hidden).map(group=>{
            const copy=group.cloneNode(true) as HTMLElement;
            copy.hidden=false;
            copy.removeAttribute("data-overflow");
            for(const node of all("[id]",copy))node.removeAttribute("id");
            for(const node of all("[data-action]",copy))node.onclick=()=>run(node);
            return copy;
        }));
        overflow.hidden=false;
        more.setAttribute("aria-expanded","true");
        const anchor=more.getBoundingClientRect();
        overflow.style.top=anchor.bottom+4+"px";
        overflow.style.left=Math.max(6,Math.min(anchor.left,innerWidth-overflow.offsetWidth-6))+"px";
        overflow.querySelector("button")?.focus();
    };
    document.addEventListener("click",event=>{
        const target=event.target as Node;
        if(overflow.hidden||more.contains(target)||$("menuHost").contains(target))return;
        // Keep the popover while one of its buttons has its own menu open.
        if(overflow.contains(target)&&trigger)return;
        close();
    });
    overflow.addEventListener("keydown",event=>{
        if(event.key!=="Escape"||trigger)return;
        event.stopPropagation();
        close();
        more.focus();
    });
    $("menuHost").addEventListener("click",()=>{if(!trigger)close();});
}
