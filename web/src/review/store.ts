// Shared review state and helpers for the review panel modules.
import type {SourceEditor} from "../editor/source";
import type {Mode} from "./mode";

export type Message={author:string;text:string;time:number;
    /** The account of the author on a server. */
    authorId?:number};
export type Thread={path:string;line:number;column?:number;quote:string;detached?:boolean;messages:Message[];resolved:boolean};
export type Draft={path:string;line:number;column:number;quote:string;from:number;detached?:boolean};
export type Host={
    editor:SourceEditor;
    path:()=>string|undefined;
    load:()=>Promise<{threads:Thread[];author:string}>;
    save:(threads:Thread[],created?:Thread)=>Promise<Thread[]>;
    jump:(thread:Thread)=>Promise<void>;
    opened:(open:boolean)=>void;
    resolveSuggestion?:(id:string,accept:boolean)=>Promise<void>;
    suggestionPending:()=>boolean;
    modeKey?:string;
    /** The role cannot change files, so the editor stays in Viewing mode. */
    readOnly?:boolean;
    reviewOnly?:boolean;
    /** On a server: the visitor's account, and whether they own the project. */
    me?:{id:number;owner:boolean};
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
    mode:"editing" as Mode,
    me:undefined as Host["me"]};
// On a server only authors edit their messages, and the owner also deletes others'.
export const mayEdit=(message:Message)=>!state.me||message.authorId===state.me.id;
export const mayDelete=(messages:Message[])=>!state.me||state.me.owner||messages.every(mayEdit);
// The panel module registers these so components can reach the editor and redraw.
export const session={host:undefined as Host|undefined,render:()=>{},setOpen:(_open:boolean)=>{}};

export async function commit(next:Thread[],created?:Thread){
    const host=session.host;
    if(!host)return false;
    try{
        state.threads=await host.save(next,created);state.error="";
        session.render();
        return true;
    }catch(error){
        state.error=error instanceof Error?error.message:String(error);
        session.render();
        return false;
    }
}
