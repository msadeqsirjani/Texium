import {useTheme,setTheme} from "../ui/theme";
import {ProjectTags,type ProjectTag} from "./project-tags";
import {Select} from "../ui/select";
import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from "react";
import {Archive,ArrowDown,ArrowUp,BookOpen,ChevronDown,Copy,Download,FilePlus,FileText,Folder,Files,UserRound,UsersRound,BookMarked,CircleHelp,CircleUserRound,EllipsisVertical,Monitor,Sun,Moon,Pencil,FileDown,Check,Inbox,Plus,RotateCcw,Search,Star,Tag,Trash2,Upload,X} from "../ui/icons";
import {Modal} from "../ui/dialog";

type Meta={status:"active"|"archived"|"trash";starred:boolean;tags:string[];sharedBy?:string;displayName?:string};
type Project={id:string;name:string;recent:number;modified:number;bibliographies?:string[];generation:number;meta:Meta};
const templates=[
    ["blank","Blank project",FilePlus],["article","Research article",FileText],
    ["report","Report",BookOpen],["import","Upload project ZIP",Upload]
] as const;
type Template=typeof templates[number][0];
type Settings={name:string;tags:ProjectTag[]};
const colors=["#ee8b34","#2cc764","#e9c739","#128354","#5470ce","#a06acd","#da5875","#657286"];
const filters=[
    ["active","All projects",Files],["owned","Your projects",UserRound],["shared","Shared with you",UsersRound],
    ["archived","Archived projects",Archive],["unfiled","Uncategorized",Tag],["library","Library",BookMarked],
    ["trash","Trash",Trash2],["star","Starred",Star]
] as const;
function relative(time:number){
    const seconds=Math.max(0,(Date.now()-time)/1000);
    for(const [unit,period] of [["year",31536000],["month",2592000],["day",86400],["hour",3600],["minute",60]] as const){
        if(seconds>=period){
            const n=Math.floor(seconds/period);
            return (n===1?(unit==="hour"?"an":"a"):n)+" "+unit+(n===1?"":"s")+" ago";
        }
    }
    return "just now";
}
function saveBlob(blob:Blob,name:string){
    const link=document.createElement("a");
    link.download=name;link.href=URL.createObjectURL(blob);link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

async function request(path:string,method="GET",body?:BodyInit,p?:Project){
    const headers=new Headers({Authorization:"Bearer "+sessionStorage.getItem("session")});
    if(p){
        headers.set("X-Texium-Project",p.id);
        headers.set("X-Texium-Tree",String(p.generation));
    }
    const result=await fetch("/api/"+path,{method,headers,body});
    if(result.status===403)throw Error("Open the link from your Texium terminal to reconnect.");
    if(!result.ok)throw Error(await result.text()||result.statusText);
    return result;
}

type Option={text:string;action:()=>void;icon?:ReactNode;template?:string};
function Dropdown({label,options,children,primary=false}:{label:string;options:Option[];children:ReactNode;primary?:boolean}){
    const [open,setOpen]=useState(false);
    const trigger=useRef<HTMLButtonElement>(null);
    const menu=useRef<HTMLDivElement>(null);
    const last=useRef(false);
    useLayoutEffect(()=>{
        if(!open)return;
        const popup=menu.current!,anchor=trigger.current!;
        const items=popup.querySelectorAll("button");
        const position=()=>{
            const r=anchor.getBoundingClientRect();
            popup.style.left=Math.max(6,Math.min(innerWidth-popup.offsetWidth-6,r.right-popup.offsetWidth))+"px";
            popup.style.top=Math.max(6,Math.min(innerHeight-popup.offsetHeight-6,
                r.bottom+popup.offsetHeight+6>innerHeight&&r.top>innerHeight-r.bottom?r.top-popup.offsetHeight-5:r.bottom+5))+"px";
        };
        position();
        window.addEventListener("resize",position);
        window.addEventListener("scroll",position,true);
        items[last.current?items.length-1:0].focus({preventScroll:true});
        function outside(e:Event){
            if(!trigger.current?.parentElement?.contains(e.target as Node))setOpen(false);
        }
        document.addEventListener("pointerdown",outside);
        document.addEventListener("focusin",outside);
        return ()=>{
            window.removeEventListener("resize",position);
            window.removeEventListener("scroll",position,true);
            document.removeEventListener("pointerdown",outside);
            document.removeEventListener("focusin",outside);
        };
    },[open]);
    function close(){setOpen(false);trigger.current?.focus();}
    return <div className="newMenu" onKeyDown={event=>{
        const key=event.key;
        if(key==="Escape"&&open){event.preventDefault();close();return;}
        if(key==="Tab"&&open){close();return;}
        if(!["ArrowDown","ArrowUp","End","Home"].includes(key))return;
        event.preventDefault();
        last.current=key==="ArrowUp"||key==="End";
        if(!open){setOpen(true);return;}
        const items=Array.from(menu.current!.querySelectorAll("button"));
        const i=items.indexOf(document.activeElement as HTMLButtonElement);
        items[key==="Home"?0:key==="End"?items.length-1:(i+(key==="ArrowUp"?-1:1)+items.length)%items.length].focus();
    }}>
        <button id={primary?"newButton":undefined} ref={trigger} aria-label={label} title={label} aria-expanded={open} aria-haspopup="menu"
            onClick={()=>{last.current=false;setOpen(!open);}}>{children}</button>
        {open&&<div className="libraryDropdown" id={primary?"projectMenu":undefined} ref={menu} role="menu" aria-label={label}>
            {options.map(({text,icon,action,template})=><button key={text} data-template={template} role="menuitem" tabIndex={-1}
                onClick={()=>{close();action();}}>{icon}<span>{text}</span></button>)}
        </div>}
    </div>;
}

type ProjectAction={type:Template|"tag"|"copy"|"rename"|"profile"|"newTag"|"editTag";targets:Project[];initial?:string;shared?:boolean};
function ProjectForm({type,targets,tags,dismiss,save,initial,shared}:ProjectAction & {
    tags:ProjectTag[];dismiss:()=>void;save:(tag:string,color:string,remove:boolean)=>Promise<void>;
}){
    const ref=useRef<HTMLDialogElement>(null);
    const [name,setName]=useState(initial??(type==="copy"?"Copy of "+targets[0].name:""));
    const [color,setColor]=useState(tags.find(t=>t.name===initial)?.color??colors[tags.length%colors.length]);
    const [owner,setOwner]=useState("");
    const [remove,setRemove]=useState(false);
    const [zip,setZip]=useState<File>();
    const [pending,setPending]=useState(false);
    const [error,setError]=useState("");
    const tagging=["tag","newTag","editTag"].includes(type),upload=type==="import";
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
                const data=type==="copy"?await (await request("archive","GET",undefined,targets[0])).blob():zip;
                const created=await request("projects/"+(type==="copy"?"import":type)+"/"+encodeURIComponent(value),"POST",data);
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
            {upload&&<label>Shared by {shared?"":"(optional)"}<input placeholder="Owner’s name" required={shared} value={owner} maxLength={80} onChange={e=>setOwner(e.target.value)}/></label>}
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
                type==="rename"?"The folder name on disk stays the same.":type==="profile"?"Shown in your local workspace.":
                type==="copy"?"Copies saved sources and assets. History and settings stay with the original.":
                upload?"Import a trusted ZIP with main.tex at its root. Shared files are stored as local copies.":"Saved locally in the Texium Projects folder."}</p>
            {error && <p role="alert">{error}</p>}
            <footer>{type==="editTag"&&!remove&&<button type="button" className="deleteTag" onClick={()=>setRemove(true)}>Delete tag</button>}<button type="button" disabled={pending} onClick={()=>ref.current?.close()}>Cancel</button>
                <button type="submit" disabled={pending}>{pending?"Saving…":remove?"Delete tag":type==="newTag"?"Create":type==="editTag"||type==="profile"?"Save":type==="rename"?"Rename":tagging?"Add tag":type==="copy"?"Copy project":upload?"Import project":"Create project"}</button>
            </footer>
        </form>
    </Modal>;
}

