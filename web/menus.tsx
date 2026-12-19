import {useLayoutEffect,useRef,useState,type KeyboardEvent} from "react";
import {createRoot,type Root} from "react-dom/client";
import {flushSync} from "react-dom";
import {ChevronRight,Check,FilePlus,FolderPlus,Upload,Copy,History,Hash,Download,Settings,Undo2,Redo2,Search,
    TextSelect,Table2,Image,Omega,Link,BookOpen,MessageSquare,Calculator,Bookmark,Bold,Italic,Underline,List,ListOrdered,
    IndentIncrease,IndentDecrease,Keyboard,Columns2,PanelLeft,PanelRight,Presentation,ZoomIn,ZoomOut,FileText,Folder,
    Pencil,Send,Archive,Save,Play,Command,ExternalLink,ArrowUpRight,Monitor,FileCode,FileType,SquareFunction,CaseUpper,CaseLower,
    UserPlus,Trash2,Files,RotateCcw,ListTree,Crosshair,MoveHorizontal,MoveVertical,Maximize2,TextCursorInput,Lightbulb,
    Code,Percent,AddComment,AddPhoto,PanelLeftClose,ScrollText,Zap,ToggleLeft,
    type LucideIcon} from "./icons";

const icons:Record<string,LucideIcon>={
    Rename:Pencil,Submit:Send,"Current file":FileCode,"New file":FilePlus,"New folder":FolderPlus,"Upload file":Upload,"Make a copy":Copy,"Version history":History,
    "Word count":Hash,Download,Settings,"Save all":Save,Recompile:Play,Undo:Undo2,Redo:Redo2,Find:Search,
    "Select all":TextSelect,"Search project":Search,Math:Calculator,Symbol:Omega,Figure:AddPhoto,Table:Table2,
    Citation:BookOpen,Link,"Cross-reference":Bookmark,Comment:AddComment,Bold,Italics:Italic,Italic,Underline,
    "Bulleted list":List,"Numbered list":ListOrdered,"Increase indentation":IndentIncrease,"Decrease indentation":IndentDecrease,
    "Keyboard shortcuts":Keyboard,Documentation:BookOpen,"Split view":Columns2,"Editor only":PanelLeft,"PDF only":PanelRight,
    "Presentation mode":Presentation,"PDF zoom":ZoomIn,"Zoom in":ZoomIn,"Zoom out":ZoomOut,"Source (.zip)":Archive,
    "PDF (.pdf)":FileText,"Command palette":Command,"All projects":Folder,"Export a copy":ExternalLink,
    "From computer":Monitor,"From project files":Folder,"From another project":Copy,"From URL":Link,
    "Inline math":SquareFunction,"Display math":Calculator,"Open PDF in new tab":ArrowUpRight,
    "Markdown (.md)":FileCode,"HTML (.html)":FileCode,"Word (.docx)":FileType,"Uppercase":CaseUpper,"Lowercase":CaseLower,
    "Project settings":Settings,"Compiler settings":Settings,"Project info":FileText,
    Share:UserPlus,Export:ExternalLink,Comments:MessageSquare,"Show in PDF":Crosshair,"Go to line":TextCursorInput,
    "Fit width":MoveHorizontal,"Fit height":MoveVertical,"Fit page":Maximize2,"Show suggestions":Lightbulb,
    "Toggle comment":Percent,"Delete line":Trash2,"Jump to…":Search,"Toggle files":PanelLeftClose,
    Monospace:Code,"LaTeX comment":Percent,"Compilation details":ScrollText,
    "Recompile from scratch":RotateCcw,"Clear cached files":Trash2,"Other logs and files":Files,
    "Turn on automatic compilation":Zap,"Turn off automatic compilation":ToggleLeft,Outline:ListTree
};
export type MenuItem={label:string;run?:(()=>void);children?:MenuItem[];shortcut?:string;disabled?:boolean;
    checked?:boolean;radio?:boolean;heading?:boolean};
type Options={anchor:HTMLElement;items:MenuItem[];close:(restore:boolean)=>void;switchMenu:(direction:number)=>void;
    last?:boolean;header?:boolean};
