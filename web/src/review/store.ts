// Shared review state and helpers for the review panel modules.
import type {SourceEditor} from "../editor/source";
import type {Stored} from "../editor/track";
import type {Mode} from "./mode";

export type Message={author:string;text:string;time:number};
export type Thread={path:string;line:number;column?:number;quote:string;messages:Message[];resolved:boolean};
export type Draft={path:string;line:number;column:number;quote:string;from:number};
export type Host={
    editor:SourceEditor;
    path:()=>string|undefined;
    load:()=>Promise<{threads:Thread[];author:string}>;
    save:(threads:Thread[])=>Promise<void>;
    jump:(thread:Thread)=>Promise<void>;
    opened:(open:boolean)=>void;
    tracked?:{load:()=>Promise<Stored[]>;save:(list:Stored[])=>Promise<void>};
    modeKey?:string;
    /** The role cannot change files, so the editor stays in Viewing mode. */
    readOnly?:boolean;
};

const months=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
export function stamp(time:number){
    const date=new Date(time),hours=date.getHours();
    const clock=(hours%12||12)+":"+String(date.getMinutes()).padStart(2,"0")+" "+(hours<12?"am":"pm");
    const day=months[date.getMonth()]+" "+date.getDate();
    return clock+" "+day+(date.getFullYear()!==new Date().getFullYear()?", "+date.getFullYear():"");
}
export const key=(thread:Thread)=>String(thread.messages[0].time)+thread.path;
export const GAP=8;

export const state={open:false,threads:[] as Thread[],author:"Local author",loaded:false,draft:undefined as Draft|undefined,
    focused:undefined as string|undefined,error:"",revision:0,
    stored:[] as Stored[],storedLoaded:false,initialized:new WeakSet<object>(),mode:"editing" as Mode};
// The panel module registers these so components can reach the editor and redraw.
export const session={host:undefined as Host|undefined,render:()=>{},setOpen:(_open:boolean)=>{},persistLater:()=>{}};

export async function commit(next:Thread[]){
    const host=session.host;
    if(!host)return false;
    try{
        await host.save(next);
        state.threads=next;state.error="";
        session.render();
        return true;
    }catch(error){
        state.error=error instanceof Error?error.message:String(error);
        session.render();
        return false;
    }
}