export function Projects(){
    const [items,setItems]=useState<Project[]>();
    const [settings,setSettings]=useState<Settings>({tags:[],name:""});
    const [query,setQuery]=useState("");
    const [view,setView]=useState("active");
    const [selected,select]=useState<string[]>([]);
    const [sort,setSort]=useState<"name"|"modified"|"owner">("modified");
    const [asc,setAsc]=useState(false);
    const [form,setForm]=useState<ProjectAction>();
    const [error,setError]=useState("");
    const [confirmation,confirm]=useState<{group:Project[];status:"archived"|"trash"}>();
    const [busy,setBusy]=useState(false);
    const [info,showInfo]=useState("");
    const {theme,dark}=useTheme();
    const [expanded,expand]=useState(true);
    const [compact,setCompact]=useState(matchMedia("(max-width:480px)").matches);
    const [progress,setProgress]=useState("");
    const library=useRef<HTMLDivElement>(null);
    const lastSelected=useRef<string>(undefined);

    async function load(){
        const [list,prefs]:[Project[],Partial<Settings>]=await Promise.all([
            request("projects").then(r=>r.json()),request("projects/settings").then(r=>r.json())
        ]);
        setItems(list.map(p=>({...p,meta:Object.assign({status:"active",starred:false,tags:[]},p.meta)})));
        setSettings({tags:prefs.tags??[],name:prefs.name??""});
    }
    useEffect(()=>{
        const refresh=()=>load().catch(e=>setError(e.message));
        refresh();
        function restore(event:PageTransitionEvent){if(event.persisted)refresh();}
        const width=matchMedia("(max-width:480px)");
        const resize=()=>setCompact(width.matches);
        width.addEventListener("change",resize);
        window.addEventListener("pageshow",restore);
        return ()=>{width.removeEventListener("change",resize);window.removeEventListener("pageshow",restore);};
    },[]);
    const projects=items??[];
    const active=projects.filter(p=>p.meta.status==="active");
    const tags=[...settings.tags];
    for(const project of projects)for(const name of project.meta.tags){
        if(!tags.some(t=>t.name===name))tags.push({name,color:colors[tags.length%colors.length]});
    }
    const visible=projects.filter(p=>{
        if(["archived","trash"].includes(view))return p.meta.status===view;
        if(p.meta.status!=="active")return false;
        if(view==="star")return p.meta.starred;
        if(view==="owned")return !p.meta.sharedBy;
        if(view==="shared")return !!p.meta.sharedBy;
        if(view==="unfiled")return !p.meta.tags.length;
        if(view==="library")return !!p.bibliographies?.length;
        if(view.startsWith("tag:"))return p.meta.tags.includes(view.slice(4));
        return true;
    });
    const owner=(p:Project)=>p.meta.sharedBy||"You";
    const rows=visible.filter(p=>[p.name,owner(p),...p.meta.tags].some(s=>s.toLowerCase().includes(query.trim().toLowerCase())))
        .sort((a,b)=>(asc?1:-1)*(sort==="modified"?a.modified-b.modified:sort==="owner"?owner(a).localeCompare(owner(b)):a.name.localeCompare(b.name,undefined,{numeric:true})));
    const targets=rows.filter(p=>selected.includes(p.id));
    const title=filters.find(([key])=>key===view)?.[1]??view.slice(4);
    function navigate(key:string){
        setView(key);setQuery("");select([]);lastSelected.current=undefined;setError("");
        library.current?.scrollTo(0,0);
    }
    async function update(group:Project[],patch:(m:Meta)=>Partial<Meta>,clear=true){
        for(const p of group){
            const meta={...p.meta,...patch(p.meta)};
            await request("projects/"+p.id,"PUT",JSON.stringify(meta));
            setItems(list=>list?.map(item=>item.id===p.id?{...item,meta,name:meta.displayName??item.name}:item));
        }
        if(clear){select([]);lastSelected.current=undefined;}
    }
    async function saveSettings(next:Settings){
        await request("projects/settings","PUT",JSON.stringify(next));
        setSettings(next);
    }
    async function saveForm(value:string,color:string,remove:boolean){
        if(!form)return;
        if(form.type==="rename")return update(form.targets,()=>({displayName:value}));
        if(form.type==="profile")return saveSettings({name:value,tags});
        const old=form.initial;
        const exists=tags.some(t=>t.name===value);
        if(!remove&&exists&&old!==value&&form.type!=="tag")throw Error("A tag with this name already exists.");
        if(form.type==="editTag"&&old){
            const group=projects.filter(p=>p.meta.tags.includes(old));
            if(remove||old!==value)await update(group,m=>({tags:remove?m.tags.filter(t=>t!==old):m.tags.map(t=>t===old?value:t)}));
            await saveSettings({...settings,tags:remove?tags.filter(t=>t.name!==old):tags.map(t=>t.name===old?{name:value,color}:t)});
            if(view==="tag:"+old)navigate(remove?"active":"tag:"+value);
        }else{
            if(!exists)await saveSettings({...settings,tags:[...tags,{name:value,color}]});
            if(form.targets.length)await update(form.targets,m=>({tags:[...new Set([...m.tags,value])]}));
            expand(true);
        }
    }
    async function run(job:()=>Promise<void>){
        if(busy)return;
        setBusy(true);setError("");
        try{await job();}catch(e){setError(e instanceof Error?e.message:String(e));}
        finally{setBusy(false);setProgress("");}
    }
    async function download(group:Project[]){
        const response=group.length===1?await request("archive","GET",undefined,group[0]):
            await request("projects","POST",JSON.stringify(group.map(p=>[p.id,p.generation])));
        saveBlob(await response.blob(),group.length===1?group[0].name+".zip":"Texium projects.zip");
    }
    async function pdf(p:Project){
        setProgress("Compiling "+p.name+"…");
        const source=await request("source","GET",undefined,p);
        const revision=source.headers.get("etag");
        await source.body?.cancel();
        if(!revision)throw Error("Refresh the dashboard and try again.");
        const res=await fetch("/api/build",{method:"POST",headers:{Authorization:"Bearer "+sessionStorage.getItem("session"),
            "X-Texium-Project":p.id,"X-Texium-Tree":String(p.generation),"If-Match":revision,"X-Texium-Build":crypto.randomUUID()}});
        if(!res.ok)throw Error("Compilation failed. Open "+p.name+" to check the build report.");
        saveBlob(await res.blob(),p.name+".pdf");
    }
    function move(group:Project[],status:Meta["status"]){
        setError("");
        if(status==="active")return run(()=>update(group,()=>({status})));
        confirm({group,status});
    }
    function moves(group:Project[]){
        return <>
            {view==="archived"||view==="trash"
                ?<button title="Restore" onClick={()=>move(group,"active")}><RotateCcw/></button>
                :<button title="Archive" onClick={()=>move(group,"archived")}><Inbox/></button>}
            {view!=="trash"&&<button title="Move to trash" onClick={()=>move(group,"trash")}><Trash2/></button>}
        </>;
    }
    function applyTags(changes:Map<string,boolean>){
        const updates=new Map<Meta,string[]>();
        for(const {meta} of targets){
            const names=new Set(meta.tags);
            let changed=false;
            for(const [name,add] of changes){
                if(names.has(name)===add)continue;
                if(add)names.add(name);else names.delete(name);
                changed=true;
            }
            if(names.size>32){setError("A project can have up to 32 tags. Remove a tag before adding more.");return;}
            if(changed)updates.set(meta,[...names]);
        }
        return run(()=>update(targets.filter(p=>updates.has(p.meta)),m=>({tags:updates.get(m)!})));
    }
    function column(key:typeof sort,text:string){
        return <th className={key} aria-sort={key===sort?asc?"ascending":"descending":"none"}>
            <button onClick={()=>{setAsc(key===sort?!asc:key!=="modified");setSort(key);}}>
                {text}{key===sort&&(asc?<ArrowUp/>:<ArrowDown/>)}
            </button></th>;
    }
    function chooseRow(id:string,checked:boolean,shift:boolean){
        const a=rows.findIndex(r=>r.id===lastSelected.current),b=rows.findIndex(r=>r.id===id);
        const ids=shift&&a>=0?rows.slice(Math.min(a,b),Math.max(a,b)+1).map(p=>p.id):[id];
        select(checked?[...new Set([...selected,...ids])]:selected.filter(i=>!ids.includes(i)));
        lastSelected.current=id;
    }
    const newOptions=templates.map(([template,text,Icon])=>({template,text,icon:<Icon/>,action:()=>setForm({type:template,targets:[],shared:view==="shared"})}));
    const profile=()=>setForm({type:"profile",initial:settings.name,targets:[]});
    const account=[{text:"Edit profile",action:profile},{text:"Starred projects",action:()=>navigate("star")},{text:"Refresh projects",action:()=>run(load)}];
    const newTag=()=>setForm({type:"newTag",targets:[]});
    const showHelp=()=>showInfo("Dashboard help");
    function navButton(key:string){
        const [,label,Icon]=filters.find(([k])=>k===key)!;
        const sub=["owned","shared","archived","star"].includes(key);
        return <button key={key} className={sub?"subView":undefined} aria-pressed={view===key} onClick={()=>navigate(key)}>{!sub&&<Icon/>}{label}{key==="library"&&<small>New</small>}</button>;
    }
    return <div id="projects" data-dark={dark}>
        <div className="libraryHeader">
            <button className="brand" onClick={()=>navigate("active")}><strong><svg viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="M2 5h28l-4 6H6zM9 13h14l-7 15z"/></svg>Texium</strong><span>Local LaTeX workspace</span></button>
            <nav aria-label="Workspace">
                <Dropdown label="Templates" options={newOptions.slice(0,3)}>Templates<ChevronDown/></Dropdown>
                <Dropdown label="Help" options={[{text:"Dashboard help",action:showHelp},
                    {text:"Learn LaTeX",action:()=>window.open("https://www.learnlatex.org/en/","_blank","noopener,noreferrer")}]}>Help<ChevronDown/></Dropdown>
            </nav>
            <div className="mobileViews">
                <Select aria-label="Project view" value={view} onChange={event=>navigate(event.target.value)}>
                    {filters.map(([key,text])=><option key={key} value={key}>{text}</option>)}
                    {!!tags.length&&<optgroup label="Tags">{tags.map(({name})=><option key={name} value={"tag:"+name}>{name}</option>)}</optgroup>}
                </Select>
                <Dropdown label="Workspace actions" options={[...account,{text:"New tag",action:newTag},
                    ...(view.startsWith("tag:")?[{text:"Edit tag",action:()=>setForm({type:"editTag",targets:[],initial:view.slice(4)})}]:[]),
                    {text:"Help",action:showHelp},
                    {text:dark?"Light mode":"Dark mode",action:()=>{const value=dark?"light":"dark";setTheme(value);}}]}><EllipsisVertical/></Dropdown>
            </div>
        </div>
        <div className="libraryLayout">
            <div className="libraryNav">
                <div className="views">
                    {navButton("active")}<hr/>
                    {navButton("owned")}{navButton("shared")}{navButton("archived")}
                    {(projects.some(p=>p.meta.starred)||view==="star")&&navButton("star")}
                    <hr/>
                    <div className="tagHeading"><button aria-expanded={expanded} onClick={()=>expand(!expanded)}><Tag/>Project tags</button>
                        <button title="New tag" onClick={newTag}><Plus/></button></div>
                    {expanded&&<>
                        {tags.map(({name,color})=><div className="tagRow" key={name}>
                            <button aria-pressed={view==="tag:"+name} onClick={()=>navigate("tag:"+name)}>
                                <i style={{backgroundColor:color}}/><span>{name}</span></button>
                            <span>{active.filter(p=>p.meta.tags.includes(name)).length}</span>
                            <button title={"Edit tag "+name} onClick={()=>setForm({type:"editTag",targets:[],initial:name})}><Pencil/></button>
                        </div>)}
                        <button className="unfiled" aria-pressed={view==="unfiled"} onClick={()=>navigate("unfiled")}>Uncategorized<span>{active.filter(p=>!p.meta.tags.length).length}</span></button>
                    </>}
                    <hr/>{navButton("library")}{navButton("trash")}
                </div>
                <div className="account">
                    <Dropdown label="Account" options={account}><CircleUserRound/><span>{settings.name||"Local workspace"}</span><EllipsisVertical/></Dropdown>
                    <div className="themes"><button title="Help" onClick={showHelp}><CircleHelp/></button>
                        {([["light",Sun],["system",Monitor],["dark",Moon]] as const).map(([key,Icon])=>
                            <button key={key} title={key+" theme"} aria-pressed={theme===key} onClick={()=>{setTheme(key);}}><Icon/></button>)}
                    </div>
                </div>
            </div>
            <div className="libraryBody" ref={library}>
                <div className="libraryControls">
                <div className="libraryTitle"><h1>{title}</h1>
                    {!!targets.length&&<fieldset disabled={busy} className="bulk" aria-label="Selected project actions">
                        <button title="Clear selection" onClick={()=>{select([]);lastSelected.current=undefined;}}>{targets.length} selected <X/></button>
                        <div><button title="Download selected" onClick={()=>run(()=>download(targets))}><Download/></button>{moves(targets)}</div>
                        <ProjectTags tags={tags} projects={targets} save={applyTags}
                            create={()=>setForm({type:"tag",targets})}/>
                    </fieldset>}
                </div>
                <div className="libraryTools">
                    <label><Search/><input type="search" aria-label="Filter projects" placeholder={compact?"Search projects…":"Search in "+title.toLowerCase()+"…"} value={query}
                        onChange={e=>{setQuery(e.target.value);select([]);lastSelected.current=undefined;library.current?.scrollTo(0,0);}}/></label>
                    <Dropdown label="New project" primary options={newOptions}>New project</Dropdown>
                </div>
                </div>
                {error&&!confirmation&&<p role="alert">{error}</p>}
                {progress&&<p role="status">{progress}</p>}
                {rows.length>0&&<fieldset disabled={busy} className="projectTable">
                    <table><thead><tr>
                        <th><input type="checkbox" aria-label="Select all"
                            ref={node=>{if(node)node.indeterminate=targets.length>0&&targets.length<rows.length;}}
                            checked={targets.length===rows.length} onChange={e=>{lastSelected.current=undefined;select(e.target.checked?rows.map(p=>p.id):[]);}}/></th>
                        {column("name","Title")}{column("owner","Owner")}{column("modified","Last modified")}
                    </tr></thead><tbody>
                    {rows.map(p=><tr key={p.id} className={selected.includes(p.id)?"chosen":""}>
                        <td><input type="checkbox" aria-label={"Select "+p.name} checked={selected.includes(p.id)}
                            onChange={e=>chooseRow(p.id,e.target.checked,(e.nativeEvent as MouseEvent).shiftKey)}/></td>
                        <td><div className="projectTitle">
                            <a href={"/?project="+p.id}>{p.name}</a>
                            {p.meta.starred&&<Star className="starMark" fill="currentColor" aria-label="Starred"/>}
                            {p.meta.tags.map(tag=><span className="tagPill" key={tag}>
                                <button onClick={()=>navigate("tag:"+tag)}><i style={{backgroundColor:tags.find(t=>t.name===tag)?.color}}/>{tag}</button>
                                <button title={"Remove tag "+tag} onClick={()=>run(()=>update([p],m=>({tags:m.tags.filter(t=>t!==tag)})))}><X/></button>
                            </span>)}
                            {view==="library"&&p.bibliographies?.map(path=><a key={path} className="bibLink" href={"/?project="+p.id+"&file="+encodeURIComponent(path)}>{path}</a>)}
                        </div></td>
                        <td className="owner">{owner(p)}</td>
                        <td className="modified"><time dateTime={new Date(p.modified||p.recent).toISOString()} title={new Date(p.modified||p.recent).toLocaleString()}>
                            {relative(p.modified||p.recent)}{!p.meta.sharedBy&&" by You"}</time>
                            <div className="rowActions">
                                <button title={p.meta.starred?"Unstar":"Star"} aria-pressed={p.meta.starred}
                                    onClick={()=>run(()=>update([p],m=>({starred:!m.starred})))}><Star/></button>
                                <button title="Rename project" onClick={()=>setForm({type:"rename",initial:p.name,targets:[p]})}><Pencil/></button>
                                <button title="Copy project" onClick={()=>setForm({type:"copy",targets:[p]})}><Copy/></button>
                                <button title="Download ZIP" onClick={()=>run(()=>download([p]))}><Download/></button>
                                <button title="Compile and download PDF" onClick={()=>run(()=>pdf(p))}><FileDown/></button>
                                <button title="Add tag" onClick={()=>setForm({type:"tag",targets:[p]})}><Tag/></button>
                                {moves([p])}
                            </div>
                        </td>
                    </tr>)}
                    </tbody></table>
                </fieldset>}
                {items&&rows.length>0&&<p className="libraryCount">Showing {rows.length} out of {visible.length} {visible.length===1?"project":"projects"}.</p>}
                {!rows.length&&!error&&<div className="libraryEmpty"><Folder/>
                    <h2>{!items?"Loading projects…":query?"No matching projects":view==="active"?"No projects yet":view==="library"?"No bibliography files":view==="shared"?"No shared projects":"No projects here"}</h2>
                    {query?<button onClick={()=>setQuery("")}>Clear search</button>:items&&view==="active"?<button onClick={newOptions[0].action}><Plus/>Create a blank project</button>:
                    view==="shared"?<button onClick={newOptions[3].action}>Import a shared ZIP</button>:view==="library"?<p>Add a .bib file to a project to see its bibliography here.</p>:null}
                </div>}
            </div>
        </div>
        {info&&<Modal id="dashboardInfo" title={info} closeLabel="Close" dismiss={()=>showInfo("")}>
            {<><p>Choose New project to start with a template or import a ZIP. Open a project by selecting its title.</p>
            <p>Select projects to download, archive, tag or move them to Trash. Shift-click to select a range.</p>
            <p>Shared with you lists imported copies with an owner name. Library opens bibliography files in your projects.</p></>}
            <footer><button type="button" onClick={()=>showInfo("")}>Close</button></footer>
        </Modal>}
        {confirmation && <Modal id="confirmMove" title={confirmation.status==="trash"?"Trash projects":"Archive projects"}
            closeLabel="Close confirmation" pending={busy} dismiss={()=>{setError("");confirm(undefined);}}>
            <p>You are about to {confirmation.status==="trash"?"trash":"archive"} the following projects.</p>
            <ul>{confirmation.group.map(p=><li key={p.id}>{p.name}</li>)}</ul>
            <p>You can restore them at any time. Your local files will stay in place.</p>
            {error && <p role="alert">{error}</p>}
            <footer><button type="button" disabled={busy} onClick={e=>e.currentTarget.closest("dialog")?.close()}>Cancel</button>
            <button className="danger" disabled={busy} onClick={()=>run(async()=>{
                await update(confirmation.group,()=>({status:confirmation.status}));
                confirm(undefined);
            })}>Confirm</button></footer>
        </Modal>}
        {form&&<ProjectForm {...form} tags={tags} dismiss={()=>setForm(undefined)} save={saveForm}/>}
    </div>;
}
