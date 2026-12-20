import {mathHover} from "./equation";
import {Compartment,StateField,StateEffect,EditorState,Prec,type Extension,type Text} from "@codemirror/state";
import {Decoration,type DecorationSet,EditorView,highlightActiveLine,highlightActiveLineGutter,keymap,lineNumbers,drawSelection} from "@codemirror/view";
import {selectAll,indentMore,indentLess,toggleLineComment,deleteLine,defaultKeymap,history,historyKeymap,indentWithTab,isolateHistory,undo,redo,undoDepth,redoDepth} from "@codemirror/commands";
import {bracketMatching,foldGutter,foldKeymap,foldService,HighlightStyle,indentUnit,StreamLanguage,syntaxHighlighting} from "@codemirror/language";
import {acceptCompletion,autocompletion,closeBrackets,closeBracketsKeymap,completionStatus,closeCompletion,startCompletion,type CompletionSource} from "@codemirror/autocomplete";
import {stex} from "@codemirror/legacy-modes/mode/stex";
import {tags} from "@lezer/highlight";
import {visualEditing} from "./visual";
import {linter,lintGutter,forceLinting,type Diagnostic} from "@codemirror/lint";
import {vim} from "@replit/codemirror-vim";
import {emacs} from "@replit/codemirror-emacs";
import {checkLatex} from "./lint";
import {trackChanges,tracking} from "./track";

type Position={line:number;ch:number};
export type EditorOptions={numbers:boolean;wrapLines:boolean;activeLine:boolean;indent:string;folding:boolean;pairBrackets:boolean;
    keymap?:string;spelling?:string;codeCheck?:boolean;fontFamily?:string};
const relint=StateEffect.define<null>();
export type BuildIssue={line:number;message:string;severity:"error"|"warning"};
const fonts:Record<string,string>={
    monaco:"Monaco, Menlo, 'Ubuntu Mono', Consolas, monospace",
    lucida:"'Lucida Console', 'Source Code Pro', monospace"
};

const latex=StreamLanguage.define(stex);
// Token colors follow the default light source theme of hosted LaTeX editors.
const colors=HighlightStyle.define([
    {tag:[tags.tagName,tags.standard(tags.name)],color:"var(--tok-command)"},
    {tag:tags.atom,color:"var(--tok-argument)"},
    {tag:[tags.keyword,tags.special(tags.variableName),tags.string],color:"var(--tok-math)"},
    {tag:tags.comment,color:"var(--tok-comment)"},
    {tag:tags.invalid,color:"var(--tok-invalid)",backgroundColor:"var(--tok-invalid-bg)"}
]);

// Index each immutable document once, including nested environments.
const folds=new WeakMap<Text,Map<number,{from:number;to:number}>>();
function indexFolds(doc:Text){
    const result=new Map<number,{from:number;to:number}>();
    const headings:Array<{level:number;end:number}>=[];
    const envs:Array<{name:string;end:number}>=[];
    function finish(level:number,to:number){
        while(headings.length && headings[headings.length-1].level>=level){
            const from=headings.pop()!.end;
            if(to>from)result.set(from,{from,to});
        }
    }
    let end=0;
    for(const row of doc.iterLines()){
        const from=end;
        end=from+row.length+1;
        const match=/^\s*\\(begin|end|chapter|section|subsection|subsubsection)\*?\{([^{}]*)\}/.exec(row);
        if(!match)continue;
        const [,kind,name]=match;
        if(kind==="begin"){
            if(!row.includes("\\end{"+name+"}"))envs.push({name,end:end-1});
        }else if(kind==="end"){
            if(name==="document")finish(0,from-1);
            if(envs.at(-1)?.name===name){
                const start=envs.pop()!.end;
                if(from-1>start)result.set(start,{from:start,to:from-1});
            }
        }else if(!envs.some(e=>/^(verbatim\*?|minted|lstlisting)$/.test(e.name))){
            const level=["chapter","section","subsection","subsubsection"].indexOf(kind);
            finish(level,from-1);
            headings.push({level,end:end-1});
        }
    }
    finish(0,doc.length);
    folds.set(doc,result);
    return result;
}
const latexFolds=foldService.of((state,_start,end)=>(folds.get(state.doc)??indexFolds(state.doc)).get(end)??null);

export class SourceBuffer{
    constructor(public state:EditorState){}
    get text(){return this.state.doc;}
    getValue(){return this.text.toString();}
    isClean(saved:Text){return this.text.eq(saved);}
}

type ReviewAnchor={line:number;column?:number;quote:string;active?:boolean};
const reviewMarks=StateEffect.define<DecorationSet>();
const reviewField=StateField.define<DecorationSet>({
    create:()=>Decoration.none,
    update(marks,tr){
        for(const effect of tr.effects)if(effect.is(reviewMarks))return effect.value;
        return marks.map(tr.changes);
    },
    provide:field=>EditorView.decorations.from(field)
});
function locate(doc:Text,source:string,{line,column=0,quote}:ReviewAnchor){
    const row=doc.line(Math.min(line,doc.lines));
    const start=Math.min(row.to,row.from+column);
    if(!quote||source.startsWith(quote,start))return start;
    const next=source.indexOf(quote,start),previous=source.lastIndexOf(quote,start);
    return previous>=0&&(next<0||start-previous<next-start)?previous:next;
}

