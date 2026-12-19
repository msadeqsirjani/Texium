import {useLayoutEffect,useRef,useState,type ReactNode} from "react";

export type Option={text:string;action:()=>void;icon?:ReactNode;template?:string};
export function Dropdown({label,options,children,primary=false}:{label:string;options:Option[];children:ReactNode;primary?:boolean}){
    const [open,setOpen]=useState(false);
    const trigger=useRef<HTMLButtonElement>(null);
    const menu=useRef<HTMLDivElement>(null);
    const last=useRef(false);
    useLayoutEffect(()=>{
        if(!open)return;
        const popup=menu.current!,anchor=trigger.current!;
        const items=popup.querySelectorAll("button");
        const position=()=>{
            const r=anchor.getBoundingClientRect();
            popup.style.left=Math.max(6,Math.min(innerWidth-popup.offsetWidth-6,r.right-popup.offsetWidth))+"px";
            popup.style.top=Math.max(6,Math.min(innerHeight-popup.offsetHeight-6,
                r.bottom+popup.offsetHeight+6>innerHeight&&r.top>innerHeight-r.bottom?r.top-popup.offsetHeight-5:r.bottom+5))+"px";
        };
        position();
        window.addEventListener("resize",position);
        window.addEventListener("scroll",position,true);
        items[last.current?items.length-1:0].focus({preventScroll:true});
        function outside(e:Event){
            if(!trigger.current?.parentElement?.contains(e.target as Node))setOpen(false);
        }
        document.addEventListener("pointerdown",outside);
        document.addEventListener("focusin",outside);
        return ()=>{
            window.removeEventListener("resize",position);
            window.removeEventListener("scroll",position,true);
            document.removeEventListener("pointerdown",outside);
            document.removeEventListener("focusin",outside);
        };
    },[open]);
    function close(){setOpen(false);trigger.current?.focus();}
    return <div className="newMenu" onKeyDown={event=>{
        const key=event.key;
        if(key==="Escape"&&open){event.preventDefault();close();return;}
        if(key==="Tab"&&open){close();return;}
        if(!["ArrowDown","ArrowUp","End","Home"].includes(key))return;
        event.preventDefault();
        last.current=key==="ArrowUp"||key==="End";
        if(!open){setOpen(true);return;}
        const items=Array.from(menu.current!.querySelectorAll("button"));
        const i=items.indexOf(document.activeElement as HTMLButtonElement);
        items[key==="Home"?0:key==="End"?items.length-1:(i+(key==="ArrowUp"?-1:1)+items.length)%items.length].focus();
    }}>
        <button id={primary?"newButton":undefined} ref={trigger} aria-label={label} title={label} aria-expanded={open} aria-haspopup="menu"
            onClick={()=>{last.current=false;setOpen(!open);}}>{children}</button>
        {open&&<div className="libraryDropdown" id={primary?"projectMenu":undefined} ref={menu} role="menu" aria-label={label}>
            {options.map(({text,icon,action,template})=><button key={text} data-template={template} role="menuitem" tabIndex={-1}
                onClick={()=>{close();action();}}>{icon}<span>{text}</span></button>)}
        </div>}
    </div>;
}
