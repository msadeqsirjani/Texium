import {createRef,useEffect,useImperativeHandle,useRef,useState} from "react";
import {Modal} from "./dialog";

export type Choice={label:string;detail?:string;value:string;symbol?:string};
export type Command={
    title:string;label?:string;initial?:string;description?:string;accept?:string;submit?:string;
    choices?:Choice[];load?:()=>Promise<Choice[]>;empty?:string;strict?:boolean;stats?:boolean;secret?:boolean;optional?:boolean;
    run?:(text:string,file?:File)=>void|Promise<void>;done?:()=>void;
};
export const commandDialog=createRef<(options:Command)=>void>();
function Form({options,dismiss}:{options:Command;dismiss:()=>void}){
    const ref=useRef<HTMLDialogElement>(null);
    const [value,setValue]=useState(options.initial??"");
    const [file,setFile]=useState<File>();
    const [rows,setRows]=useState(options.choices??[]);
    const [loading,setLoading]=useState(!!options.load);
    const [pending,setPending]=useState(false);
    const [error,setError]=useState("");
    const [selected,select]=useState(0);
    const list=useRef<HTMLDivElement>(null);
    const filtered=rows.filter(row=>[row.label,row.detail,row.value,row.symbol].join(" ").toLowerCase().includes(value.trim().toLowerCase()));
    useEffect(()=>{
        if(!options.load)return;
        let active=true;
        options.load().then(items=>{if(active)setRows(items);},e=>{if(active)setError(e.message);})
            .finally(()=>{if(active)setLoading(false);});
        return ()=>{active=false;};
    },[]);
    useEffect(()=>{list.current?.children[selected]?.scrollIntoView({block:"nearest"});},[selected]);
    async function accept(text:string){
        if(pending||loading)return;
        setError("");
        if(!text&&!file&&!options.optional)return;
        setPending(true);
        try{
            await options.run?.(text,file);
            ref.current?.close();
        }catch(e){setError(e instanceof Error?e.message:String(e));}
        finally{setPending(false);}
    }
    const hasChoices=!!(options.choices||options.load);
    return <Modal id="commandDialog" title={options.title} closeLabel="Close dialog" pending={pending}
        dismiss={dismiss} dialogRef={ref}>
        <form onSubmit={e=>{
            e.preventDefault();
            const row=filtered[selected];
            void accept(row&&(options.strict||row.label.toLowerCase()===value.trim().toLowerCase())?row.value:value.trim());
        }}>
            {options.description&&<p>{options.description}</p>}
            {options.accept?<label>{options.label}<input required type="file" accept={options.accept}
                onChange={e=>setFile(e.target.files?.[0])}/></label>:
            options.label&&<label>{options.label}<input data-initial-focus value={value} type={options.secret?"password":"text"} autoComplete="off"
                role={hasChoices?"combobox":undefined} aria-controls={hasChoices?"commandResults":undefined}
                aria-expanded={hasChoices||undefined} aria-activedescendant={filtered[selected]?"commandRow"+selected:undefined}
                onChange={e=>{setValue(e.target.value);select(0);if(list.current)list.current.scrollTop=0;}}
                onKeyDown={e=>{
                    if(e.key==="Enter"&&hasChoices&&filtered[selected]&&(options.strict||!value.trim()||selected>0)){
                        e.preventDefault();void accept(filtered[selected].value);return;
                    }
                    if(!filtered.length||!["ArrowUp","ArrowDown"].includes(e.key))return;
                    e.preventDefault();select((selected+(e.key==="ArrowUp"?-1:1)+filtered.length)%filtered.length);
                }}/></label>}
            {loading&&<p role="status">Loading…</p>}
            {options.stats?<dl>{rows.map(row=><div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>:
            hasChoices&&<div id="commandResults" ref={list} role="listbox" aria-label={options.title}>
                {filtered.map((item,i)=><button type="button" key={i} role="option" id={"commandRow"+i}
                    aria-selected={selected===i} onClick={()=>accept(item.value)} disabled={pending}>
                    {item.symbol&&<b>{item.symbol}</b>}<span>{item.label}</span><small>{item.detail}</small>
                </button>)}
            </div>}
            {hasChoices&&!loading&&!filtered.length&&!error&&<p>{options.empty??"No matches"}</p>}
            {error&&<p role="alert">{error}</p>}
            <footer><button type="button" disabled={pending} onClick={()=>ref.current?.close()}>{options.stats?"Close":"Cancel"}</button>
            {options.submit&&<button type="submit" disabled={pending||loading||(!options.optional&&!file&&!value.trim()&&!(options.strict&&filtered.length))||(options.strict&&!filtered.length)}>
                {pending?"Working…":options.submit}</button>}</footer>
        </form>
    </Modal>;
}
export function CommandDialog(){
    const [options,setOptions]=useState<Command>();
    useImperativeHandle(commandDialog,()=>setOptions,[]);
    return options?<Form options={options} dismiss={()=>{setOptions(undefined);options.done?.();}}/>:null;
}
