// Open source files for live editing. Every open tab of every person shares the
// server's text, so this replaces saving whole files.
import {Connection,liveExtension,openDocument,type Api} from "../live/connection";
import {Poller} from "../live/poll";
import {authorization} from "../session";
import {clientId, editor, files, projectId, state} from "./context";
import {report, status} from "./notify";
import type {OpenFile} from "./types";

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
    const doc=editor.createBuffer(opened.text,liveExtension(opened));
    // Requests that check a revision accept "*": the server has every confirmed edit.
    const file:OpenFile={doc,revision:"*",generation:doc.text};
    const active=()=>editor.buffer===doc;
    file.live=new Connection(api,poller,path,opened.epoch,{
        state:()=>active()?editor.view.state:doc.state,
        apply:transaction=>{
            if(active())editor.view.dispatch(transaction);
            else doc.state=transaction.state;
        },
        reload:()=>void reload(file),
        synced:()=>{
            file.generation=file.doc.text;
            file.unsavedSince=undefined;
            status();
        }
    });
    return file;
}

// The server started the file again: after a change on disk, or because the file
// moved. The file on disk wins, as Texium never overwrites another program's change.
async function reload(old:OpenFile){
    const index=[...files].find(([,file])=>file===old)?.[0];
    // A deleted file has left the open files already.
    if(index===undefined)return;
    const path=state.project.files[index];
    try{
        const file=await openLive(index);
        if(files.get(index)!==old){file.live?.stop();return;}
        files.set(index,file);
        if(editor.buffer===old.doc)editor.open(file.doc);
        if(path===old.live?.path)report(Error(path.split("/").pop()+" changed on disk, so the editor loaded it again. Copy any edits from the last few seconds that are missing."));
    }catch(error){report(error);}
}

/** Send every live edit to the server and, unless told not to, have it write them to
 * disk now. A `version` write starts a new history version, as a restore does. */
export async function flushLive(write=true,version=false){
    const live=[...files.values()].filter(file=>file.live);
    if(!live.length)return;
    await Promise.all(live.map(file=>file.live!.flush()));
    if(!write)return;
    const response=await api.post("live/write",JSON.stringify({version}));
    if(!response.ok)throw Error(await response.text()||response.statusText);
}
