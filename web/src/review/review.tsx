import {useEffect,useLayoutEffect,useRef,useState,type KeyboardEvent} from "react";
import {createRoot,type Root} from "react-dom/client";
import {createPortal} from "react-dom";
import {Check,ChevronDown,ChevronRight,EllipsisVertical,FileText,Inbox,List,MessageSquare,MessagesSquare,RotateCcw,Trash2,X} from "../ui/icons";
import type {SourceEditor} from "../editor/source";
import {restore,setTracked,store,trackedChanges,type Stored,type Tracked} from "../editor/track";
import {ChangeEntry} from "./changes";
import {ModeSwitcher,type Mode} from "./mode";
import {iconPaths} from "../ui/icons";

type Message={author:string;text:string;time:number};
type Thread={path:string;line:number;column?:number;quote:string;messages:Message[];resolved:boolean};
type Draft={path:string;line:number;column:number;quote:string;from:number};
type Host={
    editor:SourceEditor;
    path:()=>string|undefined;
    load:()=>Promise<{threads:Thread[];author:string}>;
    save:(threads:Thread[])=>Promise<void>;
    jump:(thread:Thread)=>Promise<void>;
    opened:(open:boolean)=>void;
    tracked?:{load:()=>Promise<Stored[]>;save:(list:Stored[])=>Promise<void>};
    modeKey?:string;
};

const months=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function stamp(time:number){
    const date=new Date(time),hours=date.getHours();
    const clock=(hours%12||12)+":"+String(date.getMinutes()).padStart(2,"0")+" "+(hours<12?"am":"pm");
    const day=months[date.getMonth()]+" "+date.getDate();
    return clock+" "+day+(date.getFullYear()!==new Date().getFullYear()?", "+date.getFullYear():"");
}
const key=(thread:Thread)=>String(thread.messages[0].time)+thread.path;
const GAP=8;

let host:Host|undefined,root:Root|undefined,panel:HTMLDivElement|undefined,tip:HTMLDivElement|undefined;
const state={open:false,threads:[] as Thread[],author:"Local author",loaded:false,draft:undefined as Draft|undefined,
    focused:undefined as string|undefined,error:"",revision:0,
    stored:[] as Stored[],storedLoaded:false,initialized:new WeakSet<object>(),mode:"editing" as Mode};
let modeRoot:Root|undefined,saveTimer=0;

export const review={
    attach(next:Host){
        host=next;
        const scroller=next.editor.view.scrollDOM;
        panel=document.createElement("div");panel.className="reviewPanel";panel.hidden=true;
        tip=document.createElement("div");tip.className="reviewTooltip";tip.hidden=true;
        scroller.append(panel,tip);
        root=createRoot(panel);
        next.editor.on("changes",schedule);
        next.editor.on("geometry",schedule);
        next.editor.on("cursorActivity",()=>requestAnimationFrame(tooltip));
        next.editor.view.contentDOM.addEventListener("pointerup",()=>setTimeout(tooltip));
        next.editor.view.contentDOM.addEventListener("blur",()=>setTimeout(tooltip,150));
        next.editor.on("changes",persistLater);
        if(next.modeKey){
            const saved=localStorage.getItem(next.modeKey);
            if(saved==="reviewing"||saved==="viewing")state.mode=saved;
            next.editor.setMode(state.mode,state.author);
        }
        const switcher=document.getElementById("reviewMode");
        if(switcher)modeRoot=createRoot(switcher);
        if(next.tracked)next.tracked.load().then(list=>{state.stored=list;state.storedLoaded=true;render();},
            error=>{state.error=error instanceof Error?error.message:String(error);render();});
        if(!state.loaded)void load();
        document.addEventListener("keydown",event=>{
            if(event.key!=="Escape"||!state.draft||event.defaultPrevented||document.querySelector("dialog[open]:modal,#popup"))return;
            state.draft=undefined;render();
        });
        render();
    },
    threads(threads:Thread[]){state.threads=threads;render();},
    refresh:()=>schedule(),
    get isOpen(){return state.open;},
    toggle(){review.setOpen(!state.open);},
    setOpen(open:boolean){
        if(open===state.open)return;
        state.open=open;
        if(open&&!state.loaded)void load();
        if(!open)state.draft=undefined;
        host?.opened(open);
        render();
    },
    // Start a comment on the selection, or on the current line without one.
    add(){
        if(!host)return;
        const path=host.path();
        if(!path)return;
        const editor=host.editor,{line,ch}=editor.getCursor("from");
        const from=editor.state.selection.main.from;
        state.draft={path,line:line+1,column:ch,quote:editor.getSelection().slice(0,1000),from};
        review.setOpen(true);
        render();
        requestAnimationFrame(()=>panel?.querySelector<HTMLTextAreaElement>(".reviewDraft textarea")?.focus());
    }
};