const enabled=(menu:HTMLElement)=>Array.from(menu.querySelectorAll<HTMLButtonElement>(":scope > button:not(:disabled):not(.menuBack)"));
const apple=/Mac|iPhone|iPad/.test(navigator.platform);
function shortcut(text:string){
    return apple?text.replace("Mod+","⌘ ").replace("Alt+","⌥ ").replace("Shift+","⇧ "):text.replace("Mod+","Ctrl+");
}
function Level(props:Options & {depth:number;back?:()=>void}){
    const {anchor,items,close,switchMenu,depth,back}=props;
    const ref=useRef<HTMLDivElement>(null);
    const timer=useRef<number>(undefined);
    const search=useRef({value:"",time:0});
    const [child,setChild]=useState<number|null>(null);
    const restoreParent=useRef(false);
    const active=useRef<HTMLButtonElement|null>(null);
    function collapse(focus=false){
        clearTimeout(timer.current);
        setChild(null);
        if(focus)restoreParent.current=true;
    }
    useLayoutEffect(()=>{
        if(child===null&&restoreParent.current){
            restoreParent.current=false;
            active.current?.focus({preventScroll:true});
        }
    },[child]);
    function expand(index:number,node:HTMLButtonElement,focus:boolean){
        clearTimeout(timer.current);
        active.current=node;
        if(index===child&&focus){
            const sub=document.getElementById("popup"+(depth+1));
            if(sub)enabled(sub)[0]?.focus();
        }else{
            node.dataset.keyboard=String(focus);
            setChild(index);
        }
    }
    useLayoutEffect(()=>{
        const menu=ref.current!,r=anchor.getBoundingClientRect();
        if(!depth&&props.header&&r.bottom<=48)menu.style.maxHeight=Math.max(48,innerHeight-r.bottom-10)+"px";
        const width=menu.offsetWidth;
        let x=r.left,y=r.bottom+4;
        if(depth){
            const parent=anchor.parentElement!.getBoundingClientRect();
            const left=parent.right+width>innerWidth-6;
            x=left?parent.left-width+3:parent.right-3;
            y=r.top-6;
            if(innerWidth<=840){x=parent.right-width;y=parent.top;}

        }else if(y+menu.offsetHeight>innerHeight-6&&r.top>innerHeight-r.bottom){
            y=r.top-menu.offsetHeight-4;
        }
        menu.style.left=Math.max(6,Math.min(x,innerWidth-width-6))+"px";
        menu.style.top=Math.max(6,Math.min(y,innerHeight-menu.offsetHeight-6))+"px";
        const rows=enabled(menu);
        if(!depth||innerWidth<=840||anchor.dataset.keyboard==="true")rows.at(props.last?-1:0)?.focus({preventScroll:true});
        if(props.last)menu.scrollTop=menu.scrollHeight;
        return ()=>clearTimeout(timer.current);
    },[anchor]);
    function keydown(e:KeyboardEvent<HTMLDivElement>){
        const rows=enabled(ref.current!),i=rows.indexOf(document.activeElement as HTMLButtonElement);
        const key=e.key;
        if(key==="Escape"&&child!==null){e.preventDefault();collapse(true);return;}
        if(key==="Tab"){close(true);return;}
        if(key==="Escape"||key==="ArrowLeft"&&depth){e.preventDefault();e.stopPropagation();if(back)back();else close(true);return;}
        if(key==="ArrowRight"||key==="ArrowLeft"){
            e.preventDefault();
            if(key==="ArrowRight"&&rows[i]?.hasAttribute("aria-haspopup"))rows[i].click();
            else if(!depth)switchMenu(key==="ArrowRight"?1:-1);
            return;
        }
        let next:HTMLButtonElement|undefined;
        if(["ArrowUp","ArrowDown","Home","End"].includes(key)){
            next=rows[key==="Home"?0:key==="End"?rows.length-1:(i+(key==="ArrowUp"?-1:1)+rows.length)%rows.length];
        }else if(key.length===1&&key!==" "&&!e.ctrlKey&&!e.metaKey&&!e.altKey){
            const now=Date.now();
            search.current={value:(now-search.current.time<600?search.current.value:"")+key.toLowerCase(),time:now};
            next=rows.find(row=>row.dataset.label?.toLowerCase().startsWith(search.current.value));
        }
        if(next){e.preventDefault();collapse();next.focus();}
    }
    const id=depth?"popup"+depth:"popup";
    return <>
        <div id={id} className={"editorMenu"+(props.header?" headerMenu":"")} role="menu"
            aria-label={anchor.dataset.label||anchor.title||anchor.textContent?.trim()||"Actions"} ref={ref}
            onKeyDown={keydown} onScroll={()=>collapse()}>
            {depth>0&&<button className="menuBack" onClick={back} role="menuitem" tabIndex={-1}><ChevronRight/>{anchor.dataset.label}</button>}
            {items.map(({label,run,children,heading,disabled,checked,radio,shortcut:keys},index)=>{
                if(heading)return <div key={index} className="menuHeading" role={label?"presentation":"separator"}>{label}</div>;
                const Icon=checked!==undefined?checked?Check:undefined:icons[label];
                return <button key={index} type="button" tabIndex={-1} data-label={label} disabled={disabled}
                    role={checked===undefined?"menuitem":radio?"menuitemradio":"menuitemcheckbox"} aria-checked={checked}
                    aria-haspopup={children?"menu":undefined} aria-expanded={children?child===index:undefined}
                    aria-controls={child===index?"popup"+(depth+1):undefined}
                    onPointerEnter={event=>{
                        if(event.pointerType!=="mouse"||innerWidth<=840)return;
                        clearTimeout(timer.current);
                        const node=event.currentTarget;
                        node.focus({preventScroll:true});
                        if(child===index)return;
                        timer.current=window.setTimeout(()=>{
                            if(children)expand(index,node,false);
                            else collapse();
                        },child===null?110:220);
                    }}
                    onPointerLeave={()=>clearTimeout(timer.current)}
                    onClick={event=>{
                        if(children){expand(index,event.currentTarget,true);return;}
                        close(true);run?.();
                    }}>
                    {Icon?<Icon aria-hidden/>:props.header?<span className="menuSpace"/>:null}
                    <span>{label}</span>{keys&&<kbd aria-hidden>{shortcut(keys)}</kbd>}{children&&<ChevronRight className="menuArrow" aria-hidden/>}
                </button>;
            })}
        </div>
        {child!==null&&active.current&&<Level key={child} {...props} depth={depth+1} last={false}
            items={items[child].children!} anchor={active.current} back={()=>collapse(true)}/>}
    </>;
}
let root:Root|undefined;
export function renderMenu(options?:Options){
    if(!root)root=createRoot(document.getElementById("menuHost")!);
    flushSync(()=>root!.render(options?<Level {...options} depth={0}/>:null));
}
