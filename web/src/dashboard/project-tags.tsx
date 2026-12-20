import {useLayoutEffect,useRef,useState} from "react";
import {ChevronDown,Plus,Search,Tag,X} from "../ui/icons";

export type ProjectTag={name:string;color:string};
type Assignment=boolean|"mixed";
type Props={
    tags:ProjectTag[];
    projects:{meta:{tags:string[]}}[];
    create:()=>void;
    save:(edits:Map<string,boolean>)=>void;
};

export function ProjectTags({tags,projects,create,save}:Props){
    const [open,setOpen]=useState(false);
    const [query,setQuery]=useState("");
    const [edits,setEdits]=useState(new Map<string,boolean>());
    const trigger=useRef<HTMLButtonElement>(null);
    const popup=useRef<HTMLDivElement>(null);
    const search=useRef<HTMLInputElement>(null);
    const counts=new Map<string,number>();
    for(const project of projects)for(const name of project.meta.tags)counts.set(name,(counts.get(name)??0)+1);
    const visible=tags.filter(tag=>tag.name.toLowerCase().includes(query.trim().toLowerCase()));
    function toggle(name:string,initial:Assignment){
        const next=new Map(edits);
        const value=next.get(name)??initial;
        // A mixed selection cycles through all, none, then the original assignments.
        const result=initial==="mixed"&&value===false?"mixed":value!==true;
        if(result==="mixed"||result===initial)next.delete(name);
        else next.set(name,result);
        setEdits(next);
    }
    function close(){
        setOpen(false);
        trigger.current?.focus({preventScroll:true});
    }
    useLayoutEffect(()=>{
        if(!open)return;
        const panel=popup.current!,anchor=trigger.current!;
        panel.showPopover();
        function position(){
            const box=anchor.getBoundingClientRect();
            panel.style.left=Math.max(6,box.right-panel.offsetWidth)+"px";
            panel.style.top=Math.max(6,Math.min(box.bottom+6,innerHeight-panel.offsetHeight-6))+"px";
        }
        function outside(e:Event){
            if(!panel.contains(e.target as Node)&&!anchor.contains(e.target as Node))setOpen(false);
        }
        position();
        search.current?.focus({preventScroll:true});
        const observer=new ResizeObserver(position);
        observer.observe(panel);
        window.addEventListener("resize",position);
        window.addEventListener("scroll",position,true);
        document.addEventListener("pointerdown",outside);
        document.addEventListener("focusin",outside);
        return ()=>{
            observer.disconnect();
            window.removeEventListener("resize",position);
            window.removeEventListener("scroll",position,true);
            document.removeEventListener("pointerdown",outside);
            document.removeEventListener("focusin",outside);
            if(panel.matches(":popover-open"))panel.hidePopover();
        };
    },[open]);
    return <div className="newMenu">
        <button aria-label="Tag selected projects" title="Tag selected projects" aria-haspopup="dialog"
            aria-expanded={open} aria-controls={open?"projectTags":undefined} ref={trigger}
            onClick={()=>{setQuery("");setEdits(new Map());setOpen(!open);}}>
            <Tag fill="currentColor"/><ChevronDown/>
        </button>
        {open&&<div id="projectTags" role="dialog" aria-label="Project tags" popover="manual" ref={popup}
            onKeyDown={event=>{
                if(event.key==="Escape"){event.preventDefault();close();return;}
                if(event.key==="Enter"&&event.target instanceof HTMLInputElement){
                    event.preventDefault();
                    if(event.target.type==="checkbox")event.target.click();
                    else if(visible.length===1)popup.current?.querySelector<HTMLInputElement>('[type="checkbox"]')?.click();
                }
                if(!["ArrowDown","ArrowUp"].includes(event.key))return;
                event.preventDefault();
                const inputs=Array.from(popup.current!.querySelectorAll("input"));
                const i=inputs.indexOf(document.activeElement as HTMLInputElement);
                inputs[(i+(event.key==="ArrowUp"?-1:1)+inputs.length)%inputs.length].focus();
            }}>
            <div className="tagHeader"><strong>Project tags</strong><button aria-label="Close tag menu" onClick={close}><X/></button></div>
            <label className="tagSearch"><Search/><input ref={search} placeholder="Search tags…" aria-label="Search tags" value={query}
                onChange={e=>setQuery(e.target.value)}/></label>
            <div className="tagList">
                {visible.map(({name,color})=>{
                    const count=counts.get(name)??0;
                    const initial=count===0?false:count===projects.length?true:"mixed";
                    const value=edits.get(name)??initial;
                    return <label key={name}>
                        <input type="checkbox" ref={el=>{if(el)el.indeterminate=value==="mixed";}} checked={value===true}
                            aria-label={name} onChange={()=>toggle(name,initial)}/>
                        <i style={{backgroundColor:color}}/><span>{name}</span>
                    </label>;
                })}
                {!visible.length&&<p>{tags.length?"No matching tags":"No tags yet"}</p>}
            </div>
            <div className="tagFooter">
                <button onClick={()=>{close();create();}} disabled={!!edits.size}><Plus/>New tag</button>
                <button disabled={!edits.size} onClick={()=>{close();save(edits);}}>Apply</button>
            </div>
        </div>}
    </div>;
}
