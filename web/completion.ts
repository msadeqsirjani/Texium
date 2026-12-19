import {startCompletion,pickedCompletion,type Completion,type CompletionContext} from "@codemirror/autocomplete";
import type {Text} from "@codemirror/state";
import type {SourceEditor,SourceBuffer} from "./source";

type Project = {files:string[];assets:string[];generation:number};
type SymbolKind = "Heading"|"Label"|"Citation";
type Entry = {line:number;name:string;kind:SymbolKind};
type Item = {name:string;detail:string};
type Options = {
    project:Project;
    editor:SourceEditor;
    files:Map<number,{doc:SourceBuffer}>;
    active:()=>number;
    automatic:()=>boolean;
    read:(index:number)=>Promise<string>;
};

const commands = [
    "section subsection subsubsection chapter part paragraph title author date",
    "documentclass usepackage begin end input include includegraphics bibliography bibliographystyle addbibresource",
    "label ref eqref pageref autoref cref Cref cite citep citet parencite textcite autocite nocite",
    "textbf textit texttt textsc textrm textsf underline emph footnote caption url",
    "item maketitle tableofcontents listoffigures listoftables printbibliography centering hline newpage clearpage noindent linewidth textwidth",
    "frac sqrt sum prod int lim infty times cdot pm leq geq neq approx left right mathbf mathrm mathcal text",
    "alpha beta gamma delta epsilon theta lambda mu pi sigma phi omega Gamma Delta Theta Lambda Sigma Omega"
].join(" ").split(" ");
const bare = new Set("item maketitle tableofcontents listoffigures listoftables printbibliography centering hline newpage clearpage noindent linewidth textwidth sum prod int lim infty times cdot pm leq geq neq approx left right alpha beta gamma delta epsilon theta lambda mu pi sigma phi omega Gamma Delta Theta Lambda Sigma Omega".split(" "));
const environments = "document abstract figure figure* table table* tabular tabular* equation equation* align align* enumerate itemize description center quote verbatim minipage matrix pmatrix cases".split(" ");

function uncomment(row:string) {
    for (let i=0;i<row.length;i++) {
        if (row[i]==="\\") i++;
        else if (row[i]==="%") return row.slice(0,i);
    }
    return row;
}

function scan(text:string,bib:boolean) {
    const entries:Entry[]=[];
    text.split(/\r?\n/).forEach((raw,line)=>{
        const row=uncomment(raw);
        if (bib) {
            const match=row.match(/^\s*@(?!comment\b|string\b|preamble\b)\w+\s*[{(]\s*([^,\s}]+)/i);
            if(match) entries.push({line,name:match[1],kind:"Citation"});
        } else {
            for (const match of row.matchAll(/\\(chapter|(?:sub)*section|label)\*?\s*\{([^}]+)\}/g)) {
                entries.push({line,name:match[2],kind:match[1]==="label"?"Label":"Heading"});
            }
        }
    });
    return entries;
}

