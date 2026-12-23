import {useEffect,useState,type KeyboardEvent} from "react";
import {Check,EllipsisVertical} from "../ui/icons";
import {commit,key,mayDelete,mayEdit,session,state,stamp,type Thread,type Message} from "./store";

export function User({name}:{name:string}){
    return <div className="reviewUser"><span className="reviewUserBadge"/>{name}</div>;
}

export function Entry({thread,top,remove,overview}:{thread:Thread;top?:number;remove:(t:Thread)=>void;overview?:boolean}){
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
        if(overview){await session.host?.jump(thread).catch(()=>undefined);return;}
        const from=session.host!.editor.locateReview(thread);
        if(from>=0)session.host!.editor.view.dispatch({selection:{anchor:from,head:from+thread.quote.length},scrollIntoView:false});
        session.render();
    }
    const keys=(event:KeyboardEvent<HTMLTextAreaElement>,submit:()=>void)=>{
        if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();submit();}
    };
    return <article className={"reviewEntry"+(state.focused===id?" focused":"")} data-top={top} style={top===undefined?undefined:{top}}
        onMouseEnter={()=>{if(!overview&&state.focused!==id){state.focused=id;session.render();}}}
        onClick={event=>{if(!(event.target as Element).closest("button,textarea,a"))void select();}}>
        {overview&&thread.quote&&(thread.detached?<span className="reviewQuoteLink">Quoted text removed</span>:
            <button className="reviewQuoteLink" onClick={()=>void select()}>{thread.path} · {thread.line}</button>)}
        {thread.messages.map((message,index)=><div key={message.time+":"+index} className={"reviewMessage"+(index?" reply":"")}>
            <div className="reviewEntryHeader">
                <div><User name={message.author}/><div className="reviewTime">{stamp(message.time)}</div></div>
                <div className="reviewActions">
                    {!index&&<button title="Resolve comment" disabled={pending} onClick={()=>commit(update(thread.messages,{resolved:true}))}><Check/></button>}
                    {(mayEdit(message)||mayDelete(index?[message]:thread.messages))&&<div className="reviewOptions">
                        <button title="More options" aria-haspopup="menu" aria-expanded={menu===index} onClick={()=>setMenu(menu===index?undefined:index)}><EllipsisVertical/></button>
                        {menu===index&&<div className="reviewMenu" role="menu">
                            {mayEdit(message)&&<button role="menuitem" onClick={()=>{setMenu(undefined);setEditing(index);}}>Edit</button>}
                            {mayDelete(index?[message]:thread.messages)&&<button role="menuitem" onClick={()=>{setMenu(undefined);
                                if(index)void commit(update(thread.messages.filter((_,i)=>i!==index)));else remove(thread);}}>Delete</button>}
                        </div>}
                    </div>}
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

export function NewComment({top}:{top:number}){
    const [text,setText]=useState("");
    const [pending,setPending]=useState(false);
    async function submit(){
        const value=text.trim(),draft=state.draft;
        if(!value||!draft||pending)return;
        setPending(true);
        const thread:Thread={path:draft.path,line:draft.line,column:draft.column,quote:draft.quote,detached:draft.detached,resolved:false,
            messages:[{author:state.author,text:value,time:Date.now()}]};
        if(await commit([thread,...state.threads],thread)){state.draft=undefined;state.focused=key(thread);session.render();}
        setPending(false);
    }
    return <form className="reviewEntry reviewDraft focused" data-top={top} style={{top}}
        onSubmit={event=>{event.preventDefault();void submit();}}>
        <textarea className="reviewInput" aria-label="Comment" placeholder="Add your comment here" value={text} disabled={pending} maxLength={4000}
            onChange={event=>setText(event.target.value)}
            onKeyDown={event=>{
                if(event.key==="Escape"){event.stopPropagation();state.draft=undefined;session.render();}
                else if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();void submit();}
            }}/>
        <div className="reviewButtons">
            <button type="button" className="reviewCancel" disabled={pending} onClick={()=>{state.draft=undefined;session.render();}}>Cancel</button>
            <button type="submit" className="reviewSubmit" disabled={pending||!text.trim()}>Comment</button>
        </div>
    </form>;
}

