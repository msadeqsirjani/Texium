// Only roles that can change files restore and label versions, as in Overleaf.
import {permissions,visitor} from "../controller/permissions";
import {colorFor} from "../ui/user-color";
import {Select} from "../ui/select";
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {createRoot} from "react-dom/client";
import {AlignEnd,AlignSpaceEven,AlignStart,ArrowLeft,Bookmark,Download,EllipsisVertical,FolderOpened,Undo2,X} from "../ui/icons";
import {fileIcon} from "../files/icons";
import {clock, day, longDate} from "./dates";
import {Document, documentLines} from "./document";
import {selectionState, versions, viewRange, type Entry, type Range, type Version} from "./versions";

export type HistoryData = {
    project:string;
    paths:string[];
    active:number;
    current:(file:number)=>string|undefined;
    dirty:(file:number)=>boolean;
    timeline:()=>Promise<Entry[]>;
    read:(file:number,id:number)=>Promise<string>;
    labels:(file:number)=>Promise<Record<number,string>>;
    label:(file:number,id:number,value:string)=>Promise<void>;
    restore:(file:number,text:string)=>Promise<void>;
};

function FileTree({paths,file,edited,select}:{paths:string[];file:number;edited:Set<number>;select:(index:number)=>void}){
    const folders = new Set<string>();
    for (const path of paths) path.split("/").slice(0,-1).forEach((_,i,parts)=>folders.add(parts.slice(0,i+1).join("/")));
    const rows = [...[...folders].map(path=>({path,folder:true})), ...paths.map(path=>({path,folder:false}))]
        .sort((a,b)=>a.path.localeCompare(b.path));
    return <div className="historyFileList">{rows.map(({path,folder})=>{
        const depth = path.split("/").length - 1, name = path.slice(path.lastIndexOf("/") + 1);
        const style = {paddingLeft: 8 + depth * 16};
        if (folder) return <div className="historyFolder" key={"/" + path} style={style}><FolderOpened/><span>{name}</span></div>;
        const index = paths.indexOf(path), Icon = fileIcon(path);
        return <button key={path} title={path} aria-current={index === file} style={style} onClick={()=>select(index)}>
            <Icon/><span>{name}</span>{edited.has(index) && <b className="historyBadge">edited</b>}
        </button>;
    })}</div>;
}

const keyOf = (file:number,id:number) => file + ":" + id;

