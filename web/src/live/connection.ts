// Live editing of one file with the server as the authority, after the
// @codemirror/collab example: push local updates, pull the others', rebase.
import {collab,getClientID,getSyncedVersion,receiveUpdates,sendableUpdates,type Update} from "@codemirror/collab";
import {ChangeSet,type EditorState,type Extension,type Transaction} from "@codemirror/state";
import {connection,pause} from "./status.ts";

// How the connection reaches the server, so tests can run it without a page.
export type Api={
    get:(route:string)=>Promise<Response>;
    post:(route:string,body:string)=>Promise<Response>;
};
// The editor state that this connection keeps in step.
export type Target={
    state:()=>EditorState;
    apply:(transaction:Transaction)=>void;
    /** The server started the file again, for example after a change on disk. */
    reload:()=>void;
    /** Every local update reached the server. */
    synced:()=>void;
};
export type Opened={epoch:number;version:number;text:string};
type Wire={changes:unknown;clientID:string};

const PUSH_DELAY=100;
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
    private failures=0;
    private waiters:(()=>void)[]=[];
    private api:Api;
    readonly path:string;
    private epoch:number;
    private target:Target;
    constructor(api:Api,path:string,epoch:number,target:Target){
        this.api=api;this.path=path;this.epoch=epoch;this.target=target;
        void this.pullLoop();
    }
    stop(){this.stopped=true;clearTimeout(this.timer);}
    get pending(){return sendableUpdates(this.target.state()).length>0;}
    get clientID(){return getClientID(this.target.state());}

    /** Call after each local change. Pushes after a short pause, so typing is batched. */
    changed(){
        clearTimeout(this.timer);
        this.timer=setTimeout(()=>void this.push(),PUSH_DELAY);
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
        this.pushing=true;
        let failed=false;
        try{
            const response=await this.api.post("live/push",JSON.stringify({path:this.path,epoch:this.epoch,
                version:getSyncedVersion(this.target.state()),
                updates:updates.map(update=>({clientID:update.clientID,changes:update.changes.toJSON()}))}));
            if(response.status===410)return this.gone();
            if(!response.ok)throw Error(await response.text());
            this.failures=0;
            connection.reached();
            // The pull loop brings our own updates back, which confirms them.
            // When the server was ahead, it rebases them and pushes again.
        }catch{
            failed=true;
        }finally{this.pushing=false;}
        // Unreachable or refused: keep the edits and try again later.
        if(failed&&!this.stopped){
            const delay=RETRY[Math.min(this.failures++,RETRY.length-1)];
            await pause(delay);
            void this.push();
        }
    }

    private gone(){
        if(this.stopped)return;
        this.stop();
        this.target.reload();
    }

    private async pullLoop(){
        while(!this.stopped){
            try{
                const version=getSyncedVersion(this.target.state());
                const response=await this.api.get("live/pull?path="+encodeURIComponent(this.path)+"&epoch="+this.epoch+"&version="+version);
                if(this.stopped)return;
                if(response.status===410)return this.gone();
                if(!response.ok)throw Error(await response.text());
                const {updates}:{updates:Wire[]}=await response.json();
                this.failures=0;
                connection.reached();
                if(updates.length){
                    // A push may have moved the state on meanwhile. Apply only what is new.
                    const known=getSyncedVersion(this.target.state())-version;
                    const fresh:Update[]=updates.slice(known).map(update=>({changes:ChangeSet.fromJSON(update.changes),clientID:update.clientID}));
                    if(fresh.length)this.target.apply(receiveUpdates(this.target.state(),fresh));
                }
                if(this.pending)await this.push();
                else this.settle();
            }catch{
                if(this.stopped)return;
                await pause(RETRY[Math.min(this.failures++,RETRY.length-1)]);
            }
        }
    }
}
