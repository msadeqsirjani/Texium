import {ChangeAdded,ChangeDeleted,Check,X} from "../ui/icons";
import {accept,reject,type Tracked} from "../editor/track";
import type {EditorView} from "@codemirror/view";

const months=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function stamp(time:number){
    const date=new Date(time),hours=date.getHours();
    return (hours%12||12)+":"+String(date.getMinutes()).padStart(2,"0")+" "+(hours<12?"am":"pm")+" "+months[date.getMonth()]+" "+date.getDate();
}
const preview=(text:string)=>text.length>100?text.slice(0,100)+"…":text;

// A tracked insertion or deletion beside its line, with accept and reject actions.
export function ChangeEntry({change,top,view,done}:{change:Tracked;top?:number;view:EditorView;done:()=>void}){
    const added=change.kind==="insert";
    return <article className="reviewEntry reviewChange" data-top={top} style={top===undefined?undefined:{top}}
        onClick={event=>{if(!(event.target as Element).closest("button"))view.dispatch({selection:{anchor:change.from,head:change.to},scrollIntoView:true});}}>
        <div className="reviewEntryHeader">
            <div><div className="reviewUser"><span className="reviewUserBadge"/>{change.author}</div><div className="reviewTime">{stamp(change.time)}</div></div>
            <div className="reviewActions">
                <button title="Accept change" onClick={()=>{accept(view,change);done();}}><Check/></button>
                <button title="Reject change" onClick={()=>{reject(view,change);done();}}><X/></button>
            </div>
        </div>
        <div className="reviewChangeBody">
            {added?<ChangeAdded className="changeAdded"/>:<ChangeDeleted className="changeDeleted"/>}
            <span>{added?"Added":"Deleted"}:</span>
            {added?<ins>{preview(change.text)}</ins>:<del>{preview(change.text)}</del>}
        </div>
    </article>;
}
