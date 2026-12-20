import {createRoot,type Root} from "react-dom/client";
import {restore,setTracked,store,trackedChanges} from "../editor/track";
import {key,session,state,type Host,type Thread} from "./store";
import {Panel} from "./panel";
import {ModeSwitcher,type Mode} from "./mode";
import {iconPaths} from "../ui/icons";

let host:Host|undefined,root:Root|undefined,panel:HTMLDivElement|undefined,tip:HTMLDivElement|undefined;
let modeRoot:Root|undefined,saveTimer=0;

export const review={
    attach(next:Host){
        host=next;
        state.me=next.me;
        Object.assign(session,{host:next,render,setOpen:(open:boolean)=>review.setOpen(open),persistLater});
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
        if(next.readOnly){
            state.mode="viewing";
            next.editor.setMode(state.mode,state.author);
        }else if(next.modeKey){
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
        svg.setAttribute("viewBox","0 -960 960 960");svg.setAttribute("class","msi msi-chat");
        for(const d of iconPaths.chat){const path=document.createElementNS(svg.namespaceURI,"path");path.setAttribute("d",d);svg.append(path);}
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
    modeRoot?.render(<ModeSwitcher mode={state.mode} change={setMode} locked={host?.readOnly}/>);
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
