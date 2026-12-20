import {useLayoutEffect,useRef,useState,type KeyboardEvent} from "react";
import {createRoot,type Root} from "react-dom/client";
import {flushSync} from "react-dom";
import {SizeGrid} from "../table/size-grid";
import {ChevronRight,Check,Columns2,DisplayMath,FolderOpen,Inbox,InlineMath,List,ListOrdered,Public,UploadFilled,Pencil,PictureAsPdf,ExternalLink,CropFree,type LucideIcon} from "./icons";

// Hosted editor menus show no item icons, only checkmarks for toggles. Layout
// options are the exception: each has its own icon and a trailing checkmark.
const layoutIcons:Record<string,LucideIcon>={
    "Split view":Columns2,"Editor only":Pencil,"PDF only":PictureAsPdf,"Open PDF in new tab":ExternalLink,"Focus mode":CropFree
};
// Toolbar menus name their leading icon.
const itemIcons={inline:InlineMath,display:DisplayMath,upload:UploadFilled,inbox:Inbox,folder:FolderOpen,web:Public,bullets:List,numbers:ListOrdered};
export type MenuItem={label:string;icon?:keyof typeof itemIcons;run?:(()=>void);children?:MenuItem[];shortcut?:string;disabled?:boolean;
    checked?:boolean;trailing?:boolean;radio?:boolean;heading?:boolean;
    // A text field instead of a command. Enter passes its value on.
    input?:{value:string;submit:(value:string)=>void};
    // A grid that picks a number of columns and rows.
    grid?:(columns:number,rows:number)=>void};
type Options={anchor:HTMLElement;items:MenuItem[];close:(restore:boolean)=>void;switchMenu:(direction:number)=>void;
    last?:boolean;header?:boolean};
const enabled=(menu:HTMLElement)=>Array.from(menu.querySelectorAll<HTMLButtonElement>(":scope > button:not(:disabled):not(.menuBack)"));
const apple=/Mac|iPhone|iPad/.test(navigator.platform);
function shortcut(text:string){
    return apple?text.replace("Mod+","⌘ ").replace("Alt+","⌥ ").replace("Shift+","⇧ "):text.replace("Mod+","Ctrl+");
}
// Adapted from Overleaf (pdf-zoom-dropdown.tsx). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
function MenuInput({label,value,submit,close}:{label:string;value:string;submit:(value:string)=>void;close:()=>void}){
    const [text,setText]=useState(value);
    return <div className="menuInput"><input type="text" inputMode="numeric" aria-label={label} value={text}
        onFocus={event=>event.target.select()} onChange={event=>setText(event.target.value.replace(/[^0-9%]/g,""))}
        onKeyDown={event=>{
            // Arrow keys, Tab and Escape keep moving through the menu.
            if(!["ArrowUp","ArrowDown","Tab","Escape"].includes(event.key))event.stopPropagation();
            if(event.key==="Enter"&&/\d/.test(text)){event.preventDefault();close();submit(text);}
        }}/></div>;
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
            {items.map(({label,icon,trailing,run,children,heading,disabled,checked,radio,shortcut:keys,input,grid},index)=>{
                const leading=items.some(entry=>entry.checked!==undefined&&!entry.trailing||entry.label in layoutIcons);
                if(grid)return <SizeGrid key={index} onSizeSelected={(x,y)=>{close(true);grid(x,y);}}/>;
                if(input)return <MenuInput key={index} label={label} {...input} close={()=>close(true)}/>;
                if(heading)return <div key={index} className="menuHeading" role={label?"presentation":"separator"}>{label}</div>;
                const Layout=label in layoutIcons?layoutIcons[label]:undefined;
                const Icon=icon?itemIcons[icon]:Layout??(checked&&!trailing?Check:undefined);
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
                    {Icon?<Icon aria-hidden/>:leading?<span className="menuSpace"/>:null}
                    <span>{label}</span>{keys&&<kbd aria-hidden>{shortcut(keys)}</kbd>}{(Layout||trailing)&&checked&&<Check className="menuCheck" aria-hidden/>}{children&&<ChevronRight className="menuArrow" aria-hidden/>}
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
