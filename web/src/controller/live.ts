// Open source files for live editing. Every open tab of every person shares the
// server's text, so this replaces saving whole files.
import type {Text} from "@codemirror/state";
import {Connection,liveExtension,openDocument,type Api,type PendingEdit} from "../live/connection";
import {Poller} from "../live/poll";
import {cursorHighlights} from "../live/cursors";
import {fileReplaced} from "../live/connection-notice";
import {authorization} from "../session";
import {clientId, editor, files, projectId, state} from "./context";
import {openFile} from "./documents";
import {report, status} from "./notify";
import type {OpenFile} from "./types";
import {restore,reviewIntent,setTracked} from "../editor/track";
import {review} from "../review/review";
import {permissions} from "./permissions";

const headers=()=>({...authorization(),"X-Texium-Project":projectId,"X-Texium-Client":clientId});
const api:Api={
    get:route=>fetch("/api/"+route,{headers:headers()}),
    post:(route,body,signal)=>fetch("/api/"+route,{method:"POST",headers:{...headers(),"Content-Type":"application/json"},body,signal})
};
export const poller=new Poller(api);
poller.hidden=()=>document.hidden;
document.addEventListener("visibilitychange",()=>poller.refresh());

export async function openLive(index:number):Promise<OpenFile>{
    const path=state.project.files[index];
    const opened=await openDocument(api,path);
    const doc=editor.createBuffer(opened.text,[liveExtension(opened),cursorHighlights]);
    if(opened.suggestions)doc.state=doc.state.update({effects:setTracked.of(restore(doc.state.doc,opened.suggestions))}).state;
    // Requests that check a revision accept "*": the server has every confirmed edit.
    const file:OpenFile={doc,revision:"*",generation:doc.text};
    const active=()=>editor.buffer===doc;
    file.live=new Connection(api,poller,path,opened.epoch,{
        state:()=>active()?editor.view.state:doc.state,
        apply:transaction=>{
            if(active())editor.view.dispatch(transaction);
            else doc.state=transaction.state;
        },
        suggestions:list=>{
            const current=active()?editor.view.state:doc.state;
            const transaction=current.update({effects:setTracked.of(restore(current.doc,list))});
            if(active()){editor.view.dispatch(transaction);review.refresh();}
            else doc.state=transaction.state;
        },
        reload:(confirmed,unsent)=>void reload(file,confirmed,unsent),
        cursor:()=>active()?editor.view.state.selection.main.head:null,
        synced:()=>{
            file.generation=file.doc.text;
            file.unsavedSince=undefined;
            status();
            if(active())review.refresh();
        }
    });
    return file;
}

// The server started the file again: it restarted, the file moved, or another
// program changed it. Edits it never got go onto the same text. A changed file on
// disk wins, as Texium never overwrites another program's work, but the text that
// was here can come back as one edit.
async function reload(old:OpenFile,confirmed:Text,unsent:PendingEdit[]){
    const index=[...files].find(([,file])=>file===old)?.[0];
    // A deleted file has left the open files already.
    if(index===undefined)return;
    const path=state.project.files[index];
    try{
        const file=await openLive(index);
        if(files.get(index)!==old){file.live?.stop();return;}
        files.set(index,file);
        const shown=editor.buffer===old.doc,before=old.doc.state;
        const same=file.doc.text.eq(confirmed);
        if(same){
            for(const edit of unsent)file.doc.state=file.doc.state.update({changes:edit.changes,annotations:reviewIntent.of(edit.review)}).state;
            file.doc.state=file.doc.state.update({selection:before.selection}).state;
        }
        if(shown)editor.open(file.doc);
        if(same)file.live!.changed();
        else if(!file.doc.text.eq(before.doc))fileReplaced(path.split("/").pop()!,async()=>{
            const current=[...files].find(([,open])=>open===file)?.[0];
            if(current===undefined)return;
            await openFile(current);
            editor.replaceRange(before.doc.toString(),{line:0,ch:0},{line:editor.lastLine(),ch:Infinity});
        });
    }catch(error){report(error);}
}

/** Send every live edit to the server and, unless told not to, have it write them to
 * disk now. A `version` write starts a new history version, as a restore does. */
export async function flushLive(write=true,version=false){
    const live=[...files.values()].filter(file=>file.live);
    if(!live.length)return;
    await Promise.all(live.map(file=>file.live!.flush()));
    if(!write||!permissions.comment)return;
    const response=await api.post("live/write",JSON.stringify({version}));
    if(!response.ok)throw Error(await response.text()||response.statusText);
}
