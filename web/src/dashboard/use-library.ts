import {useEffect,useRef,useState} from "react";
import {compilePdf,downloadProjects,request} from "./api";
import {allTags,arrange,filters,inView,templates,type Meta,type PendingInvite,type Project,type Settings,type SortKey} from "./model";
import type {ProjectAction} from "./project-form";
import {serverMode} from "../session";

export type Library=ReturnType<typeof useLibrary>;

// Dashboard state and every action on it. The views only render what this returns.
export function useLibrary(){
    const [items,setItems]=useState<Project[]>();
    const [settings,setSettings]=useState<Settings>({tags:[],name:""});
    const [query,setQuery]=useState("");
    const [view,setView]=useState("active");
    const [selected,select]=useState<string[]>([]);
    const [sort,setSort]=useState<SortKey>("modified");
    const [asc,setAsc]=useState(false);
    const [form,setForm]=useState<ProjectAction>();
    const [error,setError]=useState("");
    const [confirmation,confirm]=useState<{group:Project[];status:"archived"|"trash"|"leave"|"delete"}>();
    const [invites,setInvites]=useState<PendingInvite[]>([]);
    const [storage,setStorage]=useState<{used:number;limit:number}>();
    // An address to confirm by email, with whether the confirmation was sent again.
    const [unconfirmed,setUnconfirmed]=useState<{email:string;resent:boolean}>();
    const [busy,setBusy]=useState(false);
    const [info,showInfo]=useState("");
    const [expanded,expand]=useState(true);
    const [compact,setCompact]=useState(matchMedia("(max-width:480px)").matches);
    const [progress,setProgress]=useState("");
    const body=useRef<HTMLDivElement>(null);
    const lastSelected=useRef<string>(undefined);

    async function load(){
        const [list,prefs]:[Project[],Partial<Settings>]=await Promise.all([
            request("projects").then(r=>r.json()),request("projects/settings").then(r=>r.json())
        ]);
        setItems(list.map(p=>({...p,meta:Object.assign({status:"active",starred:false,tags:[]},p.meta)})));
        setSettings({tags:prefs.tags??[],name:prefs.name??"",admin:prefs.admin});
        if(serverMode){
            setInvites(await request("invites").then(r=>r.json()));
            setStorage(await request("account/usage").then(r=>r.json()));
            const session:{mail:boolean;user:{email:string;confirmed:boolean}|null}=await request("session").then(r=>r.json());
            if(session.mail&&session.user&&!session.user.confirmed)setUnconfirmed(current=>current??{email:session.user!.email,resent:false});
        }
    }
    const resendConfirmation=()=>run(async()=>{
        await request("account/confirmation","POST",JSON.stringify({}),undefined,"application/json");
        setUnconfirmed(current=>current&&{...current,resent:true});
    });
    // Accept an invite from its notice. The notice then offers to open the project.
    const joinInvite=(invite:PendingInvite)=>run(async()=>{
        const {id}=await (await request("invites/"+invite.id,"POST",JSON.stringify({}),undefined,"application/json")).json();
        await load();
        setInvites(list=>[...list,{...invite,joined:id}]);
    });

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
    const tags=allTags(settings.tags,projects);
    const visible=projects.filter(p=>inView(p,view));
    const rows=arrange(visible,query,sort,asc);
    const targets=rows.filter(p=>selected.includes(p.id));
    const title=filters.find(([key])=>key===view)?.[1]??view.slice(4);
    function navigate(key:string){
        setView(key);setQuery("");select([]);lastSelected.current=undefined;setError("");
        body.current?.scrollTo(0,0);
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
    const download=(group:Project[])=>run(()=>downloadProjects(group));
    const pdf=(p:Project)=>run(()=>{
        setProgress("Compiling "+p.name+"…");
        return compilePdf(p);
    });
    function move(group:Project[],status:Meta["status"]|"leave"|"delete"){
        setError("");
        if(status==="active")return run(()=>update(group,()=>({status})));
        confirm({group,status});
    }
    function confirmMove(){
        if(!confirmation)return;
        const {group,status}=confirmation;
        return run(async()=>{
            if(status==="delete"){
                // Update the list as each deletion succeeds. A partial failure
                // leaves only the remaining projects in the confirmation dialog.
                try{
                    for(const p of group){
                        await request("projects/"+encodeURIComponent(p.id),"DELETE");
                        setItems(items=>items?.filter(item=>item.id!==p.id));
                        select(ids=>ids.filter(id=>id!==p.id));
                        confirm(current=>current&&{...current,group:current.group.filter(item=>item.id!==p.id)});
                    }
                    clearSelection();
                }finally{
                    const usage=await request("account/usage").then(r=>r.json()).catch(()=>undefined);
                    if(usage)setStorage(usage);
                }
            }else if(status==="leave"){
                for(const p of group)await request("sharing/membership","DELETE","{}",p,"application/json");
                clearSelection();
                await load();
            }else await update(group,()=>({status}));
            confirm(undefined);
        });
    }
    function cancelMove(){setError("");confirm(undefined);}
    const toggleStar=(p:Project)=>run(()=>update([p],m=>({starred:!m.starred})));
    const removeTag=(p:Project,tag:string)=>run(()=>update([p],m=>({tags:m.tags.filter(t=>t!==tag)})));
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
    function sortBy(key:SortKey){setAsc(key===sort?!asc:key!=="modified");setSort(key);}
    function chooseRow(id:string,checked:boolean,shift:boolean){
        const a=rows.findIndex(r=>r.id===lastSelected.current),b=rows.findIndex(r=>r.id===id);
        const ids=shift&&a>=0?rows.slice(Math.min(a,b),Math.max(a,b)+1).map(p=>p.id):[id];
        select(checked?[...new Set([...selected,...ids])]:selected.filter(i=>!ids.includes(i)));
        lastSelected.current=id;
    }
    function chooseAll(checked:boolean){lastSelected.current=undefined;select(checked?rows.map(p=>p.id):[]);}
    function clearSelection(){select([]);lastSelected.current=undefined;}
    function search(text:string){setQuery(text);clearSelection();body.current?.scrollTo(0,0);}
    const newOptions=templates.map(([template,text])=>({template,text,action:()=>setForm({type:template,targets:[],shared:view==="shared"})}));
    const profile=()=>setForm({type:"profile",initial:settings.name,targets:[]});
    // On a server the name belongs to the account, which has its own page.
    const account=serverMode?[{text:"Account settings",action:()=>location.assign("/account")},
        ...(settings.admin?[{text:"Manage users",action:()=>location.assign("/admin")}]:[]),
        {text:"Starred projects",action:()=>navigate("star")},
        {text:"Log out",action:()=>run(async()=>{await request("session","DELETE",JSON.stringify({}),undefined,"application/json");location.assign("/login");})}]:
        [{text:"Edit profile",action:profile},{text:"Starred projects",action:()=>navigate("star")},{text:"Refresh projects",action:()=>run(load)}];
    const newTag=()=>setForm({type:"newTag",targets:[]});
    const showHelp=()=>showInfo("Dashboard help");
    const editTag=(name:string)=>setForm({type:"editTag",targets:[],initial:name});
    return {
        loaded:!!items,projects,active,tags,settings,visible,rows,targets,selected,title,
        view,query,sort,asc,busy,error,progress,compact,expanded,expand,body,
        invites,joinInvite,storage,unconfirmed,resendConfirmation,form,setForm,info,showInfo,confirmation,newOptions,account,newTag,editTag,showHelp,
        navigate,search,clearQuery:()=>setQuery(""),sortBy,chooseRow,chooseAll,clearSelection,
        download,pdf,move,confirmMove,cancelMove,toggleStar,removeTag,applyTags,saveForm
    };
}
