// Live editing of one file with the server as the authority, after the
// @codemirror/collab example: push local updates, pull the others', rebase.
import {collab,getSyncedVersion,receiveUpdates,sendableUpdates} from "@codemirror/collab";
import {ChangeSet,type EditorState,type Extension,type Text,type Transaction} from "@codemirror/state";
import type {Poller} from "./poll.ts";
import {connection,pause} from "./status.ts";
import {intent,type Stored} from "../editor/track.ts";

// How the connection reaches the server, so tests can run it without a page.
export type Api={
    get:(route:string)=>Promise<Response>;
    post:(route:string,body:string,signal?:AbortSignal)=>Promise<Response>;
};
// The editor state that this connection keeps in step.
export type Target={
    state:()=>EditorState;
    apply:(transaction:Transaction)=>void;
    /** The server started the file again, for example after a change on disk.
     * `confirmed` is the last text it had, and `unsent` the edits made since. */
    reload:(confirmed:Text,unsent:PendingEdit[])=>void;
    /** Every local update reached the server. */
    synced:()=>void;
    suggestions?:(list:Stored[])=>void;
    /** The cursor in the state, or null while the file is not in front. */
    cursor?:()=>number|null;
};
export type PendingEdit={changes:ChangeSet;review:ReturnType<typeof intent>};
export type Opened={epoch:number;version:number;text:string;suggestions?:Stored[]};
/** What a poll brings for one file. */
export type News={updates:{changes:unknown;clientID:string}[];suggestions?:Stored[]}|{gone:true};

const PUSH_DELAY=100;
const CURSOR_DELAY=200;
const RETRY=[1000,2000,5000,10000];

export async function openDocument(api:Api,path:string):Promise<Opened>{
    const response=await api.get("live/document?path="+encodeURIComponent(path));
    if(!response.ok)throw Error(await response.text()||response.statusText);
    return response.json();
}

export function liveExtension(opened:Opened):Extension{
    return collab({startVersion:opened.version});
}

export class Connection{
    private stopped=false;
    private pushing=false;
    private timer:ReturnType<typeof setTimeout>|undefined;
    private cursorTimer:ReturnType<typeof setTimeout>|undefined;
    private failures=0;
    private waiters:(()=>void)[]=[];
    private api:Api;
    readonly path:string;
    private epoch:number;
    private target:Target;
    private poller:Poller;
    private confirmed:Text;
    constructor(api:Api,poller:Poller,path:string,epoch:number,target:Target){
        this.api=api;this.poller=poller;this.path=path;this.epoch=epoch;this.target=target;
        this.confirmed=target.state().doc;
        poller.add(this);
    }
    stop(){this.stopped=true;clearTimeout(this.timer);clearTimeout(this.cursorTimer);this.poller.remove(this);}
    get pending(){return sendableUpdates(this.target.state()).length>0;}

    /** Call after each local change. Pushes after a short pause, so typing is batched. */
    changed(){
        clearTimeout(this.timer);
        this.timer=setTimeout(()=>void this.push(),PUSH_DELAY);
    }

    /** Call when the cursor moves. With unsent edits, it travels with the next push. */
    moved(){
        if(this.cursorTimer!==undefined)return;
        this.cursorTimer=setTimeout(()=>{
            this.cursorTimer=undefined;
            const position=this.target.cursor?.()??null;
            if(position===null||this.pending||this.stopped)return;
            // Losing one does no harm: the next move sends another.
            this.api.post("live/cursor",JSON.stringify({path:this.path,...this.position,position})).catch(()=>{});
        },CURSOR_DELAY);
    }

    /** Where a position in the server's text is in the local one, with its unsent edits. */
    locate(position:number){
        return sendableUpdates(this.target.state()).reduce((at,update)=>update.changes.mapPos(at),Math.min(position,this.confirmed.length));
    }

    /** Push now and wait until the server has every local update. */
    async flush(timeout=10000){
        if(!this.pending)return;
        await this.push();
        if(!this.pending)return;
        await new Promise<void>((done,fail)=>{
            const timer=setTimeout(()=>fail(Error("Your latest edits did not reach the server yet.")),timeout);
            this.waiters.push(()=>{clearTimeout(timer);done();});
        });
    }

    private settle(){
        if(this.pending)return;
        this.target.synced();
        for(const waiter of this.waiters.splice(0))waiter();
    }

    private async push(){
        if(this.pushing||this.stopped)return;
        const updates=sendableUpdates(this.target.state());
        if(!updates.length)return this.settle();
        const version=getSyncedVersion(this.target.state());
        this.pushing=true;
        let failed=false;
        try{
            const response=await this.api.post("live/push",JSON.stringify({path:this.path,epoch:this.epoch,
                version,cursor:this.target.cursor?.()??undefined,
                updates:updates.map(update=>{
                    const mode=intent(update.origin);
                    return {clientID:update.clientID,changes:update.changes.toJSON(),reviewing:mode.enabled,author:mode.author};
                })}));
            if(response.status===410)return this.gone();
            if(!response.ok)throw Error(await response.text());
            const answer:{ok:boolean}=await response.json();
            this.failures=0;
            connection.reached();
            // The poll brings our own updates back, which confirms them. When the
            // server was ahead, `receive` rebases ours and pushes again.
            this.poller.nudge();
            if(!answer.ok&&getSyncedVersion(this.target.state())===version)this.poller.refresh();
        }catch{
            failed=true;
        }finally{this.pushing=false;}
        // Unreachable or refused: keep the edits and try again later.
        if(failed&&!this.stopped){
            void pause(RETRY[Math.min(this.failures++,RETRY.length-1)]).then(()=>this.push());
        }else if(!this.stopped&&this.pending&&getSyncedVersion(this.target.state())>version){
            // A poll may have rebased the pending edits while this request was
            // still running. Its attempt to push was deferred by `pushing`.
            // Send the rebased batch now, even if nobody types again.
            void this.push();
        }
    }

    private gone(){
        if(this.stopped)return;
        this.stop();
        const unsent=sendableUpdates(this.target.state()).map(update=>({changes:update.changes,review:intent(update.origin)}));
        this.target.reload(this.confirmed,unsent);
    }

    /** Where this file stands, for the next poll. */
    get position(){return {epoch:this.epoch,version:getSyncedVersion(this.target.state())};}

    async resolve(id:string,accept:boolean){
        if(this.pending||this.stopped)throw Error("Wait for your edits to save.");
        const response=await this.api.post("live/suggestion",JSON.stringify({path:this.path,...this.position,id,accept}));
        if(!response.ok)throw Error(await response.text()||response.statusText);
        this.poller.nudge();
    }

    /** Apply what a poll brought for this file. */
    async receive(news:News){
        if(this.stopped)return;
        if("gone" in news)return this.gone();
        const updates=news.updates.map(update=>({changes:ChangeSet.fromJSON(update.changes),clientID:update.clientID}));
        for(const {changes} of updates)this.confirmed=changes.apply(this.confirmed);
        this.target.apply(receiveUpdates(this.target.state(),updates));
        if(this.pending)await this.push();
        else {
            if(news.suggestions)this.target.suggestions?.(news.suggestions);
            this.settle();
        }
    }
}
