import {Select} from "../ui/select";
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {createRoot} from "react-dom/client";
import {ArrowLeft,ChevronDown,ChevronUp,EllipsisVertical,FileOutline,Folder,Tag,X} from "../ui/icons";
import {diffWordsWithSpace} from "diff";

type Props = {
    path:string;
    project:string;
    paths:string[];
    select:(index:number)=>Promise<Props>;
    labels:()=>Promise<Record<number,string>>;
    label:(id:number,value:string)=>Promise<void>;
    current:string;
    dirty:boolean;
    live:boolean;
    list:()=>Promise<number[]>;
    read:(id:number)=>Promise<string>;
    restore:(text:string)=>void;
    undo?:()=>void;
    redo?:()=>void;
};

// Each snapshot holds the source from before a save. A version therefore shows
// the source after that save: the next newer snapshot, or the saved file.
type Version = {key:string;time?:number;id?:number;after:number;before?:number};

const months = ["January","February","March","April","May","June","July","August","September","October","November","December"];
function ordinal(day:number){
    const tens = day % 100, last = day % 10;
    return day + (tens > 10 && tens < 14 ? "th" : last === 1 ? "st" : last === 2 ? "nd" : last === 3 ? "rd" : "th");
}
function clock(time:number){
    const date = new Date(time), hours = date.getHours();
    return (hours % 12 || 12) + ":" + String(date.getMinutes()).padStart(2,"0") + " " + (hours < 12 ? "am" : "pm");
}
const longDate = (time:number) => ordinal(new Date(time).getDate()) + " " + months[new Date(time).getMonth()];
function day(time:number){
    const start = new Date(); start.setHours(0,0,0,0);
    const value = new Date(time); value.setHours(0,0,0,0);
    const days = Math.round((start.getTime() - value.getTime()) / 86400000);
    return days === 0 ? "Today" : days === 1 ? "Yesterday" : longDate(time) + (value.getFullYear() !== start.getFullYear() ? " " + value.getFullYear() : "");
}

type Line = {number?:number;parts:Array<{text:string;kind?:"added"|"removed";change?:number}>};
function documentLines(before:string|undefined, after:string){
    const changes = before === undefined || before === after ? [{value:after}] :
        before.length + after.length > 400000 ? undefined : diffWordsWithSpace(before, after);
    const lines:Line[] = [{number:1,parts:[]}];
    let number = 1, count = 0;
    for (const part of changes ?? [{value:after}]) {
        const kind = "added" in part && part.added ? "added" : "removed" in part && part.removed ? "removed" : undefined;
        const change = kind ? count++ : undefined;
        part.value.split("\n").forEach((text, index) => {
            if (index) lines.push(kind === "removed" ? {parts:[]} : {number:++number, parts:[]});
            if (text) lines.at(-1)!.parts.push({text, kind, change});
        });
    }
    return {lines, count, large:!changes};
}

function Document({lines,count,large}:ReturnType<typeof documentLines>){
    const view = useRef<HTMLDivElement>(null);
    const [current,setCurrent] = useState(-1);
    function move(step:number){
        const next = Math.max(0, Math.min(count - 1, current + step));
        setCurrent(next);
        view.current?.querySelector('[data-change="'+next+'"]')?.scrollIntoView({block:"center"});
    }
    return <>
        <div className="historyDocument" ref={view}>
            {large && <p className="versionNote">This version is too large to highlight changes.</p>}
            {lines.map((line,i)=><div className={"historyLine"+(line.number?"":" removedLine")} key={i}>
                <span className="historyLineNumber">{line.number ?? ""}</span>
                <code>{line.parts.length ? line.parts.map((part,j)=>part.kind === "added" ?
                    <ins key={j} className="added" data-change={part.change}>{part.text}</ins> : part.kind === "removed" ?
                    <del key={j} className="removed" data-change={part.change}>{part.text}</del> : <span key={j}>{part.text}</span>) : " "}</code>
            </div>)}
        </div>
        {count > 0 && <div className="historyNavigation" role="group" aria-label="Changes">
            <button title="Previous change" disabled={current <= 0} onClick={()=>move(-1)}><ChevronUp/></button>
            <span>{current < 0 ? count + " change" + (count === 1 ? "" : "s") : (current + 1) + " of " + count}</span>
            <button title="Next change" disabled={current >= count - 1} onClick={()=>move(1)}><ChevronDown/></button>
        </div>}
    </>;
}

