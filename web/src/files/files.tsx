import {useState, useRef, useLayoutEffect} from "react";
import {createPortal, flushSync} from "react-dom";
import {createRoot, type Root} from "react-dom/client";
import {EllipsisVertical, FilePlus, FolderClosed, FolderOpened, FolderPlus, Upload} from "../ui/icons";
import {fileIcon} from "./icons";
import {Modal} from "../ui/dialog";

type Project = {files:string[]; folders:string[]; assets:string[]};
const titles = {create:"New file", folder:"New folder", upload:"Upload file", move:"Rename or move", remove:"Delete"};
type Action = keyof typeof titles;
type Operation = {action:Action; item:string};
// An upload can come from a file picker, the clipboard or another project.
export type Change = (action:Action,item:string,path:string,upload?:Blob)=>Promise<void>;
type Props = {
    project:Project;
    open:(index:number)=>void;
    view:(path:string)=>void;
    popup:(anchor:HTMLElement,options:Record<string,()=>void>)=>void;
    change:Change;
    report?:(error:unknown)=>void;
    /** Without write access, as in Overleaf, the tree only opens files. */
    readOnly?:boolean;
};
const dragType="application/x-texium-path";

function FileDialog({operation,change,dismiss}:{operation:Operation;change:Props["change"];dismiss:()=>void}) {
    const {action,item} = operation;
    const prefix = item ? item+"/" : "";
    const [path,setPath] = useState(action==="move"?item:prefix);
    const [error,setError] = useState("");
    const [pending,setPending] = useState(false);
    const dialog = useRef<HTMLDialogElement>(null);
    const picker = useRef<HTMLInputElement>(null);
    const field = useRef<HTMLInputElement>(null);
    useLayoutEffect(()=>{
        if(action==="remove") dialog.current!.querySelector<HTMLButtonElement>("#fileCancel")!.focus();
        else if(action==="upload") picker.current!.focus();
        else {
            field.current!.focus();
            field.current!.setSelectionRange(path.lastIndexOf("/")+1,path.length);
        }
    },[]);
    const note = {
        create:"Create a UTF-8 source file (.tex, .bib, .sty or .cls).",
        folder:"Enter a folder name or a path inside an existing folder.",
        upload:"Sources, PNG, JPG, GIF, PDF, SVG, EPS or CSV up to 2 MiB.",
        move:"Enter the new path from the project root. Update references in your document manually.",
        remove:"Permanently delete “"+item+"”? This cannot be undone."
    };
    return <Modal id="fileDialog" title={titles[action]} closeLabel="Close file dialog"
        dialogRef={dialog} dismiss={dismiss} pending={pending}>
        <form id="fileForm" onSubmit={async event=>{
            event.preventDefault();
            if(pending) return;
            setPending(true);
            try {
                const upload = picker.current?.files?.[0];
                if(upload && upload.size>2**21) throw Error("Files must be 2 MiB or smaller.");
                await change(action,item,path,upload);
                dialog.current?.close();
            } catch(e) {setError(e instanceof Error? e.message:String(e));}
            finally {setPending(false);}
        }}>
            <p id="fileNote">{note[action]}</p>
            {action==="upload" && <input id="fileUpload" type="file" ref={picker} aria-label="Choose file"
                required accept=".tex,.bib,.sty,.cls,.png,.jpg,.jpeg,.gif,.pdf,.eps,.svg,.csv"
                onChange={e=>setPath(prefix+(e.target.files?.[0]?.name??""))}/>}
            {action!=="remove" && <label id="pathLabel">Project path
                <input id="filePath" ref={field} required value={path} onChange={e=>setPath(e.target.value)}
                    autoComplete="off" spellCheck={false} placeholder={action==="folder"?"chapters":"chapters/results.tex"}/>
            </label>}
            <div id="fileError" role="alert">{error}</div>
            <footer>
                <button id="fileCancel" type="button" disabled={pending} onClick={()=>dialog.current?.close()}>Cancel</button>
                <button id="fileSubmit" className={action==="remove"?"danger":""} disabled={pending}>
                    {pending?"Working…":({create:"Create",folder:"Create",upload:"Upload",move:"Apply",remove:"Delete"})[action]}
                </button>
            </footer>
        </form>
    </Modal>;
}

// Opening a file from elsewhere moves the selection back to it.
let resetPicked=()=>{};
export const clearPicked=()=>resetPicked();

