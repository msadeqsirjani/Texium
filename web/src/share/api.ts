// Requests of the share dialog. Adapted from Overleaf (share-project-modal/utils/api.ts).
// Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import {refused} from "../session";

export type MemberRole="editor"|"reviewer"|"viewer";
export type Role=MemberRole|"owner"|"restricted";
export type Person={id:number;email:string;name:string};
export type Member=Person&{role:MemberRole};
export type Invite={id:number;email:string;role:MemberRole};
export type Sharing={owner:Person;members:Member[];invites:Invite[];linkSharing:boolean;links?:{editor:string;viewer:string}};

export const roleNames:Record<MemberRole,string>={editor:"Editor",reviewer:"Reviewer",viewer:"Viewer"};

export async function call<T=unknown>(project:string,path:string,method="GET",body?:unknown):Promise<T>{
    // The server accepts changes only as JSON, which other sites cannot send.
    const reads=method==="GET";
    const headers:Record<string,string>=reads?{"X-Texium-Project":project}:{"X-Texium-Project":project,"Content-Type":"application/json"};
    const response=await fetch("/api/"+path,{method,headers,body:reads?undefined:JSON.stringify(body??{})});
    const reason=refused(response.status);
    if(reason)throw Error(reason);
    const text=await response.text();
    if(!response.ok)throw Error(text||response.statusText);
    return (text?JSON.parse(text):undefined) as T;
}

export const share={
    list:(project:string)=>call<Sharing>(project,"sharing"),
    invite:(project:string,email:string,role:MemberRole)=>call<{invite:Invite;link:string;emailed:boolean}>(project,"sharing/invites","POST",{email,role}),
    resend:(project:string,invite:Invite)=>call<{email:string;link:string;emailed:boolean}>(project,"sharing/invites/"+invite.id+"/resend","POST",{}),
    revoke:(project:string,invite:Invite)=>call(project,"sharing/invites/"+invite.id,"DELETE"),
    setRole:(project:string,member:Member,role:MemberRole)=>call(project,"sharing/members/"+member.id,"PUT",{role}),
    remove:(project:string,member:Member)=>call(project,"sharing/members/"+member.id,"DELETE"),
    transfer:(project:string,member:Member)=>call(project,"sharing/owner","POST",{user:member.id}),
    links:(project:string,enabled:boolean)=>call(project,"sharing/links","PUT",{enabled}),
    leave:(project:string)=>call(project,"sharing/membership","DELETE"),
};