function FileTree({data,busy,select,edited}:{data:Props;busy:boolean;select:(index:number)=>void;edited:boolean}){
    const folders = new Set<string>();
    for (const path of data.paths) path.split("/").slice(0,-1).forEach((_,i,parts)=>folders.add(parts.slice(0,i+1).join("/")));
    const rows = [...[...folders].map(path=>({path,folder:true})), ...data.paths.map(path=>({path,folder:false}))]
        .sort((a,b)=>a.path.localeCompare(b.path));
    return <div className="historyFileList">{rows.map(({path,folder})=>{
        const depth = path.split("/").length - 1, name = path.slice(path.lastIndexOf("/") + 1);
        const style = {paddingLeft: 8 + depth * 16};
        if (folder) return <div className="historyFolder" key={"/" + path} style={style}><Folder/><span>{name}</span></div>;
        const index = data.paths.indexOf(path);
        return <button key={path} disabled={busy} title={path} aria-current={path === data.path} style={style} onClick={()=>select(index)}>
            <FileOutline/><span>{name}</span>{path === data.path && edited && <b className="historyBadge">edited</b>}
        </button>;
    })}</div>;
}

function VersionHistory({data:initial,dismiss}:{data:Props;dismiss:()=>void}) {
    const dialog=useRef<HTMLDialogElement>(null);
    const [data,setData]=useState(initial);
    const [busy,setBusy]=useState(false);
    const [failure,setFailure]=useState("");
    const [edited,setEdited]=useState(false);
    // History stays below the editor header, which remains usable, so the dialog is not modal.
    useLayoutEffect(()=>{
        dialog.current!.show();
        const escape=(event:globalThis.KeyboardEvent)=>{
            if(event.key!=="Escape"||event.defaultPrevented||document.querySelector("dialog[open]:modal,#popup"))return;
            if(!dialog.current?.querySelector(".historyModal"))dialog.current?.close();
        };
        document.addEventListener("keydown",escape);
        return ()=>document.removeEventListener("keydown",escape);
    },[]);
    async function select(index:number){
        if(data.paths[index]===data.path||busy)return;
        setBusy(true);setFailure("");
        try{setData(await data.select(index));}
        catch(e){setFailure(e instanceof Error?e.message:String(e));}
        finally{setBusy(false);}
    }
    return <dialog id="history" ref={dialog} onClose={dismiss} aria-label="Version history"
        onCancel={event=>{if(busy)event.preventDefault();}}>
        <aside className="historyFiles">
            <div className="historyPanelHeader">
                <button className="dialogClose" disabled={busy} onClick={()=>dialog.current?.close()}><ArrowLeft/>Back to editor</button>
            </div>
            <h2 className="historyPanelTitle">File tree</h2>
            <FileTree data={data} busy={busy} select={select} edited={edited}/>
        </aside>
        <div className="historyMobile">
            <button className="historyBack" aria-label="Back to editor" disabled={busy} onClick={()=>dialog.current?.close()}><ArrowLeft/></button>
            <Select aria-label="History file" value={data.paths.indexOf(data.path)} disabled={busy}
                onChange={event=>select(Number(event.target.value))}>
                {data.paths.map((path,i)=><option key={path} value={i}>{path}</option>)}
            </Select>
        </div>
        <Revision key={data.path} data={data} busy={busy} failure={failure} changed={setEdited} close={()=>dialog.current?.close()}/>
    </dialog>;
}