function setMode(mode:Mode){
    state.mode=mode;
    host?.editor.setMode(mode,state.author);
    if(host?.modeKey)localStorage.setItem(host.modeKey,mode);
    render();
}
// Write the tracked changes of the open file after edits settle.
function persistLater(){
    clearTimeout(saveTimer);
    saveTimer=window.setTimeout(persist,800);
}
async function persist(){
    const path=host?.path();
    const buffer=host?.editor.buffer;
    if(!host?.tracked||!path||!buffer||!state.initialized.has(buffer))return;
    const next=[...state.stored.filter(item=>item.path!==path),...store(host.editor.view.state,path)];
    if(JSON.stringify(next)===JSON.stringify(state.stored))return;
    try{await host.tracked.save(next);state.stored=next;state.error="";}
    catch(error){state.error=error instanceof Error?error.message:String(error);}
    render();
}
async function load(){
    if(!host)return;
    try{
        const {threads,author}=await host.load();
        Object.assign(state,{threads,author,loaded:true,error:""});
        host.editor.setMode(state.mode,author);
    }catch(error){state.error=error instanceof Error?error.message:String(error);}
    render();
}
async function commit(next:Thread[]){
    if(!host)return false;
    try{
        await host.save(next);
        state.threads=next;state.error="";
        render();
        return true;
    }catch(error){
        state.error=error instanceof Error?error.message:String(error);
        render();
        return false;
    }
}

function tooltip(){
    if(!host||!tip)return;
    const view=host.editor.view,selection=view.state.selection.main;
    const show=!selection.empty&&view.hasFocus&&!!host.path();
    tip.hidden=!show;
    if(!show)return;
    const coords=view.coordsAtPos(selection.head,selection.head>selection.anchor?-1:1);
    const box=view.scrollDOM.getBoundingClientRect();
    if(!coords){tip.hidden=true;return;}
    tip.style.top=(coords.bottom-box.top+view.scrollDOM.scrollTop+6)+"px";
    tip.style.left=Math.max(4,Math.min(coords.left-box.left+view.scrollDOM.scrollLeft-20,view.scrollDOM.clientWidth-150))+"px";
    if(!tip.firstChild){
        const button=document.createElement("button");
        button.type="button";button.className="reviewTooltipButton";
        const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
        svg.setAttribute("viewBox","0 -960 960 960");svg.setAttribute("class","msi msi-add_comment");
        for(const d of iconPaths.add_comment){const path=document.createElementNS(svg.namespaceURI,"path");path.setAttribute("d",d);svg.append(path);}
        const label=document.createElement("span");label.textContent="Add comment";
        button.append(svg,label);
        button.onmousedown=event=>event.preventDefault();
        button.onclick=()=>{tip!.hidden=true;review.add();};
        tip.append(button);
    }
}

