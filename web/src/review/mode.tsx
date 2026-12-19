import {useEffect,useRef,useState} from "react";
import {ChevronDown,Pencil,MessageSquare,ScanEye,Check} from "../ui/icons";

export type Mode="editing"|"reviewing"|"viewing";
const modes:Array<[Mode,string,string,typeof Pencil]>=[
    ["editing","Editing","Edit the document directly",Pencil],
    ["reviewing","Reviewing","Edits become suggestions",MessageSquare],
    ["viewing","Viewing","Read the document without changes",ScanEye]
];

// Choose how edits apply: directly, as tracked suggestions, or not at all.
export function ModeSwitcher({mode,change}:{mode:Mode;change:(mode:Mode)=>void}){
    const [open,setOpen]=useState(false);
    const box=useRef<HTMLDivElement>(null);
    useEffect(()=>{
        if(!open)return;
        const close=(event:Event)=>{if(!box.current?.contains(event.target as Node))setOpen(false);};
        document.addEventListener("pointerdown",close);
        return ()=>document.removeEventListener("pointerdown",close);
    },[open]);
    const [,label,,Icon]=modes.find(([key])=>key===mode)!;
    return <div className="reviewMode" ref={box}>
        <button className={"reviewModeToggle "+mode} aria-haspopup="menu" aria-expanded={open} title="Editing mode"
            onClick={()=>setOpen(!open)}><Icon/><span>{label}</span><ChevronDown/></button>
        {open&&<div className="reviewModeMenu" role="menu">
            {modes.map(([key,text,detail,ModeIcon])=><button key={key} role="menuitemradio" aria-checked={key===mode}
                onClick={()=>{setOpen(false);change(key);}}>
                <ModeIcon/><span><b>{text}</b><small>{detail}</small></span>{key===mode&&<Check className="menuCheck"/>}
            </button>)}
        </div>}
    </div>;
}