export function completion({editor,project,files,active,automatic,read}:Options) {
    let generation = project.generation;
    const disk = new Map<number,Promise<Entry[]>>();
    const documents = new WeakMap<Text,Entry[]>();
    function symbols(index:number):Promise<Entry[]> {
        if(generation!==project.generation) {
            disk.clear();
            generation=project.generation;
        }
        const bib=project.files[index].endsWith(".bib");
        const doc=files.get(index)?.doc;
        if(doc) {
            if(!documents.has(doc.text))documents.set(doc.text,scan(doc.getValue(),bib));
            return Promise.resolve(documents.get(doc.text)!);
        }
        if(!disk.has(index)) disk.set(index,read(index).then(text=>scan(text,bib)).catch(()=>{
            disk.delete(index);
            return [];
        }));
        return disk.get(index)!;
    }

    async function keys(kind:"Citation"|"Label") {
        const items:Item[]=[];
        const version=project.generation;
        for(const [index,path] of project.files.entries()){
            if((kind==="Citation")!==path.endsWith(".bib")) continue;
            const entries=await symbols(index);
            if(project.generation!==version) return [];
            for(const entry of entries){
                if(entry.kind===kind) items.push({name:entry.name,detail:path});
            }
        }
        return items;
    }

    async function suggest(context:CompletionContext) {
        const manual=context.explicit;
        if(!manual&&!automatic())return null;
        if(!context.state.selection.main.empty || project.files[active()].endsWith(".bib"))return null;
        const line=context.state.doc.lineAt(context.pos);
        const before=line.text.slice(0,context.pos-line.from),after=line.text.slice(context.pos-line.from);
        if(uncomment(before)!==before)return null;
        const startCommand=manual && (!before || /\s$/.test(before));
        const command=startCommand ? ["",""] : before.match(/(?<!\\)\\([a-zA-Z]*)$/);
        const argument=before.match(/(?<!\\)\\([a-zA-Z]+)\*?(?:\[[^\]]*\])*\{([^{}]*)$/);
        let prefix="",items:Item[]=[];
        if(command) {
            prefix=command[1];
            if(!manual && (prefix.length<2 || bare.has(prefix))) return null;
            items=commands.map(name=>({name,detail:"Command"}));
        } else if(argument) {
            const [,name,value]=argument;
            prefix=value.split(",").pop()!.trimStart();
            if(/^(?:cite[pt]?|parencite|textcite|autocite|nocite)$/i.test(name)) items=await keys("Citation");
            else if(/^(?:ref|pageref|eqref|autoref|cref|vref|nameref)$/i.test(name)) items=await keys("Label");
            else if(name==="begin" || name==="end") items=environments.map(name=>({name,detail:"Environment"}));
            else if(name==="input" || name==="include") {
                items=project.files.filter((file,i)=>i!==active() && file.endsWith(".tex"))
                    .map(file=>({name:name==="include"?file.slice(0,-4):file,detail:"Source"}));
            } else if(name==="includegraphics") items=project.assets.filter(path=>!path.endsWith(".csv")).map(name=>({name,detail:"Graphic"}));
            else if(name==="bibliography" || name==="addbibresource") items=project.files.filter(file=>file.endsWith(".bib"))
                .map(file=>({name:name==="bibliography"?file.slice(0,-4):file,detail:"Bibliography"}));
            else return null;
            const used=value.split(",").slice(0,-1).map(key=>key.trim());
            items=items.filter(item=>!used.includes(item.name));
        } else return null;
        if(context.aborted)return null;
        const from=context.pos-prefix.length;
        const tail=startCommand ? "" : after.match(command?/^[a-zA-Z]*/:/^[^,{}\s]*/)?.[0] || "";
        const to=context.pos+tail.length;
        const rest=after.slice(tail.length);
        const unique=new Set<string>();
        const list:Completion[]=items.filter(({name})=>{
            if(unique.has(name) || !name.toLowerCase().startsWith(prefix.toLowerCase())) return false;
            unique.add(name);
            return true;
        }).sort((a,b)=>Number(b.name.startsWith(prefix))-Number(a.name.startsWith(prefix))).slice(0,40).map(({name,detail})=>({
            label:(command?"\\":"")+name,detail,
            apply(view,completion,start,end){
                let value=(startCommand?"\\":"")+name;
                let offset=value.length;
                if(command && !bare.has(name) && !/^[{[*]/.test(rest)){
                    value+=name==="frac"?"{}{}":"{}";
                    offset++;
                } else if(!command && !rest.startsWith(",")){
                    if(!rest.startsWith("}")) value+="}";
                    offset++;
                }
                view.dispatch({changes:{from:start,to:end,insert:value},selection:{anchor:start+offset},
                    annotations:pickedCompletion.of(completion),userEvent:"input.complete"});
            }
        }));
        return list.length?{from,to,options:list,filter:false as const}:null;
    }
    editor.suggest=suggest;
    return {symbols,show:()=>startCompletion(editor.view)};
}