let frame=0,lastMarks="";
// Editor callbacks run inside a CodeMirror update, so marks are dispatched on the next frame.
function schedule(){
    if(frame)return;
    frame=requestAnimationFrame(()=>{frame=0;render();});
}
function render(){
    if(!host||!root||!panel)return;
    const path=host.path();
    const editor=host.editor;
    modeRoot?.render(<ModeSwitcher mode={state.mode} change={setMode}/>);
    const buffer=editor.buffer;
    if(path&&buffer&&state.storedLoaded&&!state.initialized.has(buffer)){
        state.initialized.add(buffer);
        editor.view.dispatch({effects:setTracked.of(restore(editor.view.state.doc,state.stored.filter(item=>item.path===path)))});
    }
    const open=state.threads.filter(t=>!t.resolved);
    const here=path?open.filter(t=>t.path===path):[];
    const marks:{line:number;column?:number;quote:string;active:boolean}[]=here.map(t=>({line:t.line,column:t.column,quote:t.quote,active:state.focused===key(t)}));
    if(state.draft&&state.draft.path===path&&state.draft.quote)marks.push({...state.draft,active:true});
    // Dispatch marks only when they change, so editor updates cannot loop back here.
    const signature=path+JSON.stringify(marks);
    if(signature!==lastMarks){lastMarks=signature;editor.markReviews(marks);}
    const changes=path?trackedChanges(editor.view.state):[];
    const mini=!state.open&&(here.length>0||changes.length>0);
    panel.hidden=!state.open&&!mini;
    panel.classList.toggle("mini",mini);
    if(panel.hidden){root.render(null);return;}
    const view=editor.view,pad=view.documentPadding.top;
    panel.style.setProperty("--review-view",view.scrollDOM.clientHeight+"px");
    const located=here.map(thread=>{
        const from=editor.locateReview(thread);
        return {thread,top:from<0?-1:view.lineBlockAt(from).top+pad};
    }).filter(item=>item.top>=0).sort((a,b)=>a.top-b.top);
    const draft=state.draft&&state.draft.path===path?
        view.lineBlockAt(Math.min(state.draft.from,view.state.doc.length)).top+pad:undefined;
    const changed=changes.map(change=>({change,top:view.lineBlockAt(Math.min(change.from,view.state.doc.length)).top+pad}));
    root.render(<Panel mini={mini} path={path} located={located} changed={changed} draftTop={draft} all={open}
        height={view.contentDOM.offsetHeight} revision={++state.revision}/>);
}

function Panel({mini,path,located,changed,draftTop,all,height}:{mini:boolean;path?:string;located:{thread:Thread;top:number}[];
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
            title={(change.kind==="insert"?"Added: ":"Deleted: ")+change.text.slice(0,80)} onClick={()=>review.setOpen(true)}>
            <MessageSquare/></button>)}
        {located.map(({thread,top})=><button key={key(thread)} className="reviewIndicator" data-top={top}
            title={thread.messages[0].author+": "+thread.messages[0].text} onClick={()=>{state.focused=key(thread);review.setOpen(true);}}>
            <MessageSquare/></button>)}
    </div>;
    const resolved=state.threads.filter(t=>t.resolved);
    const byFile=new Map<string,Thread[]>();
    for(const thread of all){if(!byFile.has(thread.path))byFile.set(thread.path,[]);byFile.get(thread.path)!.push(thread);}
    return <div className="reviewInner" style={{minHeight:height}}>
        <div className="reviewHeader">
            <h2>Review</h2>
            <button className="reviewHeaderButton" title="Resolved comments" aria-expanded={resolvedOpen}
                onClick={()=>setResolvedOpen(!resolvedOpen)}><Inbox/></button>
            <button className="reviewHeaderButton" title="Close review panel" onClick={()=>review.setOpen(false)}><X/></button>
            {resolvedOpen&&<Resolved threads={resolved} close={()=>setResolvedOpen(false)} remove={setRemoving}/>}
        </div>
        {state.error&&<p className="reviewError" role="alert">{state.error}</p>}
        {tab==="file"?<div className="reviewLayer" ref={layer}>
            {draftTop!==undefined&&state.draft&&<NewComment top={draftTop}/>}
            {located.map(({thread,top})=><Entry key={key(thread)} thread={thread} top={top} remove={setRemoving}/>)}
            {changed.map(({change,top})=><ChangeEntry key={change.id} change={change} top={top} view={host!.editor.view}
                done={()=>{persistLater();render();}}/>)}
            {state.loaded&&!located.length&&!changed.length&&draftTop===undefined&&<div className="reviewEmpty">
                <div className="reviewEmptyIcon"><MessagesSquare/></div>
                <p><strong>No comments yet</strong></p>
                <p>Select text and choose Add comment to start a discussion.</p>
            </div>}
        </div>:<div className="reviewOverview">
            {!byFile.size&&state.loaded&&<p className="reviewOverviewEmpty">No open comments in this project.</p>}
            {[...byFile].map(([file,threads])=><OverviewFile key={file} file={file} threads={threads} current={file===path} remove={setRemoving}/>)}
        </div>}
        <div className="reviewFooter" role="tablist">
            <button role="tab" aria-selected={tab==="file"} className={tab==="file"?"active":""} onClick={()=>setTab("file")}><FileText/>Current file</button>
            <button role="tab" aria-selected={tab==="overview"} className={tab==="overview"?"active":""} onClick={()=>setTab("overview")}><List/>Overview</button>
        </div>
        {removing&&<DeleteThread thread={removing} close={()=>setRemoving(undefined)}/>}
    </div>;
}

