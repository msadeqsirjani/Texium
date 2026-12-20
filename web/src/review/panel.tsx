import {useLayoutEffect,useRef,useState} from "react";
import {CommentMark,FileText,Inbox,ListRows,Pencil,QuestionAnswer,X} from "../ui/icons";
import type {Tracked} from "../editor/track";
import {ChangeEntry} from "./changes";
import {Entry,NewComment} from "./entry";
import {DeleteThread,OverviewFile,Resolved} from "./lists";
import {key,session,state,GAP,type Thread} from "./store";

export function Panel({mini,path,located,changed,draftTop,all,height}:{mini:boolean;path?:string;located:{thread:Thread;top:number}[];
    changed:{change:Tracked;top:number}[];
    draftTop?:number;all:Thread[];height:number;revision:number}){
    const [tab,setTab]=useState<"file"|"overview">("file");
    const [resolvedOpen,setResolvedOpen]=useState(false);
    const [removing,setRemoving]=useState<Thread>();
    const layer=useRef<HTMLDivElement>(null);
    // Keep each entry beside its line and push overlapping entries down.
    useLayoutEffect(()=>{
        const items=[...(layer.current?.querySelectorAll<HTMLElement>("[data-top]")??[])]
            .sort((a,b)=>Number(a.dataset.top)-Number(b.dataset.top));
        const offset=layer.current?.offsetTop??0;
        let bottom=mini?0:4;
        for(const item of items){
            const top=Math.max(Number(item.dataset.top)-offset,bottom);
            item.style.top=top+"px";
            bottom=top+item.offsetHeight+(mini?2:GAP);
        }
        if(layer.current)layer.current.style.minHeight=Math.max(height-offset-(mini?0:60),bottom+(mini?0:8))+"px";
    });
    if(mini)return <div className="reviewLayer" ref={layer}>
        {changed.map(({change,top})=><button key={change.id} className="reviewIndicator change" data-top={top}
            title={(change.kind==="insert"?"Added: ":"Deleted: ")+change.text.slice(0,80)} onClick={()=>session.setOpen(true)}>
            <Pencil/></button>)}
        {located.map(({thread,top})=><button key={key(thread)} className="reviewIndicator" data-top={top}
            title={thread.messages[0].author+": "+thread.messages[0].text} onClick={()=>{state.focused=key(thread);session.setOpen(true);}}>
            <CommentMark/></button>)}
    </div>;
    const resolved=state.threads.filter(t=>t.resolved);
    const byFile=new Map<string,Thread[]>();
    for(const thread of all){if(!byFile.has(thread.path))byFile.set(thread.path,[]);byFile.get(thread.path)!.push(thread);}
    return <div className="reviewInner" style={{minHeight:height}}>
        <div className="reviewHeader">
            <h2>Review</h2>
            <button className="reviewHeaderButton" title="Resolved comments" aria-expanded={resolvedOpen}
                onClick={()=>setResolvedOpen(!resolvedOpen)}><Inbox/></button>
            <button className="reviewHeaderButton" title="Close review panel" onClick={()=>session.setOpen(false)}><X/></button>
            {resolvedOpen&&<Resolved threads={resolved} close={()=>setResolvedOpen(false)} remove={setRemoving}/>}
        </div>
        {state.error&&<p className="reviewError" role="alert">{state.error}</p>}
        {tab==="file"?<div className="reviewLayer" ref={layer}>
            {draftTop!==undefined&&state.draft&&<NewComment top={draftTop}/>}
            {located.map(({thread,top})=><Entry key={key(thread)} thread={thread} top={top} remove={setRemoving}/>)}
            {changed.map(({change,top})=><ChangeEntry key={change.id} change={change} top={top} view={session.host!.editor.view}
                done={()=>{session.persistLater();session.render();}}/>)}
            {state.loaded&&!located.length&&!changed.length&&draftTop===undefined&&<div className="reviewEmpty">
                <div className="reviewEmptyIcon"><QuestionAnswer/></div>
                <p><strong>No comments or suggestions</strong></p>
                <p>No one has commented or left any suggestions yet.</p>
            </div>}
        </div>:<div className="reviewOverview">
            {!byFile.size&&state.loaded&&<p className="reviewOverviewEmpty">No open comments in this project.</p>}
            {[...byFile].map(([file,threads])=><OverviewFile key={file} file={file} threads={threads} current={file===path} remove={setRemoving}/>)}
        </div>}
        <div className="reviewFooter" role="tablist">
            <button role="tab" aria-selected={tab==="file"} className={tab==="file"?"active":""} onClick={()=>setTab("file")}><FileText/>Current file</button>
            <button role="tab" aria-selected={tab==="overview"} className={tab==="overview"?"active":""} onClick={()=>setTab("overview")}><ListRows/>Overview</button>
        </div>
        {removing&&<DeleteThread thread={removing} close={()=>setRemoving(undefined)}/>}
    </div>;
}

