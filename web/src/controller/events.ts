// Changes that other people make to the project reach this tab without a reload:
// the file tree, shared settings, comments, the project name and roles.
import type {ProjectEvent} from "../live/poll";
import {poller} from "./live";
import {clientId, request, state} from "./context";
import {$} from "./dom";
import {applyTree} from "./documents";
import {report} from "./notify";
import {refreshReviews} from "./reviews";
import type {Project} from "./types";

async function project():Promise<Project|null>{
    try{return await (await request("project")).json();}
    catch{return null;}
}

async function handle(event:ProjectEvent){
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

/** Follow the project's events for as long as the page is open. Those that come
 * before the editor has `loaded` wait for it. */
export function followProject(loaded:Promise<void>){
    let queue=loaded;
    poller.onEvents=(events,reload)=>{
        // Too many were missed to catch up one by one: show the project as it is now.
        const list:ProjectEvent[]=reload?["tree","settings","comments","access"].map(type=>({type,generation:Infinity})):events;
        for(const event of list)if(event.client!==clientId)queue=queue.then(()=>handle(event)).catch(report);
    };
    // The session ended, or someone removed this person while the tab was offline.
    poller.onRefused=()=>location.replace("/");
}
