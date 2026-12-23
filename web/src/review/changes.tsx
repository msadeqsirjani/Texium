import {ChangeAdded,ChangeDeleted,Check,X} from "../ui/icons";
import type {Tracked} from "../editor/track";
import type {EditorView} from "@codemirror/view";
import {useState} from "react";
import {session,state} from "./store";

const months=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function stamp(time:number){
    const date=new Date(time),hours=date.getHours();
    return (hours%12||12)+":"+String(date.getMinutes()).padStart(2,"0")+" "+(hours<12?"am":"pm")+" "+months[date.getMonth()]+" "+date.getDate();
}
const preview=(text:string)=>text.length>100?text.slice(0,100)+"…":text;

// A tracked insertion or deletion beside its line, with accept and reject actions.
export function ChangeEntry({change,top,view}:{change:Tracked;top?:number;view:EditorView}){
    const added=change.kind==="insert";
    const [busy,setBusy]=useState(false);
    const resolve=session.host?.resolveSuggestion;
    const disabled=busy||session.host?.suggestionPending();
    async function decide(accept:boolean){
        if(!resolve||disabled)return;
        setBusy(true);
        try{await resolve(change.id,accept);state.error="";}
        catch(error){state.error=error instanceof Error?error.message:String(error);setBusy(false);}
        session.render();
    }
    return <article className="reviewEntry reviewChange" data-top={top} style={top===undefined?undefined:{top}}
        onClick={event=>{if(!(event.target as Element).closest("button"))view.dispatch({selection:{anchor:change.from,head:change.to},scrollIntoView:true});}}>
        <div className="reviewEntryHeader">
            <div><div className="reviewUser"><span className="reviewUserBadge"/>{change.author}</div><div className="reviewTime">{stamp(change.time)}</div></div>
            {resolve&&<div className="reviewActions">
                <button title="Accept change" disabled={disabled} onClick={()=>void decide(true)}><Check/></button>
                <button title="Reject change" disabled={disabled} onClick={()=>void decide(false)}><X/></button>
            </div>}
        </div>
        <div className="reviewChangeBody">
            {added?<ChangeAdded className="changeAdded"/>:<ChangeDeleted className="changeDeleted"/>}
            <span>{added?"Added":"Deleted"}:</span>
            {added?<ins>{preview(change.text)}</ins>:<del>{preview(change.text)}</del>}
        </div>
    </article>;
}
