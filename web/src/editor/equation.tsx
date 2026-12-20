import {flushSync} from "react-dom";
import {createRef,useImperativeHandle,useLayoutEffect,useRef,useState} from "react";
import {hoverTooltip,EditorView,WidgetType} from "@codemirror/view";
import {isolateHistory} from "@codemirror/commands";
import katex from "katex";
import {Modal} from "../ui/dialog";

const pairs={"$":"$","$$":"$$","\\(":"\\)","\\[":"\\]","\\ensuremath{":"}"};
type Opening=keyof typeof pairs;
type Formula={from:number;to:number;open:Opening;body:string};
const display=(open:Opening)=>open==="$$"||open==="\\[";
const equations=createRef<(request:Request)=>void>();
type Request={view:EditorView;formula:Formula;existing:boolean;block?:boolean};

function endOfMath(line:string,start:number,open:Opening){
    let depth=0;
    for(let i=start;i<line.length;i++){
        if(line[i]==="%")break;
        if(depth===0&&line.startsWith(pairs[open],i))return i;
        if(line[i]==="\\")i++;
        else if(line[i]==="{")depth++;
        else if(line[i]==="}"&&--depth<0)break;
    }
    return -1;
}

// Unmatched delimiters, comments and inline verbatim stay in source form.
export function formulas(line:string,offset=0):Formula[]{
    const result:Formula[]=[];
    for(let i=0;i<line.length;i++){
        if(line[i]==="%")break;
        if(line[i]!=="\\"&&line[i]!=="$")continue;
        const verb=/^\\verb\*?([^a-zA-Z\s])/.exec(line.slice(i,i+7));
        if(verb){
            i=line.indexOf(verb[1],i+verb[0].length);
            if(i<0)break;
            continue;
        }
        const open:Opening|undefined=line.startsWith("$$",i)?"$$":line[i]==="$"?"$":
            line.startsWith("\\(",i)?"\\(":line.startsWith("\\[",i)?"\\[":
            line.startsWith("\\ensuremath{",i)?"\\ensuremath{":undefined;
        if(!open){i++;continue;}
        const start=i+open.length,end=endOfMath(line,start,open);
        if(end<0)break;
        const body=line.slice(start,end),to=end+pairs[open].length;
        if(body.trim())result.push({from:offset+i,to:offset+to,body,open});
        i=to-1;
    }
    return result;
}

export function typeset(node:HTMLElement,body:string,block:boolean){
    node.replaceChildren();
    if(!body.trim())return false;
    try{
        katex.render(body,node,{output:"mathml",displayMode:block,trust:false,
            throwOnError:true,strict:"error",maxSize:10,maxExpand:500});
        return true;
    }catch{
        node.textContent=body;
        return false;
    }
}

export class Equation extends WidgetType{
    constructor(readonly formula:Formula){super();}
    eq(other:Equation){
        const a=this.formula,b=other.formula;
        return a.from===b.from&&a.open===b.open&&a.body===b.body;
    }
    toDOM(view:EditorView){
        const button=document.createElement("button");
        button.className="tex-equation";
        button.type="button";
        button.title="Edit equation";
        button.setAttribute("aria-label","Edit equation "+this.formula.body);
        const {open,body}=this.formula;
        button.dataset.display=String(display(open));
        if(!typeset(button,body,display(open))){
            button.textContent=open+body+pairs[open];
            button.classList.add("unrendered");
        }
        button.onmousedown=e=>e.preventDefault();
        button.onclick=()=>equations.current?.({view,formula:this.formula,existing:true});
        return button;
    }
}

export function editEquation(view:EditorView,block?:boolean){
    const {state}=view,{from,to}=state.selection.main;
    const line=state.doc.lineAt(from);
    const existing=formulas(line.text,line.from).find(f=>f.from<=from&&to<=f.to);
    const formula:Formula=existing??{from,to,open:block?"\\[":"\\(",body:state.sliceDoc(from,to)};
    equations.current?.({view,formula,existing:!!existing,block});
}

const snippets=[
    ["Fraction","a⁄b","\\frac{a}{b}","a"],
    ["Square root","√x","\\sqrt{x}","x"],
    ["Power","xⁿ","x^{n}","n"],
    ["Subscript","xᵢ","x_{i}","i"],
    ["Sum","∑","\\sum_{i=1}^{n} x_i","n"],
    ["Integral","∫","\\int_{a}^{b} f(x)\\,dx","f(x)"],
    ["Infinity","∞","\\infty ",""],
    ["Pi","π","\\pi ",""]
];

