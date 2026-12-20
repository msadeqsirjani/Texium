import {readFigure} from "./media";
import {readTable} from "../table/parse";
import {TabularWidget,TableErrorWidget} from "../table/widget";
import {StateField,Prec,type Range,type Text} from "@codemirror/state";
import {Decoration,EditorView,keymap,WidgetType} from "@codemirror/view";
import {Equation,formulas} from "./equation";
import {formattedGroups} from "./format";

class Marker extends WidgetType{
    constructor(readonly label:string){super();}
    eq(other:Marker){return this.label===other.label;}
    toDOM(){
        const span=document.createElement("span");
        span.className="tex-marker";
        span.textContent=this.label;
        return span;
    }
}

// Keep the original source in the document. Only command delimiters and
// list markers are atomic, so styled text stays editable character by character.
function visualRanges(doc:Text){
    const tokens:Range<Decoration>[]=[];
    const styles:Range<Decoration>[]=[];
    const lists:{name:string;count:number}[]=[];
    const items=new Set<number>();
    let literal=false,offset=0,mediaEnd=0;
    let displayStart:{from:number;open:"\\["|"$$"}|undefined;
    const displays:Range<Decoration>[]=[];
    const tables:Range<Decoration>[]=[];
    let source:string|undefined,tableStart:number|undefined;
    for(const row of doc.iterLines()){
        const start=offset;
        offset+=row.length+1;
        if(start<mediaEnd)continue;
        if(/^\s*\\begin\{(verbatim\*?|lstlisting|minted)\}/.test(row))literal=true;
        if(literal){
            if(/^\s*\\end\{(verbatim\*?|lstlisting|minted)\}/.test(row))literal=false;
            continue;
        }
        if(displayStart){
            const {from,open}=displayStart;
            const close=open==="$$"?"$$":"\\]";
            if(row.trim()===close){
                const to=start+row.indexOf(close)+close.length;
                const body=doc.sliceString(from+open.length,to-close.length);
                if(body.trim())displays.push(Decoration.replace({widget:new Equation({from,to,open,body})}).range(from,to));
                displayStart=undefined;
                continue;
            }
            if(!row.trim()||row.includes("\\end{document}"))displayStart=undefined;
            else continue;
        }
        const code=row.replace(/(\\[\\%])|%.*/g,"$1");
        const environment=/^\s*\\(begin|end)\{table\*?\}/.exec(code);
        if(environment)tableStart=environment[1]==="begin"?start+row.indexOf("\\"):undefined;
        if(environment||tableStart!==undefined&&/^\s*\\(?:centering|label\{[^}]*\})\s*$/.test(code))
            styles.push(Decoration.mark({class:"tex-list-boundary"}).range(start,start+row.length));
        const tabular=/\\begin\s*\{(?:tabular[*x]?|xltabular|longtable)\}/.exec(code);
        if(tabular){
            const from=start+tabular.index;
            try{
                const table=readTable(source??=doc.toString(),from,tableStart);
                // A table on its own lines replaces them completely.
                const last=doc.lineAt(table.tabular.to);
                const whole=!row.slice(0,tabular.index).trim()&&!doc.sliceString(table.tabular.to,last.to).trim();
                mediaEnd=whole?last.to:table.tabular.to;
                tables.push(Decoration.replace({widget:new TabularWidget(table),block:true}).range(whole?start:from,mediaEnd));
                continue;
            }catch{
                tables.push(Decoration.widget({widget:new TableErrorWidget(),block:true,side:-1}).range(start));
            }
        }
        const media=row==="\\begin{figure}[htbp]"?readFigure(doc,start):undefined;
        if(media){
            mediaEnd=start+media.source.length;
            tokens.push(Decoration.replace({widget:media}).range(start,mediaEnd));
            continue;
        }
        const delimiter=row.trim();
        if(delimiter==="\\["||delimiter==="$$"){
            displayStart={from:start+row.indexOf(delimiter),open:delimiter};
            continue;
        }
        const boundary=/^\s*\\(begin|end)\{(enumerate|itemize)\}\s*$/.exec(row);
        if(boundary){
            if(boundary[1]==="begin")lists.push({name:boundary[2],count:0});
            else if(lists.at(-1)?.name===boundary[2])lists.pop();
            styles.push(Decoration.mark({class:"tex-list-boundary"}).range(start,start+row.length));
            continue;
        }
        const list=lists.at(-1);
        const item=list && /^(\s*)\\item(?=\s|$)/.exec(row);
        if(list&&item){
            const label=list.name==="itemize"?"•":(++list.count)+".";
            const from=start+item[1].length;
            tokens.push(Decoration.replace({widget:new Marker(label)}).range(from,from+5));
            items.add(start);
        }
        const math=formulas(row,start);
        for(const formula of math){
            tokens.push(Decoration.replace({widget:new Equation(formula)}).range(formula.from,formula.to));
        }
        for(const g of formattedGroups(row)){
            if(math.some(f=>(start+g.start>=f.from&&start+g.start<f.to)||(start+g.to>=f.from&&start+g.to<f.to)))continue;
            if(g.from===g.to)continue;
            tokens.push(Decoration.replace({}).range(start+g.start,start+g.from),
                Decoration.replace({}).range(start+g.to,start+g.to+1));
            styles.push(Decoration.mark({class:"tex-"+g.style}).range(start+g.from,start+g.to));
        }
    }
    return {items,tokens:Decoration.set([...tokens,...displays,...tables],true),styles:Decoration.set(styles,true)};
}

const visualField=StateField.define({
    create:state=>visualRanges(state.doc),
    update:(value,tr)=>tr.docChanged?visualRanges(tr.newDoc):value,
    provide:field=>[
        EditorView.decorations.from(field,value=>value.styles),
        EditorView.decorations.from(field,value=>value.tokens),
        EditorView.atomicRanges.of(view=>view.state.field(field).tokens)
    ]
});

function continueList(view:EditorView){
    const {state}=view;
    const cursor=state.selection.main;
    if(!cursor.empty)return false;
    const line=state.doc.lineAt(cursor.head);
    if(!state.field(visualField).items.has(line.from))return false;
    const indent=line.text.match(/^\s*/)![0];
    if(cursor.head<line.from+indent.length+5)return false;
    if(line.text.trim()==="\\item"&&line.number<state.doc.lines){
        const end=state.doc.line(line.number+1);
        if(/^\s*\\end\{(?:itemize|enumerate)\}\s*$/.test(end.text)){
            const insert=end.text+"\n";
            view.dispatch({changes:{from:line.from,to:end.to,insert},selection:{anchor:line.from+insert.length},
                userEvent:"input.type",scrollIntoView:true});
            return true;
        }
    }
    const insert="\n"+indent+"\\item ";
    view.dispatch({changes:{from:cursor.head,insert},selection:{anchor:cursor.head+insert.length},
        userEvent:"input.type",scrollIntoView:true});
    return true;
}

export const visualEditing=[visualField,Prec.high(keymap.of([{key:"Enter",run:continueList}]))];