export class SourceEditor{
    locateReview(anchor:ReviewAnchor){
        const doc=this.view.state.doc;
        return locate(doc,doc.toString(),anchor);
    }
    markReviews(anchors:ReviewAnchor[]){
        const doc=this.view.state.doc,source=anchors.length?doc.toString():"";
        const marks=anchors.flatMap(anchor=>{
            const from=locate(doc,source,anchor);
            if(from<0)return [];
            return anchor.quote
                ?[Decoration.mark({class:anchor.active?"reviewQuote active":"reviewQuote"}).range(from,from+anchor.quote.length)]
                :[Decoration.line({class:anchor.active?"reviewLine active":"reviewLine"}).range(doc.lineAt(from).from)];
        });
        this.view.dispatch({effects:reviewMarks.of(Decoration.set(marks,true))});
    }
    readonly view:EditorView;
    private current?:SourceBuffer;
    get buffer(){return this.current;}
    private options=new Compartment();
    private trackingConf=new Compartment();
    private readOnlyConf=new Compartment();
    private trackingValue={enabled:false,author:"Local author"};
    private viewing=false;
    // Someone else is editing the open file on a server.
    private locked=false;
    setLocked(locked:boolean){
        if(locked===this.locked)return;
        this.locked=locked;
        if(this.current)this.view.dispatch({effects:this.modeEffects()});
    }
    private modeEffects(){
        return [this.trackingConf.reconfigure(tracking.of(this.trackingValue)),
            // Commands and widgets change the document by transactions, so refuse those too.
            this.readOnlyConf.reconfigure(this.viewing||this.locked?[EditorState.readOnly.of(true),EditorView.editable.of(false),EditorState.changeFilter.of(()=>false)]:[])];
    }
    // Editing, reviewing (tracked changes) or viewing (read-only), as in hosted editors.
    setMode(mode:"editing"|"reviewing"|"viewing",author:string){
        this.trackingValue={enabled:mode==="reviewing",author};
        this.viewing=mode==="viewing";
        if(this.current)this.view.dispatch({effects:this.modeEffects()});
    }
    private visual=new Compartment();
    private settings:Extension=[];
    private visualMode=false;
    private mathPreview=true;
    private mode(){return this.visualMode?visualEditing:this.mathPreview?mathHover:[];}
    previewMath(enabled:boolean){this.mathPreview=enabled;this.setVisual(this.visualMode);}
    private listeners={changes:new Set<()=>void>(),cursorActivity:new Set<()=>void>(),geometry:new Set<()=>void>()};
    suggest:CompletionSource=()=>null;
    issues:(buffer:SourceBuffer)=>BuildIssue[]=()=>[];
    checkable:(buffer:SourceBuffer)=>boolean=()=>true;
    private codeCheck=true;
    private diagnose(view:EditorView):Diagnostic[]{
        const doc=view.state.doc;
        const found=this.codeCheck&&this.current&&this.checkable(this.current)?checkLatex(doc.toString()):[];
        for(const issue of this.current?this.issues(this.current):[]){
            if(issue.line<1||issue.line>doc.lines)continue;
            const row=doc.line(issue.line);
            found.push({from:row.from,to:row.from,severity:issue.severity,message:issue.message,source:"Compiler"});
        }
        return found;
    }
    refreshDiagnostics(){
        if(!this.current)return;
        this.view.dispatch({effects:relint.of(null)});
        forceLinting(this.view);
    }
    constructor(parent:HTMLElement){
        this.view=new EditorView({parent,state:EditorState.create({extensions:EditorState.readOnly.of(true)})});
    }
    createBuffer(text:string){
        const buffer=new SourceBuffer(EditorState.create({doc:text,extensions:[
            lintGutter(),reviewField,trackChanges,latex,this.trackingConf.of([]),this.readOnlyConf.of([]),EditorState.languageData.of(()=>[{commentTokens:{line:"%"}}]),syntaxHighlighting(colors),history(),drawSelection(),bracketMatching(),
            this.options.of(this.settings),this.visual.of(this.mode()),
            EditorView.contentAttributes.of({"aria-label":"LaTeX source"}),
            linter(view=>this.diagnose(view),{delay:400,
                needsRefresh:update=>update.transactions.some(tr=>tr.effects.some(effect=>effect.is(relint)))}),
            autocompletion({override:[context=>this.suggest(context)],activateOnTypingDelay:55,interactionDelay:0,icons:false}),
            Prec.high(keymap.of([{key:"Tab",run:acceptCompletion},{key:"Mod-Space",run:startCompletion}])),
            keymap.of([...defaultKeymap,...historyKeymap,...foldKeymap,indentWithTab]),
            EditorView.updateListener.of(update=>{
                buffer.state=update.state;
                if(update.docChanged)for(const fn of this.listeners.changes)fn();
                if(update.docChanged||update.selectionSet)for(const fn of this.listeners.cursorActivity)fn();
                if(update.geometryChanged||update.heightChanged)for(const fn of this.listeners.geometry)fn();
            })
        ]}));
        return buffer;
    }
    configure(settings:EditorOptions){
        const width=Number(settings.indent);
        const spelling=settings.spelling&&settings.spelling!=="off"?settings.spelling:"";
        this.codeCheck=settings.codeCheck!==false;
        this.view.dom.style.fontFamily=fonts[settings.fontFamily??"monaco"]??fonts.monaco;
        this.settings=[
            settings.keymap==="vim"?Prec.highest(vim()):settings.keymap==="emacs"?Prec.highest(emacs()):[],
            EditorView.contentAttributes.of(spelling?{spellcheck:"true",lang:spelling}:{spellcheck:"false"}),
            settings.numbers?lineNumbers():[],
            settings.activeLine?[highlightActiveLine(),highlightActiveLineGutter()]:[],
            settings.wrapLines?EditorView.lineWrapping:[],
            settings.folding?[latexFolds,foldGutter({openText:"⌄",closedText:"›"})]:[],
            settings.pairBrackets?[closeBrackets(),Prec.high(keymap.of(closeBracketsKeymap))]:[],
            EditorState.tabSize.of(width),indentUnit.of(" ".repeat(width))
        ];
        if(this.current){
            this.view.dispatch({effects:[this.options.reconfigure(this.settings),relint.of(null)]});
            forceLinting(this.view);
        }
    }
    setVisual(enabled:boolean){
        this.visualMode=enabled;
        if(this.current)this.view.dispatch({effects:this.visual.reconfigure(this.mode())});
    }
    open(buffer:SourceBuffer){
        closeCompletion(this.view);
        if(buffer===this.current)return;
        this.current=buffer;
        buffer.state=buffer.state.update({effects:[
            this.options.reconfigure(this.settings),this.visual.reconfigure(this.mode()),...this.modeEffects()
        ]}).state;
        this.view.setState(buffer.state);
        this.view.dispatch({effects:EditorView.scrollIntoView(buffer.state.selection.main.head,{y:"nearest"})});
    }
    on(event:keyof typeof this.listeners,fn:()=>void){this.listeners[event].add(fn);}
    command(name:"selectAll"|"indentMore"|"indentLess"|"toggleLineComment"|"deleteLine"){
        this.view.focus();
        return {selectAll,indentMore,indentLess,toggleLineComment,deleteLine}[name](this.view);
    }
    get state(){return this.view.state;}
    get completing(){return !!completionStatus(this.state);}
    getValue(){return this.state.doc.toString();}
    getLine(n:number){return this.state.doc.line(n+1).text;}
    lastLine(){return this.state.doc.lines-1;}
    indexFromPos(pos:Position){
        const row=this.state.doc.line(Math.min(this.lastLine(),Math.max(0,pos.line))+1);
        return row.from+Math.min(row.length,Math.max(0,pos.ch));
    }
    getCursor(which:"head"|"from"|"to"="head"){
        const index=this.state.selection.main[which],row=this.state.doc.lineAt(index);
        return {line:row.number-1,ch:index-row.from};
    }
    getSelection(){const {from,to}=this.state.selection.main;return this.state.sliceDoc(from,to);}
    somethingSelected(){return !this.state.selection.main.empty;}
    setSelection(a:Position,b:Position){
        this.view.dispatch({selection:{anchor:this.indexFromPos(a),head:this.indexFromPos(b)},scrollIntoView:true});
    }
    setCursor(line:number,ch:number){this.setSelection({line,ch},{line,ch});}
    replaceRange(insert:string,a:Position,b:Position){
        const from=this.indexFromPos(a),to=this.indexFromPos(b);
        this.view.dispatch({changes:{from,to,insert},selection:{anchor:from+insert.length},annotations:isolateHistory.of("full")});
    }
    replaceSelected(insert:string,start:number,length:number){
        const {from,to}=this.state.selection.main;
        this.view.dispatch({changes:{from,to,insert},selection:{anchor:from+start,head:from+start+length},
            annotations:isolateHistory.of("full"),scrollIntoView:true});
    }
    scrollIntoView(pos:Position,margin:number){
        this.view.dispatch({effects:EditorView.scrollIntoView(this.indexFromPos(pos),{yMargin:margin})});
    }
    historySize(){return {undo:undoDepth(this.state),redo:redoDepth(this.state)};}
    undo(){undo(this.view);}
    redo(){redo(this.view);}
    focus(){this.view.focus();}
    refresh(){this.view.requestMeasure();}
}
