import {figureSource,imageFile,previewFigure,type FigureData} from "./media";
import {useEffect,useRef,useState} from "react";
import {Modal} from "../ui/dialog";
import {Select} from "../ui/select";

export type InsertOptions={
    assets:string[];
    figure?:FigureData;
    restoreFocus?:()=>void;
    insert:(value:string)=>void;
};

export function InsertDialog({options,dismiss}:{options:InsertOptions;dismiss:()=>void}){
    const images=options.assets.filter(imageFile);
    const figure=options.figure;
    const [file,setFile]=useState(figure?.file??images[0]);
    const preview=useRef<HTMLDivElement>(null);
    const [size,setSize]=useState(figure?.size??"0.8");
    useEffect(()=>{
        if(file&&preview.current)return previewFigure(preview.current,file,"1");
    },[file]);
    const [caption,setCaption]=useState(figure?.caption??"");
    const [error,setError]=useState("");
    const ref=useRef<HTMLDialogElement>(null);
    const title=figure?"Edit figure":"Insert figure";
    const valid=images.includes(file);
    return <Modal id="insertDialog" dialogRef={ref} title={title} closeLabel="Close insertion dialog" dismiss={dismiss}>
        <form id="insertForm" onSubmit={e=>{
            e.preventDefault();
            if(!valid)return;
            try{options.insert(figureSource({file,size,caption}));ref.current?.close();}
            catch(err){setError(err instanceof Error?err.message:String(err));}
        }}>
            {images.length||figure?<><div className="figurePreview" ref={preview}/>
                <label>Image file<Select aria-label="Image file" value={file} onChange={e=>setFile(e.target.value)}>
                {!valid&&<option value={file} disabled>{file} (missing)</option>}
                {images.map(path=><option key={path}>{path}</option>)}</Select></label>
                <label>Width<Select aria-label="Width" value={size} onChange={e=>setSize(e.target.value)}>
                    {["0.25","0.5","0.8","1"].map(n=><option key={n} value={n}>{Number(n)*100}% of line width</option>)}</Select></label>
                <p>Include <code>{"\\usepackage{graphicx}"}</code> in your preamble.</p></>:
                <p>Upload a PNG, JPEG or PDF in the file tree first. Use a file name without LaTeX special characters.</p>}
            {file&&<label>Caption (optional)<input maxLength={300} value={caption} onChange={e=>setCaption(e.target.value)}/></label>}
            {error&&<p role="alert">{error}</p>}
            <footer><button type="button" onClick={()=>ref.current?.close()}>Cancel</button>
                <button type="submit" disabled={!valid}>{figure?"Update figure":title}</button></footer>
        </form>
    </Modal>;
}
