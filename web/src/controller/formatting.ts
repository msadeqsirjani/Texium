import {dialogs} from "../ui/panels";
import {insertTable as insertTabular} from "../table/commands";
import {formattedGroups, listSource} from "../editor/format";
import {dialog, editor, state} from "./context";
import {$} from "./dom";
import type {Choice} from "../ui/commands";
import {goTo} from "./documents";
import {report} from "./notify";

function setMode(visual: boolean) {
    editor.setVisual(visual);
    $("visual").setAttribute("aria-pressed",String(visual));
    $("code").setAttribute("aria-pressed",String(!visual));
    $("code").classList.toggle("active",!visual);
    $("visual").classList.toggle("active",visual);
    $("surface").classList.toggle("visual",visual);
    editor.refresh();
}
$("code").onclick = () => setMode(false);
$("visual").onclick = () => setMode(true);
export function applyStyle(command: string) {
    const start = editor.getCursor("from");
    const end = editor.getCursor("to");
    if (start.line !== end.line) return report(Error("Choose one line to format as a heading."));
    const row = editor.getLine(start.line);
    const heading = row.match(/^(\s*)\\(?:section|subsection|subsubsection|paragraph|subparagraph)(\*?)\{((?:[^{}]|\{[^{}]*\})*)\}(.*)$/);
    const selected = !heading && editor.somethingSelected();
    const text = heading ? heading[3] : selected ? editor.getSelection() : row.trimStart();
    const indent = selected ? "" : heading?.[1] ?? row.match(/^\s*/)![0];
    const prefix = command ? "\\"+command+(heading?.[2] || "")+"{" : "";
    const content = command ? text || "Heading" : text;
    const offset = (selected ? start.ch : 0) + indent.length + prefix.length;
    editor.replaceRange(indent+prefix+content+(command ? "}" : "")+(heading?.[4] || ""),
        {line:start.line,ch:selected ? start.ch : 0}, {line:start.line,ch:selected ? end.ch : row.length});
    editor.setSelection({line:start.line,ch:offset},{line:start.line,ch:offset+content.length});
    editor.focus();
}
function replaceSelected(source:string,start=0,length=source.length){
    editor.replaceSelected(source,start,length);
    editor.focus();
}
export function wrap(command: string) {
    const from=editor.getCursor("from"),to=editor.getCursor("to");
    const row=editor.getLine(from.line);
    if(from.line===to.line){
        const group=formattedGroups(row).find(g=>g.command===command &&
            ((from.ch===g.from && to.ch===g.to)||(from.ch===g.start&&to.ch===g.to+1)||
             (from.ch===to.ch&&from.ch>=g.from&&from.ch<=g.to)));
        if(group){
            editor.setSelection({line:from.line,ch:group.start},{line:from.line,ch:group.to+1});
            replaceSelected(row.slice(group.from,group.to));
            return;
        }
    }
    const text=editor.getSelection() || (command==="ensuremath"?"x":"text");
    const prefix="\\"+command+"{";
    replaceSelected(prefix+text+"}",prefix.length,text.length);
}
export function formatList(kind:"enumerate"|"itemize"){
    const from=editor.getCursor("from"),to=editor.getCursor("to");
    const last=to.line>from.line&&to.ch===0?to.line-1:to.line;
    editor.setSelection({line:from.line,ch:0},{line:last,ch:editor.getLine(last).length});
    const source=editor.getSelection();
    const list=listSource(source,kind);
    if(source)replaceSelected(list);
    else replaceSelected(list,list.indexOf("\\item ")+6,0);
}
export function insertFigure(preferred?:string){
    const index=state.active,version=state.editNumber;
    dialogs.current!.insert({assets:preferred?[preferred,...state.project.assets.filter(p=>p!==preferred)]:state.project.assets,insert:source=>{
        if(index!==state.active || version!==state.editNumber)throw Error("The editor changed. Reopen this dialog to insert.");
        const start=editor.getCursor("from"),end=editor.getCursor("to");
        const prefix=start.ch?"\n":"";
        const suffix=end.ch<editor.getLine(end.line).length?"\n":"";
        const value=prefix+source+suffix;
        replaceSelected(value,value.length,0);
    }});
}
export function insertTable(columns=3,rows=3){
    insertTabular(editor.view,columns,rows,$("visual").classList.contains("active"));
    editor.focus();
}
export function insertKey(kind:"Citation"|"Label",cmd:string){
    dialog({title:kind==="Citation"?"Insert citation":"Insert cross-reference",label:"Search or enter a key",
        initial:editor.getSelection(),submit:"Insert",empty:"Enter a key to insert it directly.",
        load:async()=>{
            const keys=new Map<string,Choice>();
            for(const index of state.project.files.keys()){
                for(const entry of await state.suggestions.symbols(index)){
                    if(entry.kind===kind)keys.set(entry.name,{label:entry.name,value:entry.name,detail:state.project.files[index]});
                }
            }
            return [...keys.values()];
        },run:key=>{
            if(/[{}\\%\n]/.test(key))throw Error("Enter a LaTeX key without braces.");
            const text="\\"+cmd+"{"+key+"}";
            replaceSelected(text,text.length,0);
        }});
}
export function insertSymbol(){
    const symbols="α alpha,β beta,γ gamma,δ delta,ε epsilon,ζ zeta,η eta,θ theta,ι iota,κ kappa,λ lambda,μ mu,ν nu,ξ xi,π pi,ρ rho,σ sigma,τ tau,υ upsilon,φ phi,χ chi,ψ psi,ω omega,Γ Gamma,Δ Delta,Θ Theta,Λ Lambda,Ξ Xi,Π Pi,Σ Sigma,Φ Phi,Ψ Psi,Ω Omega,± pm,× times,÷ div,· cdot,≤ leq,≥ geq,≠ neq,≈ approx,≡ equiv,∞ infty,∑ sum,∏ prod,∫ int,∂ partial,∇ nabla,∈ in,∉ notin,∪ cup,∩ cap,⊂ subset,⊆ subseteq,∅ emptyset,∀ forall,∃ exists,→ rightarrow,← leftarrow,↔ leftrightarrow,⇒ Rightarrow,⇔ Leftrightarrow,° circ";
    dialog({title:"Insert symbol",label:"Search symbols",strict:true,submit:"Insert",
        choices:symbols.split(",").map(pair=>{const [symbol,name]=pair.split(" ");return {symbol,label:"\\"+name,value:name};}),
        run:name=>{
            const text="\\ensuremath{\\"+name+"}";
            replaceSelected(text,text.length,0);
        }});
}
export function insertLink(){
    const label=editor.getSelection();
    dialog({title:"Insert link",label:"URL",initial:"https://",description:"Include \\usepackage{hyperref} in your preamble.",submit:"Insert link",run:url=>{
        if(!/^(https?:\/\/|mailto:)\S+$/i.test(url)||/[{}\\]/.test(url))throw Error("Enter a web or email address.");
        const text=label?"\\href{"+url+"}{"+label+"}":"\\url{"+url+"}";
        replaceSelected(text,text.length,0);
    }});
}
export function insertComment(){
    dialog({title:"Insert comment",label:"LaTeX comment",description:"Adds a % comment above the selected line in the source.",submit:"Insert comment",run:note=>{
        const line=editor.getCursor("from").line;
        const point={line,ch:0};
        editor.replaceRange("% "+note+"\n",point,point);editor.focus();
    }});
}
export function selectCase(upper:boolean){
    if(!editor.somethingSelected())return;
    const text=editor.getSelection();
    replaceSelected(upper?text.toUpperCase():text.toLowerCase());
}
export function lineDialog(){
    dialog({title:"Go to line",label:"Line number",initial:String(editor.getCursor().line+1),submit:"Go to line",run:number=>{
        if(!/^\d+$/.test(number)||+number<1||+number>editor.lastLine()+1)throw Error("Enter a line from 1 to "+(editor.lastLine()+1)+".");
        return goTo(state.active,+number-1);
    }});
}
