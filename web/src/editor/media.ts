import {createRef} from "react";
import {EditorView,WidgetType} from "@codemirror/view";
import {isolateHistory} from "@codemirror/commands";
import type {Text} from "@codemirror/state";
import type {InsertOptions} from "./insert";

export const editMedia=createRef<(options:InsertOptions)=>void>();
const special:Record<string,string>={"\\":"\\textbackslash{}","~":"\\textasciitilde{}","^":"\\textasciicircum{}"};
function escapeText(value:string){
    return value.replace(/[\\{}$&#%_^~]/g,c=>special[c]??"\\"+c);
}
function plainText(value:string){
    return value.replace(/\\(?:textbackslash\{\}|textasciitilde\{\}|textasciicircum\{\}|[{}$&#%_])/g,
        token=>Object.keys(special).find(key=>special[key]===token)??token.slice(1));
}
function captionSource(caption:string){
    return "  \\caption{"+escapeText(caption.trim())+"}";
}
export type FigureData={file:string;size:string;caption:string};
export const figures={
    assets:():string[]=>[],
    draw:async (_file:string,_canvas:HTMLCanvasElement):Promise<void>=>{throw Error("Project not ready");}
};
export function imageFile(path:string){
    return /\.(png|jpe?g|pdf)$/i.test(path)&&!/[\\{}%#$^~&]/.test(path);
}
export function figureSource({file,size,caption}:FigureData){
    const body=["\\begin{figure}[htbp]","  \\centering","  \\includegraphics[width="+size+"\\linewidth]{"+file+"}"];
    if(caption.trim())body.push(captionSource(caption));
    return [...body,"\\end{figure}"].join("\n");
}
export function readFigure(doc:Text,from:number){
    const first=doc.lineAt(from).number;
    if(first+3>doc.lines)return;
    const match=/^  \\includegraphics\[width=(0\.25|0\.5|0\.8|1)\\linewidth\]\{(.+)\}$/.exec(doc.line(first+2).text);
    if(!match||!imageFile(match[2]))return;
    const caption=plainText(/^  \\caption\{(.*)\}$/.exec(doc.line(first+3).text)?.[1]??"");
    const data={file:match[2],size:match[1],caption};
    const source=figureSource(data);
    const last=first+(caption?4:3);
    if(last<=doc.lines&&doc.sliceString(from,doc.line(last).to)===source)return new MediaWidget(from,source,data);
}

export function previewFigure(node:HTMLElement,file:string,size:string,view?:EditorView){
    const canvas=document.createElement("canvas");
    canvas.style.width=Number(size)*100+"%";
    node.textContent="Loading "+file+"…";
    let active=true;
    figures.draw(file,canvas).then(()=>{
        if(active)node.replaceChildren(canvas);
    },()=>{
        if(active)node.textContent="Preview unavailable for "+file;
    }).finally(()=>{if(active)view?.requestMeasure();});
    return ()=>{active=false;};
}

class MediaWidget extends WidgetType{
    constructor(readonly from:number,readonly source:string,readonly data:FigureData){super();}
    eq(other:MediaWidget){return this.from===other.from&&this.source===other.source;}
    private cleanup=new WeakMap<HTMLElement,()=>void>();
    destroy(dom:HTMLElement){this.cleanup.get(dom)?.();}
    toDOM(view:EditorView){
        const button=document.createElement("button");
        button.type="button";
        button.className="tex-figure";
        button.title="Edit figure";
        button.setAttribute("aria-label",button.title+" "+this.data.caption);
        const frame=document.createElement("span");
        button.append(frame);
        this.cleanup.set(button,previewFigure(frame,this.data.file,this.data.size,view));
        if(this.data.caption)button.append(this.data.caption);
        button.onmousedown=e=>e.preventDefault();
        button.onclick=()=>{
            const doc=view.state.doc;
            editMedia.current?.({assets:figures.assets(),figure:this.data,restoreFocus:()=>view.focus(),insert:value=>{
                if(view.state.doc!==doc)throw new Error("Document changed. Reopen the editor.");
                if(value===this.source)return;
                view.dispatch({changes:{from:this.from,to:this.from+this.source.length,insert:value},
                    selection:{anchor:this.from+value.length},annotations:isolateHistory.of("full"),scrollIntoView:true});
            }});
        };
        return button;
    }
}
