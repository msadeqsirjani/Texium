// Changes that other people make to the project reach this tab without a reload:
// the file tree, shared settings, comments, the project name and roles.
import {pause,connection} from "../live/status";
import {liveApi} from "./live";
import {clientId, request, state} from "./context";
import {$} from "./dom";
import {applyTree} from "./documents";
import {report} from "./notify";
import {refreshReviews} from "./reviews";
import type {Project} from "./types";

type Event={type:string;client?:string;generation?:number;name?:string};

async function project():Promise<Project|null>{
    try{return await (await request("project")).json();}
    catch{return null;}
}

async function handle(event:Event){
    switch(event.type){
        case "tree":{
            if(state.busy||(event.generation??0)<=state.project.generation)return;
            const next=await project();
            if(next)await applyTree(next);
            return;
        }
        case "settings":{
            const next=await project();
            if(next?.preferences)state.panels.receive(next.preferences);
            return;
        }
        case "rename":
            if(event.name){
                state.project.name=event.name;
                $("projectName").textContent=event.name;
                document.title=event.name+" · Texium";
            }
            return;
        case "comments":
            return refreshReviews();
        case "access":{
            // The role may have changed, or the visitor may have lost the project.
            const next=await project();
            if(!next)location.replace("/");
            else if(next.role!==state.project.role)location.reload();
            return;
        }
    }
}

/** Follow the project's events for as long as the page is open. */
export async function followProject(){
    const api=liveApi();
    let next:number|undefined;
    let failures=0;
    for(;;){
        try{
            const response=await api.get("live/events"+(next===undefined?"":"?since="+next));
            if(!response.ok)throw Error(await response.text());
            const answer:{next:number;events?:Event[];reload?:boolean}=await response.json();
            failures=0;
            connection.reached();
            // Too far behind to catch up event by event: show the project as it is now.
            if(answer.reload){
                for(const type of ["tree","settings","comments","access"])await handle({type,generation:Infinity});
                next=undefined;
                continue;
            }
            next=answer.next;
            for(const event of answer.events??[]){
                if(event.client===clientId)continue;
                await handle(event).catch(report);
            }
        }catch{
            await pause([1000,2000,5000,10000][Math.min(failures++,3)]);
        }
    }
}
