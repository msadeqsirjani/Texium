// Types, fixed lists and pure rules of the project dashboard.
import {Archive,Star,Tag,UserRound,UsersRound,PhBookBookmark,PhFolder,PhTrash} from "../ui/icons";
import type {ProjectTag} from "./project-tags";

export type Meta={status:"active"|"archived"|"trash";starred:boolean;tags:string[];sharedBy?:string;displayName?:string};
export type Project={id:string;name:string;recent:number;modified:number;bibliographies?:string[];generation:number;meta:Meta;
    /** The role of the visitor on a server. Local projects are always theirs. */
    role?:"owner"|"editor"|"reviewer"|"viewer"|"restricted"};
/** An invite waiting on the project list, from the server. */
export type PendingInvite={id:number;project:string;sender:string;role:string;joined?:string};
export const templates=[
    ["blank","Blank project"],["article","Research article"],
    ["report","Report"],["import","Upload project ZIP"],["git","Import from Git / GitHub"]
] as const;
export type Template=typeof templates[number][0];
export type Settings={name:string;tags:ProjectTag[];admin?:boolean};
export const colors=["#ee8b34","#2cc764","#e9c739","#128354","#5470ce","#a06acd","#da5875","#657286"];
export const filters=[
    ["active","All projects",PhFolder],["owned","Your projects",UserRound],["shared","Shared with you",UsersRound],
    ["archived","Archived projects",Archive],["unfiled","Uncategorized",Tag],["library","Library",PhBookBookmark],
    ["trash","Trash",PhTrash],["star","Starred",Star]
] as const;
export function relative(time:number){
    const seconds=Math.max(0,(Date.now()-time)/1000);
    for(const [unit,period] of [["year",31536000],["month",2592000],["day",86400],["hour",3600],["minute",60]] as const){
        if(seconds>=period){
            const n=Math.floor(seconds/period);
            return (n===1?(unit==="hour"?"an":"a"):n)+" "+unit+(n===1?"":"s")+" ago";
        }
    }
    return "just now";
}
export const owner=(p:Project)=>p.meta.sharedBy||"You";

// Tags used by projects but missing from the saved list still need a colour.
export function allTags(saved:ProjectTag[],projects:Project[]){
    const tags=[...saved];
    for(const project of projects)for(const name of project.meta.tags){
        if(!tags.some(t=>t.name===name))tags.push({name,color:colors[tags.length%colors.length]});
    }
    return tags;
}
export function inView(p:Project,view:string){
    if(["archived","trash"].includes(view))return p.meta.status===view;
    if(p.meta.status!=="active")return false;
    if(view==="star")return p.meta.starred;
    if(view==="owned")return !p.meta.sharedBy;
    if(view==="shared")return !!p.meta.sharedBy;
    if(view==="unfiled")return !p.meta.tags.length;
    if(view==="library")return !!p.bibliographies?.length;
    if(view.startsWith("tag:"))return p.meta.tags.includes(view.slice(4));
    return true;
}
export type SortKey="name"|"modified"|"owner";
export function arrange(projects:Project[],query:string,sort:SortKey,asc:boolean){
    return projects.filter(p=>[p.name,owner(p),...p.meta.tags].some(s=>s.toLowerCase().includes(query.trim().toLowerCase())))
        .sort((a,b)=>(asc?1:-1)*(sort==="modified"?a.modified-b.modified:sort==="owner"?owner(a).localeCompare(owner(b)):a.name.localeCompare(b.name,undefined,{numeric:true})));
}