function User({name}:{name:string}){
    return <div className="reviewUser"><span className="reviewUserBadge"/>{name}</div>;
}

function Entry({thread,top,remove,overview}:{thread:Thread;top?:number;remove:(t:Thread)=>void;overview?:boolean}){
    const id=key(thread);
    const [reply,setReply]=useState("");
    const [editing,setEditing]=useState<number>();
    const [menu,setMenu]=useState<number>();
    const [pending,setPending]=useState(false);
    useEffect(()=>{
        if(menu===undefined)return;
        const close=(event:Event)=>{if(!(event.target as Element).closest?.(".reviewOptions"))setMenu(undefined);};
        document.addEventListener("pointerdown",close);
        return ()=>document.removeEventListener("pointerdown",close);
    },[menu]);
    const update=(messages:Message[],extra:Partial<Thread>={})=>
        state.threads.map(t=>key(t)===id?{...t,messages,...extra}:t);
    async function send(){
        const text=reply.trim();
        if(!text||pending)return;
        setPending(true);
        if(await commit(update([...thread.messages,{author:state.author,text,time:Date.now()}])))setReply("");
        setPending(false);
    }
    async function edit(index:number,text:string){
        setEditing(undefined);
        const value=text.trim();
        if(!value||value===thread.messages[index].text)return;
        await commit(update(thread.messages.map((m,i)=>i===index?{...m,text:value}:m)));
    }
    async function select(){
        state.focused=id;
        if(overview){await host?.jump(thread).catch(()=>undefined);return;}
        const from=host!.editor.locateReview(thread);
        if(from>=0)host!.editor.view.dispatch({selection:{anchor:from,head:from+thread.quote.length},scrollIntoView:false});
        render();
    }
    const keys=(event:KeyboardEvent<HTMLTextAreaElement>,submit:()=>void)=>{
        if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();submit();}
    };
    return <article className={"reviewEntry"+(state.focused===id?" focused":"")} data-top={top} style={top===undefined?undefined:{top}}
        onMouseEnter={()=>{if(!overview&&state.focused!==id){state.focused=id;render();}}}
        onClick={event=>{if(!(event.target as Element).closest("button,textarea,a"))void select();}}>
        {overview&&thread.quote&&<button className="reviewQuoteLink" onClick={()=>void select()}>{thread.path} · {thread.line}</button>}
        {thread.messages.map((message,index)=><div key={message.time+":"+index} className={"reviewMessage"+(index?" reply":"")}>
            <div className="reviewEntryHeader">
                <div><User name={message.author}/><div className="reviewTime">{stamp(message.time)}</div></div>
                <div className="reviewActions">
                    {!index&&<button title="Resolve comment" disabled={pending} onClick={()=>commit(update(thread.messages,{resolved:true}))}><Check/></button>}
                    <div className="reviewOptions">
                        <button title="More options" aria-haspopup="menu" aria-expanded={menu===index} onClick={()=>setMenu(menu===index?undefined:index)}><EllipsisVertical/></button>
                        {menu===index&&<div className="reviewMenu" role="menu">
                            <button role="menuitem" onClick={()=>{setMenu(undefined);setEditing(index);}}>Edit</button>
                            <button role="menuitem" onClick={()=>{setMenu(undefined);
                                if(index)void commit(update(thread.messages.filter((_,i)=>i!==index)));else remove(thread);}}>Delete</button>
                        </div>}
                    </div>
                </div>
            </div>
            {editing===index?<textarea className="reviewInput" aria-label="Edit comment" autoFocus defaultValue={message.text}
                onBlur={event=>void edit(index,event.currentTarget.value)}
                onKeyDown={event=>{if(event.key==="Escape"){event.stopPropagation();setEditing(undefined);}else keys(event,()=>event.currentTarget.blur());}}/>:
                <p className="reviewBody">{message.text}</p>}
        </div>)}
        <textarea className="reviewInput reviewReply" aria-label="Reply" placeholder="Reply…" value={reply} disabled={pending} maxLength={4000}
            onChange={event=>setReply(event.target.value)} onKeyDown={event=>keys(event,()=>void send())}/>
    </article>;
}

