// Requests and downloads for the project dashboard.
import {authorization,refused} from "../session";
import type {Project} from "./model";

function saveBlob(blob:Blob,name:string){
    const link=document.createElement("a");
    link.download=name;link.href=URL.createObjectURL(blob);link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

export async function request(path:string,method="GET",body?:BodyInit,p?:Project,type?:string){
    const headers=new Headers(authorization());
    if(type)headers.set("Content-Type",type);
    if(p){
        headers.set("X-Texium-Project",p.id);
        headers.set("X-Texium-Tree",String(p.generation));
    }
    const result=await fetch("/api/"+path,{method,headers,body});
    const reason=refused(result.status);
    if(reason)throw Error(reason);
    if(!result.ok)throw Error(await result.text()||result.statusText);
    return result;
}

export async function downloadProjects(group:Project[]){
    const response=group.length===1?await request("archive","GET",undefined,group[0]):
        await request("projects","POST",JSON.stringify(group.map(p=>[p.id,p.generation])));
    saveBlob(await response.blob(),group.length===1?group[0].name+".zip":"Texium projects.zip");
}

export async function compilePdf(p:Project){
    const source=await request("source","GET",undefined,p);
    const revision=source.headers.get("etag");
    await source.body?.cancel();
    if(!revision)throw Error("Refresh the dashboard and try again.");
    const res=await fetch("/api/build",{method:"POST",headers:{...authorization(),
        "X-Texium-Project":p.id,"X-Texium-Tree":String(p.generation),"If-Match":revision,"X-Texium-Build":crypto.randomUUID()}});
    if(!res.ok)throw Error("Compilation failed. Open "+p.name+" to check the build report.");
    saveBlob(await res.blob(),p.name+".pdf");
}