function FileTree({project,open,view,popup,change,report,readOnly}:Props) {
    const [operation,setOperation]=useState<Operation|null>(null);
    const [target,setTarget]=useState<string|null>(null);
    // A folder or asset can be selected without opening it. Only the selected item shows its menu button.
    const [picked,setPicked]=useState<string|null>(null);
    useLayoutEffect(()=>{resetPicked=()=>setPicked(null);},[]);
    // Move a dragged project item into a folder, or upload files dropped from the system.
    async function drop(event:React.DragEvent,folder:string){
        event.preventDefault();
        event.stopPropagation();
        setTarget(null);
        const prefix=folder?folder+"/":"";
        try{
            const item=event.dataTransfer.getData(dragType);
            if(item){
                const destination=prefix+item.slice(item.lastIndexOf("/")+1);
                if(destination!==item&&item!==folder&&!folder.startsWith(item+"/"))await change("move",item,destination);
                return;
            }
            for(const file of Array.from(event.dataTransfer.files)){
                if(file.size>2**21)throw Error(file.name+" is larger than 2 MiB.");
                await change("upload","",prefix+file.name,file);
            }
        }catch(error){report?.(error);}
    }
    const dropZone=(folder:string)=>readOnly?{}:({
        onDragOver:(event:React.DragEvent)=>{
            const types=event.dataTransfer.types;
            if(!types.includes(dragType)&&!types.includes("Files"))return;
            event.preventDefault();
            event.stopPropagation();
            event.dataTransfer.dropEffect=types.includes(dragType)?"move":"copy";
            setTarget(folder);
        },
        onDragLeave:(event:React.DragEvent)=>{
            if(!event.currentTarget.contains(event.relatedTarget as Node))setTarget(current=>current===folder?null:current);
        },
        onDrop:(event:React.DragEvent)=>drop(event,folder)
    });
    const draggable=(item:string)=>readOnly?{}:({
        draggable:true,
        onDragStart:(event:React.DragEvent)=>{
            event.dataTransfer.setData(dragType,item);
            event.dataTransfer.effectAllowed="move";
        },
        onDragEnd:()=>setTarget(null)
    });
    const start=(action:Action,item:string)=>()=>setOperation({action,item});
    const add=(item:string)=>({"New file":start("create",item),"New folder":start("folder",item),"Upload file":start("upload",item)});
    const options=(item:string,folder=false)=>({
        ...(folder?add(item):{}),"Rename or move":start("move",item),"Delete":start("remove",item)
    });
    function more(item:string,folder=false){
        if(readOnly)return null;
        return <button className="fileMore" title={"Actions for "+item} onClick={e=>{
            e.preventDefault();
            popup(e.currentTarget,options(item,folder));
        }}><EllipsisVertical/></button>;
    }
    const context=(item:string,folder=false)=>(event:React.MouseEvent<HTMLElement>)=>{
        event.preventDefault();
        event.stopPropagation();
        setPicked(item);
        if(!readOnly)popup(event.currentTarget,options(item,folder));
    };
    const children = new Map<string,string[]>();
    const indexes = new Map(project.files.map((path,i)=>[path,i]));
    const folders = new Set(project.folders);
    for(const item of [project.files[0],...project.folders,...project.files.slice(1),...project.assets]){
        const parent = item.slice(0,Math.max(0,item.lastIndexOf("/")));
        if(!children.has(parent)) children.set(parent,[]);
        children.get(parent)!.push(item);
    }
    function rows(parent:string):React.ReactNode {
        return children.get(parent)?.map(item=>{
            const name=item.slice(item.lastIndexOf("/")+1);
            if(folders.has(item)) return <details key={item} open {...dropZone(item)} className={target===item?"dropTarget":undefined}>
                <summary title={item} className={picked===item?"picked":undefined} {...draggable(item)}
                    onClick={()=>setPicked(item)} onContextMenu={context(item,true)}>
                    <FolderClosed className="folderClosed"/><FolderOpened className="folderOpened"/><span>{name}</span>{more(item,true)}</summary>
                <div className="folderList">{rows(item)}</div>
            </details>;
            const index=indexes.get(item);
            const Icon=fileIcon(item);
            return <div className={"fileRow"+(picked===item?" picked":"")} key={item} {...(index===0?{}:{...draggable(item),onContextMenu:context(item)})}>
                <button data-index={index} title={item} onClick={()=>{
                    if(index===undefined){setPicked(item);view(item);}
                    else open(index);
                }}>
                    <Icon/><span>{name}</span>
                </button>
                {index!==0 && more(item)}
            </div>;
        });
    }
    return <>
        {!readOnly&&createPortal(<>
            <button title="New file" onClick={start("create","")}><FilePlus/></button>
            <button title="New folder" onClick={start("folder","")}><FolderPlus/></button>
            <button title="Upload file" onClick={start("upload","")}><Upload/></button>
        </>,document.getElementById("addSlot")!)}
        <div className={"fileDrop"+(target===""?" dropTarget":"")+(picked!==null?" hasPicked":"")} {...dropZone("")}>{rows("")}</div>
        {operation && createPortal(<FileDialog operation={operation} change={change} dismiss={()=>setOperation(null)}/>,document.body)}
    </>;
}

let root:Root;
export function renderFiles(props:Props){
    root ??= createRoot(document.getElementById("tree")!);
    flushSync(()=>root.render(<FileTree {...props}/>));
}
