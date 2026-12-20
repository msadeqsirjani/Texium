// What the visitor may do in the open project, from the role the server reports.
// Levels follow Overleaf (permissions-context.tsx). Local projects are always the visitor's own.
import type {Role} from "../share/api";

const levels:Record<Role,number>={restricted:0,viewer:1,reviewer:2,editor:3,owner:4};
export const permissions={review:true,comment:true,write:true,owner:true};
/** The signed-in person on a server. Local sessions have none. */
export const visitor:{id?:number}={};

export function applyRole(role:Role="owner",user?:{id:number}){
    visitor.id=user?.id;
    const level=levels[role]??levels.owner;
    Object.assign(permissions,{review:level>=1,comment:level>=2,write:level>=3,owner:level>=4});
    // Styles hide what the role does not allow.
    const root=document.documentElement.dataset;
    root.role=role;
    for(const [name,allowed] of Object.entries(permissions))root[name]=String(allowed);
}
