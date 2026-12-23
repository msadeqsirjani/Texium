import {useRef,useState} from "react";
import {Check,Tag} from "../ui/icons";
import {Modal} from "../ui/dialog";
import {request} from "./api";
import {serverMode} from "../session";
import {colors,templates,type Project,type Template} from "./model";
import type {ProjectTag} from "./project-tags";

// One dialog covers creating, copying, renaming, tagging and the profile name.
export type ProjectAction={type:Template|"tag"|"copy"|"rename"|"profile"|"newTag"|"editTag";targets:Project[];initial?:string;shared?:boolean};
export function ProjectForm({type,targets,tags,dismiss,save,initial,shared}:ProjectAction & {
    tags:ProjectTag[];dismiss:()=>void;save:(tag:string,color:string,remove:boolean)=>Promise<void>;
}){
    const ref=useRef<HTMLDialogElement>(null);
    const [name,setName]=useState(initial??(type==="copy"?"Copy of "+targets[0].name:""));
    const [color,setColor]=useState(tags.find(t=>t.name===initial)?.color??colors[tags.length%colors.length]);
    const [owner,setOwner]=useState("");
    const [remove,setRemove]=useState(false);
    const [zip,setZip]=useState<File>();
    const [remote,setRemote]=useState("");
    const [token,setToken]=useState("");
    const [pending,setPending]=useState(false);
    const [error,setError]=useState("");
    const tagging=["tag","newTag","editTag"].includes(type),upload=type==="import",git=type==="git";
    const title=type==="tag"?"Add a tag":type==="editTag"?"Edit tag":type==="newTag"?"New tag":type==="profile"?"Your profile":
        type==="rename"?"Rename project":type==="copy"?"Copy project":templates.find(([key])=>key===type)![1];
    return <Modal id="projectDialog" title={title} closeLabel="Close dialog" pending={pending} dismiss={dismiss} dialogRef={ref}>
        <form id="newProject" aria-busy={pending} onSubmit={async event=>{
            event.preventDefault();
            if(pending)return;
            setPending(true);setError("");
            try{
                const value=name.trim();
                if(!value)throw Error(tagging?"Enter a tag.":"Enter a project name.");
                if(tagging||type==="rename"||type==="profile"){
                    await save(value,color,remove);
                    ref.current?.close();
                    return;
                }
                if(/[\\/]/.test(value)||value.startsWith("."))throw Error("Enter a project name without a folder path.");
                if(zip && zip.size>32*1024*1024)throw Error("Choose a ZIP up to 32 MiB.");
                const data=type==="copy"?await (await request("archive","GET",undefined,targets[0])).blob():git?JSON.stringify({remote:remote.trim(),...(serverMode?{token}: {})}):zip;
                const created=await request("projects/"+(type==="copy"?"import":type)+"/"+encodeURIComponent(value),"POST",data,undefined,git&&serverMode?"application/json":undefined);
                const {id}=await created.json();
                if(upload&&owner.trim())await request("projects/"+id,"PUT",JSON.stringify({status:"active",starred:false,tags:[],sharedBy:owner.trim()}));
                location.assign("/?project="+encodeURIComponent(id));
            }catch(e){setError(e instanceof Error?e.message:String(e));}
            finally{setPending(false);}
        }}>
            {upload && <label>ZIP archive<input id="zipFile" disabled={pending} type="file" required accept=".zip,application/zip" onChange={event=>{
                const file=event.target.files?.[0];setZip(file);
                if(file&&(!name||name===zip?.name.replace(/\.zip$/i,"")))setName(file.name.replace(/\.zip$/i,""));
            }}/></label>}
            {upload&&!serverMode&&<label>Shared by {shared?"":"(optional)"}<input placeholder="Owner’s name" required={shared} value={owner} maxLength={80} onChange={e=>setOwner(e.target.value)}/></label>}
            {git&&<label>Repository URL<input id="gitRemote" required maxLength={2048} disabled={pending} value={remote}
                autoComplete="off" placeholder="https://github.com/user/paper.git" onChange={event=>{
                    const next=event.target.value;setRemote(next);
                    const projectName=(url:string)=>url.trim().replace(/\/$/,"").split(/[\\/]/).pop()?.replace(/\.git$/i,"")??"";
                    if(!name||name===projectName(remote))setName(projectName(next));
                }}/></label>}
            {git&&serverMode&&<label>GitHub fine-grained access token (optional)<input type="password" autoComplete="off" maxLength={512} disabled={pending} value={token} onChange={e=>setToken(e.target.value)}/></label>}
            <label>{tagging?"Tag name":type==="profile"?"Display name":"Project name"}
                <input id="newProjectName" disabled={pending} data-initial-focus required value={name} readOnly={remove} maxLength={tagging?40:type==="profile"?80:160}
                    autoComplete="off" placeholder={tagging?"Research":"My research paper"}
                    onChange={event=>{setName(event.target.value);setError("");}}/>
            </label>
            {type==="tag" && tags.length>0 && <div className="tagChoices">{tags.map(tag=>
                <button type="button" disabled={pending} key={tag.name} aria-pressed={tag.name===name} onClick={()=>setName(tag.name)}><Tag color={tag.color}/>{tag.name}</button>)}</div>}
            {tagging&&!remove&&!(type==="tag"&&tags.some(t=>t.name===name))&&<div className="tagPalette" aria-label="Tag color">
                {colors.map((c,i)=><button type="button" key={c} aria-label={"Color "+(i+1)} aria-pressed={color===c}
                    style={{backgroundColor:c}} onClick={()=>setColor(c)}>{color===c&&<Check/>}</button>)}
                <input type="color" value={color} aria-label="Custom color" onChange={e=>setColor(e.target.value)}/>
            </div>}
            <p>{remove?"Remove this tag from all projects? Your files will stay in place.":type==="tag"?"Apply to "+(targets.length===1?targets[0].name:targets.length+" selected projects")+".":
                type==="editTag"?"Changes apply to every project with this tag.":type==="newTag"?"Add this tag to your sidebar.":
                type==="rename"?(serverMode?"Everyone in the project sees the new name.":"The folder name on disk stays the same."):type==="profile"?"Shown in your local workspace.":
                type==="copy"?"Copies saved sources and assets. History and settings stay with the original.":
                upload?"Import a trusted ZIP with main.tex at its root."+(serverMode?"":" Shared files are stored as local copies."):git?(serverMode?"Import a GitHub HTTPS repository with main.tex at its root. For a private repository, provide a fine-grained token with Contents read access for that repository. The token is used only for this import.":"Clone a trusted repository with main.tex at its root. Use an HTTPS URL or an absolute local repository path. Private remotes use your configured Git credentials."):serverMode?"Saved on this server. Only you can open it.":"Saved locally in the Texium Projects folder."}</p>
            {error && <p role="alert">{error}</p>}
            <footer>{type==="editTag"&&!remove&&<button type="button" className="deleteTag" onClick={()=>setRemove(true)}>Delete tag</button>}<button type="button" disabled={pending} onClick={()=>ref.current?.close()}>Cancel</button>
                <button type="submit" disabled={pending}>{pending?git?"Cloning…":"Saving…":remove?"Delete tag":type==="newTag"?"Create":type==="editTag"||type==="profile"?"Save":type==="rename"?"Rename":tagging?"Add tag":type==="copy"?"Copy project":upload||git?"Import project":"Create project"}</button>
            </footer>
        </form>
    </Modal>;
}
