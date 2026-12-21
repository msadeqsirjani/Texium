import {authorization} from "../session";
import {dialog, dirty, projectId, request, state} from "./context";
import {$} from "./dom";
import {flush} from "./autosave";
import {flushLive} from "./live";
import {message, report} from "./notify";
import type {ProjectEntry} from "./types";

function requireSaved() {
    if (state.busy) throw Error("Wait for the current operation to finish.");
    if (dirty()) throw Error("Wait for your edits to save.");
}
// Leaving needs only the server to have every edit. It writes them itself, and a
// running build can go on without this page.
export function projects() {
    (async()=>{
        await flushLive(false);
        if(!state.busy)await flush();
        if(dirty())throw Error("Wait for your edits to save.");
        location.assign("/");
    })().catch(report);
}
export async function exportProject() {
    requireSaved();
    const blob=await (await request("archive")).blob();
    const link=document.createElement("a");
    link.download=state.project.name+".zip";
    link.href=URL.createObjectURL(blob);
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}
export async function saved(){
    // Live edits reach the disk even during a build, which waits for nothing else.
    if(state.busy)await flushLive();
    else await flush();
    requireSaved();
}
function download(blob:Blob,name:string){
    const link=document.createElement("a");
    link.href=URL.createObjectURL(blob);
    link.download=name;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),2000);
}
export async function convert(format:string,suffix:string){
    await saved();
    const res=await request("document/"+format);
    download(await res.blob(),state.project.name+"."+suffix);
    if(res.headers.has("x-texium-warning"))message("Pandoc reported warnings. Check the downloaded document for missing content.",true);
}
export function renameProject(){
    dialog({title:"Rename project",label:"Project name",initial:state.project.name,submit:"Rename",
        description:"Updates the title in the editor and dashboard. The folder on disk keeps its name.",
        run:async displayName=>{
            const projects:ProjectEntry[]=await (await request("projects")).json();
            const entry=projects.find(item=>item.id===projectId);
            if(!entry)throw Error("The project is no longer available.");
            const meta={status:"active",tags:[],starred:false,...entry.meta,displayName};
            await request("projects/"+projectId,"PUT",JSON.stringify(meta));
            state.project.name=displayName;
            $("projectName").textContent=displayName;
            document.title=displayName+" · Texium";
        }});
}
export function prepareSubmission(){
    dialog({title:"Prepare submission",label:"Search files",strict:true,
        description:"Download the files required by your publisher, then submit them through its website. Texium does not send files to a publisher.",
        choices:[{label:"Download project source",detail:"ZIP",value:"zip"},
            ...(state.preview?[{label:"Download last compiled PDF",detail:"PDF",value:"pdf"}]:[])],
        run:async value=>{
            if(value==="pdf")$("download").click();
            else{await saved();await exportProject();}
        }});
}
export function copyProject(){
    dialog({title:"Make a copy",label:"Project name",initial:"Copy of "+state.project.name,submit:"Copy project",
        description:"Copies saved source files and assets. The copy starts with a new version history.",
        run:async name=>{
            if(/[\\/]/.test(name)||name.startsWith("."))throw Error("Enter a project name without a folder path.");
            await saved();
            const archive=await (await request("archive")).blob();
            const response=await fetch("/api/projects/import/"+encodeURIComponent(name),{method:"POST",headers:authorization(),body:archive});
            if(!response.ok)throw Error(await response.text());
            location.assign("/?project="+encodeURIComponent((await response.json()).id));
        }});
}
export function wordCount(){
    dialog({title:"Word count",stats:true,description:"TeXcount reads the main document and its included files.",load:async()=>{
        await saved();
        const res=await request("document/count");
        const out=(await res.text()).trim();
        const values=out.split("|");
        if(values.length!==7||values.some(v=>!/^\d+$/.test(v)))throw Error(out||"TeXcount returned no totals.");
        const rows=["Words in text","Words in headers","Words in captions","Headers","Figures and tables","Inline equations","Displayed equations"]
            .map((label,i)=>({label,value:values[i]}));
        if(res.headers.has("x-texium-warning"))rows.push({label:"TeXcount reported warnings",value:"Check included files"});
        return rows;
    }});
}