function Form({request,dismiss}:{request:Request;dismiss:()=>void}){
    const {view,formula,existing}=request;
    const dialog=useRef<HTMLDialogElement>(null);
    const field=useRef<HTMLTextAreaElement>(null);
    const preview=useRef<HTMLDivElement>(null);
    const initial=useRef(view.state.doc);
    const [body,setBody]=useState(formula.body);
    const [block,setBlock]=useState(request.block??display(formula.open));
    const [valid,setValid]=useState(false);
    const [error,setError]=useState("");
    useLayoutEffect(()=>setValid(typeset(preview.current!,body,block)),[body,block]);
    function insert(template:string,placeholder:string){
        const input=field.current!,start=input.selectionStart,end=input.selectionEnd;
        const group=template.indexOf("{"+placeholder+"}");
        const index=!placeholder?template.length:group>=0?group+1:template.indexOf(placeholder);
        const length=placeholder.length;
        const selected=body.slice(start,end);
        const replacement=selected&&length?template.slice(0,index)+selected+template.slice(index+length):template;
        flushSync(()=>setBody(body.slice(0,start)+replacement+body.slice(end)));
        input.focus();
        input.setSelectionRange(start+index,start+index+(length?selected.length||length:0));
    }
    const action=existing?"Update equation":"Insert equation";
    return <Modal id="equationDialog" dialogRef={dialog} title={existing?"Edit equation":action}
        closeLabel="Close equation editor" dismiss={dismiss}>
        <form id="equationForm" onSubmit={event=>{
            event.preventDefault();
            if(view.state.doc!==initial.current){setError("Document changed. Reopen the equation editor.");return;}
            if(!body.trim())return;
            const open=block===display(formula.open)?formula.open:block?"\\[":"\\(";
            const insert=open+body+pairs[open];
            view.dispatch({changes:{from:formula.from,to:formula.to,insert},
                selection:{anchor:formula.from+insert.length},annotations:isolateHistory.of("full"),scrollIntoView:true});
            dialog.current?.close();
        }}>
            <div className="toggle">
                <button type="button" aria-pressed={!block} onClick={()=>setBlock(false)}>Inline</button>
                <button type="button" aria-pressed={block} onClick={()=>setBlock(true)}>Display</button>
            </div>
            <div className="mathTools">{snippets.map(([label,glyph,template,placeholder])=>
                <button type="button" key={label} title={label} aria-label={label}
                    onClick={()=>insert(template,placeholder)}>{glyph}</button>)}</div>
            <label>LaTeX expression
                <textarea ref={field} data-initial-focus value={body} spellCheck={false}
                    placeholder="x^2 + y^2 = z^2" rows={3} required
                    onKeyDown={e=>{if(e.key==="Enter"&&(e.ctrlKey||e.metaKey)){
                        e.preventDefault();e.currentTarget.form?.requestSubmit();
                    }}} onChange={e=>setBody(e.target.value)}/>
            </label>
            <div className="mathPreview" ref={preview} aria-label="Equation preview"/>
            {body.trim()&&!valid&&<p role="status">Preview unavailable. You can still insert the LaTeX and check it with Recompile.</p>}
            {error&&<p role="alert">{error}</p>}
            <footer><button type="button" onClick={()=>dialog.current?.close()}>Cancel</button>
                <button type="submit" disabled={!body.trim()}>{action}</button></footer>
        </form>
    </Modal>;
}

export function EquationDialog(){
    const [request,setRequest]=useState<Request>();
    useImperativeHandle(equations,()=>setRequest,[]);
    return request?<Form request={request} dismiss={()=>{setRequest(undefined);request.view.focus();}}/>:null;
}

export const mathHover=hoverTooltip((view,pos)=>{
    const line=view.state.doc.lineAt(pos);
    const formula=formulas(line.text,line.from).find(f=>f.from<=pos&&f.to>=pos);
    if(!formula)return null;
    return {pos:formula.from,end:formula.to,above:true,create(){
        const dom=document.createElement("div");
        dom.className="mathPreview";
        typeset(dom,formula.body,display(formula.open));
        return {dom};
    }};
});
