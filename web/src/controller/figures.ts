import {authorization} from "../session";
import {figures} from "../editor/media";
import {getDocument} from "pdfjs-dist";
import {dialog, projectId, request, state} from "./context";
import {changeFile} from "./documents";
import {insertFigure} from "./formatting";
import type {ImageType, ImportResult} from "./image-import";
import type {ProjectEntry} from "./types";

figures.assets=()=>state.project.assets;
figures.draw=async (file,canvas)=>{
    const index=state.project.assets.indexOf(file);
    if(index<0)throw Error("Missing figure");
    const blob=await (await request("figure/"+index)).blob();
    const canvasContext=canvas.getContext("2d")!;
    if(blob.type==="application/pdf"){
        const task=getDocument({data:await blob.arrayBuffer(),isEvalSupported:false});
        try{
            const page=await (await task.promise).getPage(1);
            const {width,height}=page.getViewport({scale:1});
            const viewport=page.getViewport({scale:1000/Math.max(width,height)});
            canvas.width=Math.ceil(viewport.width);
            canvas.height=Math.ceil(viewport.height);
            await page.render({canvasContext,viewport}).promise;
        }finally{await task.destroy();}
    }else{
        const bitmap=await createImageBitmap(blob);
        try{
            const scale=Math.min(1,1000/Math.max(bitmap.width,bitmap.height));
            canvas.width=Math.max(1,Math.round(bitmap.width*scale));
            canvas.height=Math.max(1,Math.round(bitmap.height*scale));
            canvasContext.drawImage(bitmap,0,0,canvas.width,canvas.height);
        }finally{bitmap.close();}
    }
};
async function importImage(file:Blob,name:string){
    if(!file||!/\.(png|jpe?g|pdf)$/i.test(name)||/[\\{}%#$^~&/]/.test(name))throw Error("Choose a PNG, JPEG or PDF with a simple file name.");
    if(file.size>2097152)throw Error("Choose an image up to 2 MiB.");
    await changeFile("upload","",name,file);
    insertFigure(name);
}
export function fromComputer(){
    dialog({title:"Insert figure from computer",label:"Image file",accept:".png,.jpg,.jpeg,.pdf",submit:"Upload",
        run:(_,file)=>importImage(file!,file!.name)});
}
export function fromProject(){
    const sources:{path:string;index:number;headers:Record<string,string>;project:string}[]=[];
    dialog({title:"Insert figure from another project",label:"Search project images",strict:true,submit:"Copy file",
        empty:"No PNG, JPEG or PDF files found in other active projects.",
        load:async()=>{
            const others:ProjectEntry[]=await (await request("projects")).json();
            for(const other of others){
                if(other.id===projectId||(other.meta.status??"active")!=="active")continue;
                const headers={...authorization(),"X-Texium-Project":other.id};
                const res=await fetch("/api/figures",{headers});
                if(!res.ok)continue;
                const info:{assets:string[];generation:number}=await res.json();
                info.assets.forEach((path,index)=>{
                    if(/\.(png|jpe?g|pdf)$/i.test(path))sources.push({path,index,headers:{...headers,"X-Texium-Tree":String(info.generation)},project:other.name});
                });
            }
            return sources.map((s,i)=>({label:s.path,detail:s.project,value:String(i)}));
        },run:async value=>{
            const {path,index,headers}=sources[Number(value)];
            const res=await fetch("/api/figure/"+index,{headers});
            if(!res.ok)throw Error(await res.text());
            const name=path.split("/").pop()!;
            let target=name;
            for(let i=1;state.project.assets.includes(target);i++)target=name.replace(/\.[^.]+$/,ext=>"-"+i+ext);
            await importImage(await res.blob(),target);
        }});
}
export function fromUrl(){
    dialog({title:"Insert figure from URL",label:"Public HTTPS image URL",submit:"Import",
        description:"Downloads a copy into the project. The site must allow browser access to the file.",
        run:async text=>{
            const url=new URL(text);
            if(url.protocol!=="https:"||url.username||url.password)throw Error("Use a public HTTPS link.");
            const worker=new Worker(new URL("./image-import.ts",import.meta.url),{type:"module",name:"image-import"});
            try{
                const blob=await new Promise<Blob>((resolve,reject)=>{
                    worker.onmessage=({data}:MessageEvent<ImportResult>)=>data instanceof Blob?resolve(data):reject(Error(data.error));
                    worker.onerror=()=>reject(Error("Image import failed."));
                    worker.postMessage(url.href);
                });
                const ext={"image/png":"png","image/jpeg":"jpg","application/pdf":"pdf"}[blob.type as ImageType];
                const name=decodeURIComponent(url.pathname.split("/").pop()!).replace(/\.[^.]*$/,"").replace(/[^\w.-]/g,"-");
                await importImage(blob,(name||"figure")+"."+ext);
            }finally{worker.terminate();}
        }});
}
