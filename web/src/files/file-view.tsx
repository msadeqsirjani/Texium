// Adapted from Overleaf (file-view.tsx, file-view-header.tsx, file-view-pdf.tsx, file-view-text.tsx).
// Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import {useEffect,useRef,useState} from "react";
import {createRoot,type Root} from "react-dom/client";
import {getDocument} from "pdfjs-dist";
import {Download} from "../ui/icons";

type Load=()=>Promise<Blob>;

async function drawImage(element:HTMLElement,blob:Blob){
    const bitmap=await createImageBitmap(blob);
    const canvas=document.createElement("canvas");
    canvas.width=bitmap.width;
    canvas.height=bitmap.height;
    canvas.getContext("2d")!.drawImage(bitmap,0,0);
    bitmap.close();
    element.replaceChildren(canvas);
}
async function drawPdf(element:HTMLElement,blob:Blob,mounted:()=>boolean){
    const pdf=await getDocument({data:await blob.arrayBuffer(),isEvalSupported:false}).promise;
    const scale=window.devicePixelRatio||1;
    element.replaceChildren();
    for(let i=1;i<=pdf.numPages&&mounted();i++){
        const page=await pdf.getPage(i);
        const viewport=page.getViewport({scale});
        const canvas=document.createElement("canvas");
        canvas.className="pdf-page";
        canvas.width=viewport.width;
        canvas.height=viewport.height;
        canvas.style.width=viewport.width/scale+"px";
        if(!mounted())break;
        element.append(canvas);
        await page.render({canvasContext:canvas.getContext("2d")!,viewport}).promise;
    }
    await pdf.destroy();
}

function FileView({path,load}:{path:string;load:Load}){
    const name=path.split("/").pop()!;
    const extension=name.split(".").pop()!.toLowerCase();
    const kind=["png","jpg","jpeg","gif"].includes(extension)?"image":extension==="pdf"?"pdf":extension==="csv"?"text":undefined;
    const [loading,setLoading]=useState(!!kind);
    const [failed,setFailed]=useState(false);
    const [text,setText]=useState("");
    const drawing=useRef<HTMLDivElement>(null);
    useEffect(()=>{
        if(!kind)return;
        let active=true;
        load().then(async blob=>{
            if(!active)return;
            if(kind==="text")setText(await blob.text());
            else if(kind==="image")await drawImage(drawing.current!,blob);
            else await drawPdf(drawing.current!,blob,()=>active);
        }).catch(()=>{if(active)setFailed(true);}).finally(()=>{if(active)setLoading(false);});
        return ()=>{active=false;};
    },[path]);
    async function download(){
        const link=document.createElement("a");
        link.href=URL.createObjectURL(await load());
        link.download=name;
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    }
    return <div className="file-view" aria-label={path}>
        <div className="file-view-buttons"><button onClick={()=>{download().catch(()=>setFailed(true));}}><Download/>Download</button></div>
        {!failed&&(kind==="image"||kind==="pdf")&&<div className={"file-view-"+kind} ref={drawing} role="img" aria-label={name} hidden={loading&&kind==="image"}/>}
        {!failed&&text&&<div className="text-preview"><div className="scroll-container" tabIndex={0}>{text}</div></div>}
        {loading&&<p className="no-preview" role="status">Loading…</p>}
        {(!kind||failed)&&<p className="no-preview">No preview available</p>}
    </div>;
}

let root:Root|undefined;
export function renderFileView(path?:string,load?:Load){
    root??=createRoot(document.getElementById("fileView")!);
    root.render(path&&load?<FileView key={path} path={path} load={load}/>:null);
}
