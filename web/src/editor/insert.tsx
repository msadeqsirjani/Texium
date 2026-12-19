import {tableSource,figureSource,imageFile,previewFigure,type FigureData,type TableData} from "./media";
import {useEffect,useRef,useState} from "react";
import {Modal} from "../ui/dialog";
import {Select} from "../ui/select";

export type InsertOptions={
    type:"table"|"figure";
    assets:string[];
    table?:TableData;
    figure?:FigureData;
    restoreFocus?:()=>void;
    insert:(value:string)=>void;
};

export function InsertDialog({options,dismiss}:{options:InsertOptions;dismiss:()=>void}){
    const table=options.type==="table";
    const images=options.assets.filter(imageFile);
    const figure=options.figure;
    const [file,setFile]=useState(figure?.file??images[0]);
    const preview=useRef<HTMLDivElement>(null);
    const initial=options.table;
    const [values,setValues]=useState<Record<string,string>>({});
    const [rows,setRows]=useState(initial?.cells.length??3);
    const [cols,setCols]=useState(initial?.cells[0].length??3);
    const [size,setSize]=useState(figure?.size??"0.8");
    useEffect(()=>{
        if(file&&preview.current)return previewFigure(preview.current,file,"1");
    },[file]);
    const [caption,setCaption]=useState(initial?.caption??figure?.caption??"");
    const [lines,setLines]=useState(initial?.lines??true);
    const [error,setError]=useState("");
    const ref=useRef<HTMLDialogElement>(null);
    const title=initial?"Edit table":figure?"Edit figure":table?"Insert table":"Insert figure";
    const valid=table?Number.isInteger(rows)&&rows>=1&&rows<=20&&Number.isInteger(cols)&&cols>=1&&cols<=10:images.includes(file);
    const cells=table&&valid?Array.from({length:rows},(_,r)=>Array.from({length:cols},(_,c)=>
        values[r+","+c]??initial?.cells[r]?.[c]??(r===0?"Heading "+(c+1):"Cell"))):[];
    function generate(){
        if(table)return tableSource({cells,lines,caption});
        return figureSource({file,size,caption});
    }
    return <Modal id="insertDialog" dialogRef={ref} title={title} closeLabel="Close insertion dialog" dismiss={dismiss}>
        <form id="insertForm" onSubmit={e=>{
            e.preventDefault();
            if(!valid)return;
            try{options.insert(generate());ref.current?.close();}
            catch(err){setError(err instanceof Error?err.message:String(err));}
        }}>
            {table?<><div className="dimensions">
                <label>Rows<input type="number" data-initial-focus min="1" max="20" required value={rows||""} onChange={e=>setRows(+e.target.value)}/></label>
                <label>Columns<input type="number" min="1" max="10" required value={cols||""} onChange={e=>setCols(+e.target.value)}/></label>
            </div>
            {valid&&<div className="tableSample" data-lines={lines} style={{gridTemplateColumns:"repeat("+cols+", minmax(100px, 1fr))"}}>
                {cells.map((row,r)=>row.map((value,c)=>{
                    const key=r+","+c;
                    return <input key={key} aria-label={"Row "+(r+1)+", column "+(c+1)} data-head={r===0}
                        value={value} onFocus={e=>e.target.select()}
                        onChange={e=>setValues({...values,[key]:e.target.value})}/>;
                }))}
            </div>}
            <label className="gridCheck"><input type="checkbox" checked={lines} onChange={e=>setLines(e.target.checked)}/>Cell borders</label></>:
            images.length||figure?<><div className="figurePreview" ref={preview}/>
                <label>Image file<Select aria-label="Image file" value={file} onChange={e=>setFile(e.target.value)}>
                {!valid&&<option value={file} disabled>{file} (missing)</option>}
                {images.map(path=><option key={path}>{path}</option>)}</Select></label>
                <label>Width<Select aria-label="Width" value={size} onChange={e=>setSize(e.target.value)}>
                    {["0.25","0.5","0.8","1"].map(n=><option key={n} value={n}>{Number(n)*100}% of line width</option>)}</Select></label>
                <p>Include <code>{"\\usepackage{graphicx}"}</code> in your preamble.</p></>:
                <p>Upload a PNG, JPEG or PDF in the file tree first. Use a file name without LaTeX special characters.</p>}
            {(table||file)&&<label>Caption (optional)<input maxLength={300} value={caption} onChange={e=>setCaption(e.target.value)}/></label>}
            {error&&<p role="alert">{error}</p>}
            <footer><button type="button" onClick={()=>ref.current?.close()}>Cancel</button>
                <button type="submit" disabled={!valid}>{initial?"Update table":figure?"Update figure":title}</button></footer>
        </form>
    </Modal>;
}
