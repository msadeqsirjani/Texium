import {useId,useLayoutEffect,useRef,useState,type SelectHTMLAttributes} from "react";
import {Check,ChevronDown} from "./icons";

type Choice={label:string;disabled:boolean;group?:string};
type Props=SelectHTMLAttributes<HTMLSelectElement> & {"aria-label":string};

// Keep the select as the form value for the editor controller. The visible
// combobox owns focus, and the listbox uses the top layer inside dialogs.
export function Select(props:Props){
    const id=useId();
    const source=useRef<HTMLSelectElement>(null);
    const trigger=useRef<HTMLButtonElement>(null);
    const list=useRef<HTMLSpanElement>(null);
    const [choices,setChoices]=useState<Choice[]>([]);
    const [selected,setSelected]=useState(-1);
    const [disabled,setDisabled]=useState(false);
    const [active,setActive]=useState<number|null>(null);
    const search=useRef({query:"",time:0});
    const open=active!==null;
    const label=props["aria-label"];
    useLayoutEffect(()=>{
        const el=source.current!;
        function sync(){
            setSelected(el.selectedIndex);
            setDisabled(el.disabled);
            setChoices(Array.from(el.options,o=>({
                label:o.label,disabled:o.disabled,
                group:o.parentElement instanceof HTMLOptGroupElement?o.parentElement.label:undefined
            })));
        }
        sync();
        const observer=new MutationObserver(sync);
        observer.observe(el,{childList:true,subtree:true,characterData:true,attributes:true});
        el.addEventListener("change",sync);
        el.addEventListener("refresh",sync);
        return ()=>{
            observer.disconnect();
            el.removeEventListener("change",sync);
            el.removeEventListener("refresh",sync);
        };
    },[props.children,props.value]);
    useLayoutEffect(()=>{
        if(!open)return;
        const box=list.current!,button=trigger.current!;
        box.showPopover();
        function place(){
            const rect=button.getBoundingClientRect();
            if(!rect.width){setActive(null);return;}
            const below=innerHeight-rect.bottom-14,above=rect.top-14;
            box.style.width=Math.min(innerWidth-16,Math.max(rect.width,208))+"px";
            box.style.left=Math.max(8,Math.min(rect.right-box.offsetWidth,innerWidth-box.offsetWidth-8))+"px";
            const up=below<Math.min(300,box.scrollHeight+2)&&above>below;
            box.style.maxHeight=Math.min(300,Math.max(40,up?above:below))+"px";
            box.style.top=(up?rect.top-6-box.offsetHeight:rect.bottom+6)+"px";
        }
        function outside(event:Event){
            const target=event.target as Node;
            if(!box.contains(target)&&!button.contains(target))setActive(null);
        }
        place();
        window.addEventListener("resize",place);
        document.addEventListener("scroll",place,true);
        document.addEventListener("pointerdown",outside,true);
        document.addEventListener("focusin",outside,true);
        return ()=>{
            window.removeEventListener("resize",place);
            document.removeEventListener("scroll",place,true);
            document.removeEventListener("pointerdown",outside,true);
            document.removeEventListener("focusin",outside,true);
            if(box.matches(":popover-open"))box.hidePopover();
        };
    },[open,choices]);
    useLayoutEffect(()=>{
        if(active!==null)document.getElementById(id+"-"+active)?.scrollIntoView({block:"nearest"});
    },[active,id]);
    function choose(index:number){
        if(!choices[index]||choices[index].disabled)return;
        const el=source.current!;
        setActive(null);
        trigger.current?.focus({preventScroll:true});
        if(el.selectedIndex===index)return;
        el.selectedIndex=index;
        el.dispatchEvent(new Event("change",{bubbles:true}));
    }
    function move(start:number,delta:number){
        for(let n=1;n<=choices.length;n++){
            const index=(start+delta*n+choices.length)%choices.length;
            if(!choices[index].disabled){setActive(index);break;}
        }
    }
    return <span className="choiceField">
        <button ref={trigger} type="button" className="choiceTrigger" role="combobox"
            data-field={props.id} aria-label={label} aria-expanded={open} aria-controls={open?id:undefined}
            aria-activedescendant={open?id+"-"+active:undefined}
            disabled={disabled||!choices.length} title={choices[selected]?.label??label}
            onClick={()=>setActive(open?null:Math.max(0,selected))}
            onKeyDown={event=>{
                const key=event.key;
                if(key==="Tab"){setActive(null);return;}
                if(key==="Escape"&&!open)return;
                if(event.metaKey||event.ctrlKey)return;
                if(key.length===1&&key!==" "){
                    const now=Date.now();
                    const query=(now-search.current.time>700?"":search.current.query)+key.toLowerCase();
                    search.current={query,time:now};
                    const i=choices.findIndex(c=>!c.disabled&&c.label.toLowerCase().startsWith(query));
                    if(i>=0)setActive(i);
                }else if(key==="Escape")setActive(null);
                else if(key==="Home")move(-1,1);
                else if(key==="End")move(0,-1);
                else if(key==="ArrowUp"||key==="ArrowDown"){
                    if(active===null)setActive(Math.max(0,selected));
                    else move(active,key==="ArrowUp"?-1:1);
                }else if(key==="Enter"||key===" "){
                    if(active===null)setActive(Math.max(0,selected));
                    else choose(active);
                }else return;
                event.preventDefault();event.stopPropagation();
            }}>
            <span>{choices[selected]?.label??"No options"}</span><ChevronDown/>
        </button>
        <select {...props} hidden ref={source} tabIndex={-1}/>
        {open && <span ref={list} id={id} className="choiceList" role="listbox" aria-label={label} popover="manual">
            {choices.map((option,index)=><span key={index} role="presentation">
                {option.group && option.group!==choices[index-1]?.group && <small>{option.group}</small>}
                <span id={id+"-"+index} role="option" aria-selected={selected===index} aria-disabled={option.disabled}
                    data-active={active===index} onMouseDown={e=>e.preventDefault()}
                    onClick={e=>{e.preventDefault();e.stopPropagation();choose(index);}}>
                    <span>{option.label}</span>{selected===index && <Check/>}
                </span>
            </span>)}
        </span>}
    </span>;
}
