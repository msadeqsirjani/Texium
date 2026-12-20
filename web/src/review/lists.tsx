import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {ChevronDown,ChevronRight,Refresh,Trash2} from "../ui/icons";
import {Entry,User} from "./entry";
import {commit,key,state,stamp,type Thread,mayDelete} from "./store";

export function OverviewFile({file,threads,current,remove}:{file:string;threads:Thread[];current:boolean;remove:(t:Thread)=>void}){
    const [collapsed,setCollapsed]=useState(false);
    return <div className="reviewOverviewFile">
        <button className="reviewFileHeader" aria-expanded={!collapsed} onClick={()=>setCollapsed(!collapsed)}>
            {collapsed?<ChevronRight/>:<ChevronDown/>}<span>{file}</span>{current&&<small>Current file</small>}<b>{threads.length}</b>
        </button>
        {!collapsed&&<div className="reviewOverviewEntries">
            {threads.map(thread=><Entry key={key(thread)} thread={thread} remove={remove} overview/>)}
        </div>}
    </div>;
}

export function Resolved({threads,close,remove}:{threads:Thread[];close:()=>void;remove:(t:Thread)=>void}){
    const box=useRef<HTMLDivElement>(null);
    useEffect(()=>{
        const outside=(event:Event)=>{
            const target=event.target as Element;
            if(!box.current?.contains(target)&&!target.closest?.('[title="Resolved comments"]'))close();
        };
        document.addEventListener("pointerdown",outside);
        return ()=>document.removeEventListener("pointerdown",outside);
    },[]);
    return <div className="reviewResolved" ref={box} role="dialog" aria-label="Resolved comments">
        <div className="reviewResolvedHeader"><strong>Resolved comments</strong></div>
        {!threads.length&&<p className="reviewResolvedEmpty">No resolved threads</p>}
        {threads.map(thread=><div className="reviewResolvedComment" key={key(thread)}>
            <div className="reviewResolvedTop">
                <span>{thread.path}</span>
                <div>
                    <button title="Reopen" onClick={()=>commit(state.threads.map(t=>key(t)===key(thread)?{...t,resolved:false}:t))}><Refresh/></button>
                    {mayDelete(thread.messages)&&<button title="Delete" onClick={()=>remove(thread)}><Trash2/></button>}
                </div>
            </div>
            {thread.quote&&<div className="reviewQuoted"><small>Quoted text</small><span>{thread.quote}</span></div>}
            {thread.messages.map((message,i)=><div key={i} className="reviewResolvedMessage">
                <User name={message.author}/><div className="reviewTime">{stamp(message.time)}</div><p className="reviewBody">{message.text}</p>
            </div>)}
        </div>)}
    </div>;
}

export function DeleteThread({thread,close}:{thread:Thread;close:()=>void}){
    const dialog=useRef<HTMLDialogElement>(null);
    const [pending,setPending]=useState(false);
    useLayoutEffect(()=>{dialog.current?.showModal();},[]);
    return createPortal(<dialog className="reviewDelete" ref={dialog} onClose={close} aria-label="Delete comment">
        <h3>Delete comment</h3>
        <p>Are you sure you want to delete this comment thread? This cannot be undone.</p>
        <footer>
            <button type="button" disabled={pending} onClick={()=>dialog.current?.close()}>Cancel</button>
            <button type="button" className="danger" disabled={pending} onClick={async()=>{
                setPending(true);
                if(await commit(state.threads.filter(t=>key(t)!==key(thread))))dialog.current?.close();
                setPending(false);
            }}>Delete</button>
        </footer>
    </dialog>,document.body);
}

