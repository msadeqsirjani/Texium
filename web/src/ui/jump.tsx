import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {BookOpen,FileText,ListTree,Search} from "./icons";
import {Close} from "./dialog";

type SymbolEntry={line:number;name:string;kind:string};
type Target=SymbolEntry & {index:number};
export type JumpOptions={
    files:string[];
    symbols:(index:number)=>Promise<SymbolEntry[]>;
    open:(index:number,line:number)=>void;
};

export function JumpDialog({options,dismiss}:{options:JumpOptions;dismiss:()=>void}){
    const dialog=useRef<HTMLDialogElement>(null);
    const [targets,setTargets]=useState<Target[]>(()=>options.files.map((name,index)=>({index,name,line:0,kind:"File"})));
    const [query,setQuery]=useState("");
    const [choice,setChoice]=useState(0);
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState("");
    useLayoutEffect(()=>{dialog.current!.showModal();},[]);
    useEffect(()=>{
        let closed=false;
        async function collect(){
            const results:Target[]=[];
            for(const index of options.files.keys()){
                const entries=await options.symbols(index);
                if(closed)return;
                for(const entry of entries)results.push({...entry,index});
            }
            setTargets(files=>files.concat(results));
        }
        collect().catch(e=>setError(e.message)).finally(()=>setLoading(false));
        return ()=>{closed=true;};
    },[options]);
    const search=query.trim().toLowerCase();
    const rows=targets.filter(t=>(t.name+" "+options.files[t.index]).toLowerCase().includes(search)).slice(0,60);
    useLayoutEffect(()=>{
        dialog.current?.querySelector(".current")?.scrollIntoView({block:"nearest"});
    },[choice,query]);
    function choose(target:Target){
        dialog.current?.close();
        options.open(target.index,target.line);
    }
    return <dialog id="jump" ref={dialog} aria-label="Jump to" onClose={dismiss}>
        <div className="dialogTop"><Search/><input id="query" aria-label="Jump to" placeholder="Find files, sections, labels or citations"
            value={query} onChange={event=>{setQuery(event.target.value);setChoice(0);}}
            onKeyDown={event=>{
                if(!rows.length)return;
                // The editor takes focus at once, so keep this key press out of the document.
                if(event.key==="Enter"){event.preventDefault();choose(rows[choice]);}
                if(event.key==="ArrowUp"||event.key==="ArrowDown"){
                    event.preventDefault();
                    setChoice((choice+(event.key==="ArrowUp"?-1:1)+rows.length)%rows.length);
                }
            }}/><Close label="Close jump menu"/></div>
        <div id="matches">
            {rows.map((target,i)=><button key={i} className={choice===i?"current":""} onClick={()=>choose(target)}>
                {target.kind==="File"?<FileText/>:target.kind==="Citation"?<BookOpen/>:<ListTree/>}
                <span>{target.name}</span><small>{target.kind==="File"?"File":options.files[target.index]+" · "+(target.line+1)}</small>
            </button>)}
            {!rows.length && <p role="status">{loading?"Searching…":"No matches"}</p>}
            {error && <p role="alert">{error}</p>}
        </div>
    </dialog>;
}
