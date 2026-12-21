// One long poll per tab brings the news for all its open files and the project.
// Browsers allow six connections per site, so a request per file would block.
import {connection as reach,pause} from "./status.ts";
import type {Api,Connection,News} from "./connection.ts";

export type ProjectEvent={type:string;client?:string;generation?:number;name?:string};
/** A tab that has the project open. Tabs of a local session have no account. */
export type Person={client:string;id:number|null;name:string|null;path:string;position:number;version:number};
type Answer={next:number;events:ProjectEvent[];files:Record<string,News>;reload?:boolean;presence?:number;people?:Person[]};

const RETRY=[1000,2000,5000,10000];
const BACKGROUND=10000;

export class Poller{
    private readonly connections=new Map<string,Connection>();
    private readonly api:Api;
    private next:number|undefined;
    private presence:number|undefined;
    private stopped=false;
    private failures=0;
    private request:AbortController|undefined;
    private wake:(()=>void)|undefined;
    /** Project events, and a call when too many were missed to list them. */
    onEvents:(events:ProjectEvent[],reload:boolean)=>void=()=>{};
    /** Who has the project open, this tab included. */
    onPeople:(people:Person[])=>void=()=>{};
    /** The project is no longer available to this person. */
    onRefused=()=>{};
    /** A hidden tab only checks in now and then, and leaves connections to the others. */
    hidden=()=>false;

    constructor(api:Api){
        this.api=api;
        void this.loop();
    }
    stop(){this.stopped=true;this.refresh();}
    add(connection:Connection){this.connections.set(connection.path,connection);this.refresh();}
    remove(connection:Connection){
        if(this.connections.get(connection.path)===connection)this.connections.delete(connection.path);
    }
    /** Ask again now, for example because another file was opened. */
    refresh(){this.request?.abort();this.wake?.();}
    /** Bring the list of people again, for a handler that comes late. */
    refreshPeople(){this.presence=undefined;this.refresh();}
    /** Wake a tab in the background that waits for the server to confirm edits. */
    nudge(){this.wake?.();}

    private async loop(){
        // Let whoever made the poller add its files and handlers first.
        await Promise.resolve();
        while(!this.stopped){
            const asked=new Map(this.connections);
            const files=Object.fromEntries([...asked].map(([path,connection])=>[path,connection.position]));
            const hidden=this.hidden();
            const request=this.request=new AbortController();
            try{
                const response=await this.api.post("live/poll",JSON.stringify({since:this.next,files,presence:this.presence??null,wait:!hidden}),request.signal);
                if(response.status===401||response.status===404){this.stop();return this.onRefused();}
                if(!response.ok)throw Error(await response.text());
                const answer:Answer=await response.json();
                if(this.stopped)return;
                this.failures=0;
                reach.reached();
                this.next=answer.next;
                for(const [path,connection] of asked){
                    const news=answer.files[path];
                    if(news&&this.connections.get(path)===connection)await connection.receive(news);
                }
                if(answer.people){this.presence=answer.presence;this.onPeople(answer.people);}
                if(answer.events.length||answer.reload)this.onEvents(answer.events,!!answer.reload);
                if(hidden&&!Object.keys(answer.files).length)await new Promise<void>(done=>{
                    const timer=setTimeout(done,BACKGROUND);
                    this.wake=()=>{clearTimeout(timer);done();};
                });
                this.wake=undefined;
            }catch{
                // Aborted on purpose: ask again with the new list of files.
                if(request.signal.aborted)continue;
                if(this.stopped)return;
                await pause(RETRY[Math.min(this.failures++,RETRY.length-1)]);
            }
        }
    }
}