function NewComment({top}:{top:number}){
    const [text,setText]=useState("");
    const [pending,setPending]=useState(false);
    async function submit(){
        const value=text.trim(),draft=state.draft;
        if(!value||!draft||pending)return;
        setPending(true);
        const thread:Thread={path:draft.path,line:draft.line,column:draft.column,quote:draft.quote,resolved:false,
            messages:[{author:state.author,text:value,time:Date.now()}]};
        if(await commit([thread,...state.threads])){state.draft=undefined;state.focused=key(thread);render();}
        setPending(false);
    }
    return <form className="reviewEntry reviewDraft focused" data-top={top} style={{top}}
        onSubmit={event=>{event.preventDefault();void submit();}}>
        <textarea className="reviewInput" aria-label="Comment" placeholder="Add your comment here" value={text} disabled={pending} maxLength={4000}
            onChange={event=>setText(event.target.value)}
            onKeyDown={event=>{
                if(event.key==="Escape"){event.stopPropagation();state.draft=undefined;render();}
                else if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();void submit();}
            }}/>
        <div className="reviewButtons">
            <button type="button" className="reviewCancel" disabled={pending} onClick={()=>{state.draft=undefined;render();}}>Cancel</button>
            <button type="submit" className="reviewSubmit" disabled={pending||!text.trim()}>Comment</button>
        </div>
    </form>;
}

function OverviewFile({file,threads,current,remove}:{file:string;threads:Thread[];current:boolean;remove:(t:Thread)=>void}){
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

function Resolved({threads,close,remove}:{threads:Thread[];close:()=>void;remove:(t:Thread)=>void}){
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
                    <button title="Reopen" onClick={()=>commit(state.threads.map(t=>key(t)===key(thread)?{...t,resolved:false}:t))}><RotateCcw/></button>
                    <button title="Delete" onClick={()=>remove(thread)}><Trash2/></button>
                </div>
            </div>
            {thread.quote&&<div className="reviewQuoted"><small>Quoted text</small><span>{thread.quote}</span></div>}
            {thread.messages.map((message,i)=><div key={i} className="reviewResolvedMessage">
                <User name={message.author}/><div className="reviewTime">{stamp(message.time)}</div><p className="reviewBody">{message.text}</p>
            </div>)}
        </div>)}
    </div>;
}

function DeleteThread({thread,close}:{thread:Thread;close:()=>void}){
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