function VersionHistory({data,dismiss}:{data:HistoryData;dismiss:()=>void}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [timeline,setTimeline] = useState<Entry[]>();
    const [labels,setLabels] = useState<Record<string,string>>({});
    const [labelsOnly,setLabelsOnly] = useState(false);
    const [range,setRange] = useState<Range>({from:0,to:0,comparing:false});
    const [file,setFile] = useState(data.active);
    const [texts,setTexts] = useState<Record<string,string>>({});
    const [error,setError] = useState("");
    const [menu,setMenu] = useState<string>();
    const [labelling,setLabelling] = useState<Version>();
    const [name,setName] = useState("");
    const [busy,setBusy] = useState(false);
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
    useEffect(()=>{
        data.timeline().then(async entries=>{
            setTimeline(entries);
            const files = [...new Set(entries.map(entry=>entry.file))];
            const found = await Promise.all(files.map(index=>data.labels(index)));
            const all:Record<string,string> = {};
            files.forEach((index,i)=>{for (const [id,text] of Object.entries(found[i])) all[keyOf(index,Number(id))]=text;});
            setLabels(all);
        }).catch(e=>setError(e.message));
    },[]);
    const list = useMemo(()=>timeline ? versions(timeline) : [],[timeline]);
    const version:Version|undefined = list[range.to];
    // The version's own file shows its changes; other files show their state at that moment.
    const view = useMemo(()=>{
        if (!timeline) return undefined;
        if (!version) return {file, after:0, before:undefined};
        return viewRange(timeline, list, range, file);
    },[timeline, list, range, file]);
    const edited = useMemo(()=>new Set(list.slice(range.to, range.from + 1).flatMap(v=>v.time ? [v.file] : [])),[list, range]);
    useEffect(()=>{
        if (!view) return;
        let active = true;
        for (const id of [view.after, view.before]) {
            if (id === undefined || texts[keyOf(view.file,id)] !== undefined) continue;
            data.read(view.file,id).then(value=>{
                if (active) setTexts(old=>({...old,[keyOf(view.file,id)]:value.replace(/\r\n?/g,"\n")}));
            }).catch(e=>{if(active) setError(e.message);});
        }
        return ()=>{active=false;};
    },[view?.file, view?.after, view?.before]);
    useEffect(()=>{
        if (!menu) return;
        const close=(event:Event)=>{if(!(event.target as Element).closest?.(".versionMenu"))setMenu(undefined);};
        document.addEventListener("pointerdown",close);
        return ()=>document.removeEventListener("pointerdown",close);
    },[menu]);
    const after = view ? texts[keyOf(view.file,view.after)] : undefined;
    const before = view?.before === undefined ? undefined : texts[keyOf(view.file,view.before)];
    const ready = after !== undefined && (view?.before === undefined || before !== undefined);
    const saved = view ? texts[keyOf(view.file,0)] : undefined;
    const current = view ? data.current(view.file) ?? saved : undefined;
    const matches = ready && after === current;
    const highlighted = useMemo(()=>ready ? documentLines(before, after!) : undefined,[ready, before, after]);
    const dirty = view ? data.dirty(view.file) : false;
    const restoreDisabled = busy || dirty || !ready || matches || !!error;
    const versionName = (v:Version) => v.time ? longDate(v.time) + ", " + clock(v.time) : "Oldest kept version";
    const toolbarTime = (v:Version) => v.time ? longDate(v.time) + " · " + clock(v.time) : "Oldest kept version";
    const pathName = (index:number) => data.paths[index] ?? "";
    function choose(v:Version){
        const index = list.indexOf(v);
        setRange({from:index, to:index, comparing:false});setFile(v.file);setError("");
    }
    function compare(from:number, to:number){
        setRange({from, to, comparing:true});setMenu(undefined);setError("");
        // Show a file that changed in the range, and stay on the current one if it did.
        const files = list.slice(to, from + 1).filter(v=>v.time).map(v=>v.file);
        if (files.length && !files.includes(file)) setFile(files[0]);
    }
    function download(){
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([after ?? ""],{type:"text/plain"}));
        link.download = pathName(view!.file).split("/").pop()!;
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    }
    async function restore(){
        setBusy(true);
        try{await data.restore(view!.file, after!);dialog.current?.close();}
        catch(e){setError(e instanceof Error?e.message:String(e));}
        finally{setBusy(false);}
    }
    async function saveLabel(v:Version, value:string){
        setBusy(true);setError("");
        try{
            await data.label(v.file, v.id!, value);
            const next = {...labels};
            if (value) next[v.key] = value; else delete next[v.key];
            setLabels(next);setLabelling(undefined);
        }catch(e){setError(e instanceof Error?e.message:String(e));}
        finally{setBusy(false);}
    }
    // Read the saved file once so restore can tell whether a version matches it.
    useEffect(()=>{
        if (view && data.current(view.file) === undefined && saved === undefined)
            data.read(view.file,0).then(value=>setTexts(old=>({...old,[keyOf(view.file,0)]:value.replace(/\r\n?/g,"\n")}))).catch(()=>{});
    },[view?.file]);
    const shown = labelsOnly ? list.filter(v=>labels[v.key]) : list;
    let previousDay = "";
    return <dialog id="history" ref={dialog} onClose={dismiss} aria-label="Version history">
        <aside className="historyFiles">
            <div className="historyPanelHeader">
                <button className="dialogClose" disabled={busy} onClick={()=>dialog.current?.close()}><ArrowLeft/>Back to editor</button>
            </div>
            <h2 className="historyPanelTitle">File tree</h2>
            <FileTree paths={data.paths} file={file} edited={edited} select={setFile}/>
        </aside>
        <div className="historyMobile">
            <button className="historyBack" aria-label="Back to editor" disabled={busy} onClick={()=>dialog.current?.close()}><ArrowLeft/></button>
            <Select aria-label="History file" value={file} onChange={event=>setFile(Number(event.target.value))}>
                {data.paths.map((path,i)=><option key={path} value={i}>{path}</option>)}
            </Select>
        </div>
        <section className="historyCenter">
            <div className="historyToolbar">
                <div className="historyDatetime">{!timeline ? "Loading history…" : range.comparing ?
                    <>Comparing from <time>{toolbarTime(list[range.from])}</time> to <time>{toolbarTime(version!)}</time></> : version ?
                    <>Viewing <time>{toolbarTime(version)}</time></> :
                    <>Viewing <time>Current version</time></>}</div>
                <div className="historyFileInfo">{highlighted && <>{highlighted.count} change{highlighted.count === 1 ? "" : "s"} in <strong>{pathName(file).split("/").pop()}</strong></>}</div>
                <button id="restore" hidden={range.comparing||!permissions.write} disabled={restoreDisabled} title={dirty?"Wait for your edits to save before restoring a version.":matches?"This version matches the editor.":undefined}
                    onClick={restore}>Restore this version</button>
            </div>
            {error && <p role="alert" className="versionNote">{error}</p>}
            {dirty && <p className="versionNote">Wait for your edits to save before restoring a version.</p>}
            {matches && !range.comparing && version && version.key !== list[0]?.key && <p className="versionNote">This version matches the editor.</p>}
            {highlighted ? <Document key={range.from + ":" + range.to + ":" + file} {...highlighted}/> : !error && <p className="versionNote">Loading version…</p>}
        </section>
        <aside className="historyRail changeList" aria-label="Project history and labels">
            <fieldset className="historySwitch">
                <legend>Show all history or labelled versions only</legend>
                <button type="button" aria-pressed={!labelsOnly} onClick={()=>setLabelsOnly(false)}>All history</button>
                <button type="button" aria-pressed={labelsOnly} onClick={()=>setLabelsOnly(true)}>Labels</button>
            </fieldset>
            <div className="timeline">
                {timeline && !shown.length && <p className="versionNote">{labelsOnly?"No labelled versions.":"No saved versions yet. Save a change to start the project history."}</p>}
                {shown.map(v=>{
                    const heading = v.time ? day(v.time) : "Earlier";
                    const showDay = heading !== previousDay;
                    previousDay = heading;
                    const index = list.indexOf(v), position = selectionState(range, index);
                    const isSelected = position === "selected";
                    return <div key={v.key}>
                        {showDay && <h3 className="historyDay"><time>{heading}</time></h3>}
                        <div className="revision" data-selected={isSelected} data-position={position}>
                            <button className="revisionPick" aria-pressed={isSelected} disabled={busy} onClick={()=>choose(v)}>
                                <span className="revisionTime">{versionName(v)}</span>
                                {labels[v.key] && <span className="historyLabel"><Bookmark/>{labels[v.key]}</span>}
                                <span className="revisionChange"><span>{v.time ? "Edited" : "Saved"}</span> {v.path}</span>
                                <Authors version={v}/>
                            </button>
                            {labels[v.key] && <button className="removeLabel" title={"Delete label "+labels[v.key]}
                                disabled={busy} onClick={()=>saveLabel(v,"")}><X/></button>}
                            <div className="versionMenu">
                                {position === "aboveSelected" && <button title="Compare up to this version" onClick={()=>compare(range.from,index)}><AlignStart/></button>}
                                {position === "belowSelected" && <button title="Compare from this version" onClick={()=>compare(index,range.to)}><AlignEnd/></button>}
                                {position === "withinSelected" && <button title="Compare" aria-haspopup="menu" aria-expanded={menu==="compare:"+v.key}
                                    onClick={()=>setMenu(menu==="compare:"+v.key?undefined:"compare:"+v.key)}><AlignSpaceEven/></button>}
                                {menu==="compare:"+v.key && <div className="versionActions" role="menu">
                                    <button role="menuitem" onClick={()=>compare(range.from,index)}><AlignStart/>Compare up to this version</button>
                                    <button role="menuitem" onClick={()=>compare(index,range.to)}><AlignEnd/>Compare from this version</button>
                                </div>}
                                <button title="More actions" aria-haspopup="menu" aria-expanded={menu===v.key}
                                    onClick={()=>{choose(v);setMenu(menu===v.key?undefined:v.key);}}><EllipsisVertical/></button>
                                {menu===v.key && <div className="versionActions" role="menu">
                                    {v.id !== undefined && permissions.write && <button role="menuitem" onClick={()=>{setMenu(undefined);setName(labels[v.key]??"");setLabelling(v);}}><Bookmark/>Label this version</button>}
                                    <button role="menuitem" disabled={!ready} onClick={()=>{setMenu(undefined);download();}}><Download/>Download this version</button>
                                    {permissions.write && <button role="menuitem" disabled={restoreDisabled} onClick={()=>{setMenu(undefined);void restore();}}><Undo2/>Restore this version</button>}
                                </div>}
                            </div>
                        </div>
                    </div>;
                })}
            </div>
        </aside>
        {labelling && <div className="historyModal" role="dialog" aria-label="Add label">
            <form className="labelEdit" onKeyDown={event=>{if(event.key==="Escape"){event.preventDefault();event.stopPropagation();setLabelling(undefined);}}}
                onSubmit={event=>{event.preventDefault();if(name.trim())void saveLabel(labelling,name.trim());}}>
                <h3>Add label</h3>
                <p>Label {versionName(labelling)} of {labelling.path}.</p>
                <input aria-label="Version label" placeholder="New label name" autoFocus maxLength={80} value={name}
                    onChange={event=>setName(event.target.value)}/>
                <footer>
                    <button type="button" onClick={()=>setLabelling(undefined)}>Cancel</button>
                    <button type="submit" disabled={busy||!name.trim()}>Add label</button>
                </footer>
            </form>
        </div>}
    </dialog>;
}

// Who saved a version, as in Overleaf's change list. Local projects have one author.
function Authors({version}:{version:Version}){
    const authors=version.authors??[];
    if(visitor.id===undefined)return <span className="revisionUser"><i style={{background:colorFor(0,0)}}/>You</span>;
    if(!authors.length)return <span className="revisionUser"><i style={{background:colorFor(undefined,visitor.id)}}/>Anonymous</span>;
    return <>{authors.map(author=><span key={author.id} className="revisionUser">
        <i style={{background:colorFor(author.id,visitor.id)}}/>{author.id===visitor.id?"You":author.name}</span>)}</>;
}

export function showHistory(data:HistoryData) {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    root.render(<VersionHistory data={data} dismiss={()=>{root.unmount();host.remove();}}/>);
}