function Revision({data,busy,failure,changed,close}:{data:Props;busy:boolean;failure:string;changed:(edited:boolean)=>void;close:()=>void}){
    const [labels,setLabels]=useState<Record<number,string>>({});
    const [labelsOnly,setLabelsOnly]=useState(false);
    const [ids,setIds]=useState<number[]>();
    const [selected,setSelected]=useState<string>();
    const [texts,setTexts]=useState<Record<number,string>>({});
    const [error,setError]=useState("");
    const [menu,setMenu]=useState<string>();
    const [labelling,setLabelling]=useState<Version>();
    const [name,setName]=useState("");
    const [saving,setSaving]=useState(false);
    useEffect(()=>{
        let active=true;
        Promise.all([data.list(),data.labels()]).then(([items,names])=>{
            if(!active) return;
            setLabels(names);setIds(items);
        }).catch(e=>{if(active) setError(e.message);});
        return ()=>{active=false;};
    },[data]);
    const versions = useMemo<Version[]>(()=>{
        if (!ids) return [];
        const list:Version[] = ids.map((id,i)=>({key:String(id),time:id,id,after:i ? ids[i-1] : 0,before:id}));
        list.push({key:ids.length ? "oldest" : "current",after:ids.length ? ids[ids.length-1] : 0});
        return list;
    },[ids]);
    const version = versions.find(v=>v.key===selected) ?? versions[0];
    useEffect(()=>{
        if (!version) return;
        let active=true;
        for (const id of [version.after, version.before]) {
            if (id === undefined || texts[id] !== undefined) continue;
            data.read(id).then(value=>{
                if(active) setTexts(old=>({...old,[id]:value.replace(/\r\n?/g,"\n")}));
            }).catch(e=>{if(active) setError(e.message);});
        }
        return ()=>{active=false;};
    },[version?.key]);
    useEffect(()=>{
        if (!menu) return;
        const close=(event:Event)=>{if(!(event.target as Element).closest?.(".versionMenu"))setMenu(undefined);};
        document.addEventListener("pointerdown",close);
        return ()=>document.removeEventListener("pointerdown",close);
    },[menu]);
    const after = version ? texts[version.after] : undefined;
    const before = version?.before === undefined ? undefined : texts[version.before];
    const ready = after !== undefined && (version?.before === undefined || before !== undefined);
    const matches = ready && after === data.current;
    const highlighted = useMemo(()=>ready ? documentLines(before, after!) : undefined,[ready, before, after]);
    useEffect(()=>changed(!!highlighted && highlighted.count > 0),[highlighted]);
    const versionName = (v:Version) => v.key === "current" ? "Current version" : "Oldest kept version";
    const shown = labelsOnly ? versions.filter(v=>v.id !== undefined && labels[v.id]) : versions;
    const title = (v:Version) => v.time ? longDate(v.time) + " · " + clock(v.time) : "the oldest kept version";
    function download(v:Version){
        const text = texts[v.after];
        const link=document.createElement("a");
        link.href=URL.createObjectURL(new Blob([text ?? data.current],{type:"text/plain"}));
        link.download=data.path.split("/").pop()!;
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    }
    function restore(){
        try{data.restore(after!);close();}
        catch(e){setError(e instanceof Error?e.message:String(e));}
    }
    async function saveLabel(v:Version, value:string){
        setSaving(true);setError("");
        try{
            await data.label(v.id!, value);
            const next={...labels};
            if(value) next[v.id!]=value; else delete next[v.id!];
            setLabels(next);setLabelling(undefined);
        }catch(e){setError(e instanceof Error?e.message:String(e));}
        finally{setSaving(false);}
    }
    const restoreDisabled = busy || data.dirty || !ready || matches || !!error;
    let previousDay = "";
    return <>
        <section className="historyCenter">
            <div className="historyToolbar">
                <div className="historyDatetime">{version ? <>Viewing <time>{version.time ? longDate(version.time) + " · " + clock(version.time) : versionName(version)}</time></> : "Loading history…"}</div>
                <div className="historyFileInfo">{highlighted && <>{highlighted.count} change{highlighted.count === 1 ? "" : "s"} in <strong>{data.path.split("/").pop()}</strong></>}</div>
                <button id="restore" disabled={restoreDisabled} title={data.dirty?"Save your edits before restoring a version.":matches?"This version matches the editor.":undefined}
                    onClick={restore}>Restore this version</button>
            </div>
            {(failure||error) && <p role="alert" className="versionNote">{failure||error}</p>}
            {data.dirty && <p className="versionNote">Save your edits before restoring a version.</p>}
            {matches && version && version.key !== versions[0]?.key && <p className="versionNote">This version matches the editor.</p>}
            {highlighted ? <Document key={version!.key} {...highlighted}/> :
                !error && <p className="versionNote">Loading version…</p>}
        </section>
        <aside className="historyRail changeList" aria-label="Project history and labels">
            <fieldset className="historySwitch">
                <legend>Show all history or labelled versions only</legend>
                <button type="button" aria-pressed={!labelsOnly} onClick={()=>setLabelsOnly(false)}>All history</button>
                <button type="button" aria-pressed={labelsOnly} onClick={()=>setLabelsOnly(true)}>Labels</button>
            </fieldset>
            <div className="timeline">
                {ids && !shown.length && <p className="versionNote">{labelsOnly?"No labelled versions for this file.":"No versions yet."}</p>}
                {shown.map(v=>{
                    const heading = v.time ? day(v.time) : "Earlier";
                    const showDay = heading !== previousDay;
                    previousDay = heading;
                    const isSelected = v.key === version?.key;
                    return <div key={v.key}>
                        {showDay && <h3 className="historyDay"><time>{heading}</time></h3>}
                        <div className="revision" data-selected={isSelected}>
                            <button className="revisionPick" aria-pressed={isSelected} disabled={saving}
                                onClick={()=>{setSelected(v.key);setError("");}}>
                                <span className="revisionTime">{v.time ? longDate(v.time) + ", " + clock(v.time) : versionName(v)}</span>
                                {v.id !== undefined && labels[v.id] && <span className="historyLabel"><Tag/>{labels[v.id]}</span>}
                                <span className="revisionChange"><span>{v.time ? "Edited" : "Saved"}</span> {data.path}</span>
                                <span className="revisionUser"><i/>You</span>
                            </button>
                            {v.id !== undefined && labels[v.id] && <button className="removeLabel" title={"Delete label "+labels[v.id]}
                                disabled={saving} onClick={()=>saveLabel(v,"")}><X/></button>}
                            <div className="versionMenu">
                                <button title="More actions" aria-haspopup="menu" aria-expanded={menu===v.key}
                                    onClick={()=>{setSelected(v.key);setMenu(menu===v.key?undefined:v.key);}}><EllipsisVertical/></button>
                                {menu===v.key && <div className="versionActions" role="menu">
                                    {v.id !== undefined && <button role="menuitem" onClick={()=>{setMenu(undefined);setName(labels[v.id!]??"");setLabelling(v);}}>Label this version</button>}
                                    <button role="menuitem" disabled={texts[v.after]===undefined} onClick={()=>{setMenu(undefined);download(v);}}>Download this version</button>
                                    <button role="menuitem" disabled={restoreDisabled || v.key !== version?.key} onClick={()=>{setMenu(undefined);restore();}}>Restore this version</button>
                                </div>}
                            </div>
                        </div>
                    </div>;
                })}
            </div>
        </aside>
        {labelling && <div className="historyModal" role="dialog" aria-label="Add label">
            <form className="labelEdit" onKeyDown={event=>{if(event.key==="Escape"){event.preventDefault();event.stopPropagation();setLabelling(undefined);}}} onSubmit={event=>{event.preventDefault();if(name.trim())void saveLabel(labelling,name.trim());}}>
                <h3>Add label</h3>
                <p>Label {title(labelling)}.</p>
                <input aria-label="Version label" placeholder="New label name" autoFocus maxLength={80} value={name}
                    onChange={event=>setName(event.target.value)}/>
                <footer>
                    <button type="button" onClick={()=>setLabelling(undefined)}>Cancel</button>
                    <button type="submit" disabled={saving||!name.trim()}>Add label</button>
                </footer>
            </form>
        </div>}
    </>;
}

export function showHistory(data:Props) {
    const host=document.createElement("div");
    document.body.append(host);
    const root=createRoot(host);
    root.render(<VersionHistory data={data} dismiss={()=>{root.unmount();host.remove();}}/>);
}
