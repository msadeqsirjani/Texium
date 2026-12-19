import "./styles/editor.css";
import "./styles/panels.css";
import "./styles/dialogs.css";
import "./styles/toolbar.css";
import "./styles/dashboard.css";
import "./styles/logs.css";
import "./styles/history.css";
import "./styles/review.css";
import "./ui/tooltips";
import {dialogs,type Panel,type Overview} from "./ui/panels";
export {review} from "./review/review";
import {MessageSquare,UserPlus} from "./ui/icons";
import {ThemeButtons} from "./ui/theme";
export {renderMenu} from "./ui/menus";
import {CommandDialog} from "./ui/commands";
export {commandDialog} from "./ui/commands";
import {editMedia} from "./editor/media";
export {figures} from "./editor/media";
import {EquationDialog} from "./editor/equation";
export {editEquation} from "./editor/equation";
import {InsertDialog,type InsertOptions} from "./editor/insert";
import {Underline,List,ListOrdered,Table2,Omega,AddPhoto,ReviewOutline} from "./ui/icons";
export {formattedGroups,listSource} from "./editor/format";
import {Select} from "./ui/select";
import {useImperativeHandle,useRef,useState} from "react";
import {JumpDialog,type JumpOptions} from "./ui/jump";
import {Code,Brush,PictureAsPdf,Preview,Info,Keyboard,BreadcrumbFile} from "./ui/icons";
import {createRoot} from "react-dom/client";
import {flushSync} from "react-dom";
import {ChevronDown, ChevronLeft, ChevronRight, X, Ellipsis, Trash2} from "./ui/icons";
import {Close,ExportDialog,type Exports} from "./ui/dialog";
import {Projects} from "./dashboard/projects";
export {showHistory} from "./history/history";
export {EditorView} from "@codemirror/view";
export {SourceEditor} from "./editor/source";
export {completion} from "./editor/completion";
export {renderFiles} from "./files/files";

function Header(){
return <>
<header>
<button className="logo" title="Projects" aria-label="Texium projects" data-action="projects">
<svg viewBox="0 0 32 32" aria-hidden="true"><path fill="var(--accent)" d="M2 5h28l-4 6H6zM9 13h14l-7 15z"/></svg></button>
<nav id="menus" role="menubar" aria-label="Editor menus">
    {["File","Edit","Insert","View","Format","Help"].map(label=>
        <button key={label} role="menuitem" aria-haspopup="menu" aria-expanded="false">{label}</button>)}
</nav>
<button id="title" data-action="projectMenu" aria-haspopup="menu" aria-expanded="false"><span id="projectName">Project</span><ChevronDown/></button>
<button id="quick" title="Jump to" data-icon="search"><span>Jump to…</span> <kbd>⌘ K</kbd></button>
<div className="right">
<button data-action="history" data-icon="history" title="Version history"></button>
<button data-action="layoutMenu" data-icon="columns-2" title="Layout" aria-haspopup="menu" aria-expanded="false"></button>
<button data-action="mobileMenu" title="More actions"><Ellipsis/></button>
<button data-action="share"><UserPlus/>Share</button>
</div>
</header>
</>;
}

function Sidebar(){
const [tree,setTree]=useState(true);
const [outline,setOutline]=useState(true);
return <>
<nav className="rail">
<button data-action="files" data-icon="files" title="File tree"></button>
<button data-action="projectSearch" data-icon="search" title="Search project"></button>
<button data-action="outline" data-icon="list-tree" title="File outline"></button>
<button data-action="comments" title="Review" aria-label="Review"><MessageSquare className="fillIcon"/><ReviewOutline className="lineIcon"/><span id="commentCount" hidden/></button>
<button data-action="logs" data-icon="error" title="Logs and output files"></button>
<button data-action="help" data-icon="circle-help" title="Keyboard shortcuts"></button>
<button data-action="settings" data-icon="settings" title="Editor settings"></button>
</nav>
<aside>
<div className="bar" id="treeBar">
<button className="disclosure" id="toggleTree" aria-controls="tree" aria-expanded={tree}
    onClick={()=>setTree(!tree)}><ChevronRight/>File tree</button>
<button data-action="save" id="save" data-icon="save" title="Save all files"></button>
<div id="addSlot"/>
<button data-action="files" data-icon="x" title="Close sidebar"></button></div>
<div id="tree" hidden={!tree}/>
<div id="outlineBar" className="bar"><button className="disclosure" id="toggleOutline" aria-controls="outline" aria-expanded={outline}
    onClick={()=>setOutline(!outline)}><ChevronRight/>File outline</button></div>
<div id="outline" hidden={!outline}></div>
<div id="searchPanel" hidden>
<div className="bar"><strong>Search</strong><button data-icon="x" id="closeSearch" title="Close search"></button></div>
<div className="controls">
<div className="toggle"><button id="inFile" className="active">Current file</button><button id="inProject">Project</button></div>
<div className="field"><input type="search" id="term" aria-label="Find text" placeholder="Find text"/>
<button id="sensitive" title="Match case" aria-pressed="false">Aa</button>
<button id="whole" title="Whole word" aria-pressed="false">ab</button></div>
<input id="replacement" aria-label="Replacement" placeholder="Replace with"/>
<div className="row"><button id="replaceOne">Replace</button><button id="replaceAll" title="Replace all in the current file">All in file</button></div>
<div className="row"><small id="hits" role="status"></small><button id="back" data-icon="chevron-up" title="Previous match"></button><button id="forward" data-icon="chevron-down" title="Next match"></button></div>
</div><div id="results"></div></div>
</aside>
</>;
}

function SourcePane(){
return <>
<section id="editor">
<div className="bar tools">
<div className="toggle"><button id="code" className="active">Code<span> Editor</span></button><button id="visual" title="Inline formatting for common LaTeX commands">Visual<span> Editor</span></button></div>
<i></i><button data-action="undo" data-icon="undo-2" title="Undo"></button>
<button data-action="redo" data-icon="redo-2" title="Redo"></button>
<i></i><button data-action="style" className="style" aria-expanded="false"><span id="styleLabel">Normal text</span><ChevronDown/></button><i></i>
<button data-action="bold" data-icon="bold" title="Bold"></button>
<button data-action="italic" data-icon="italic" title="Italic"></button>
<button className="extraStyle" data-action="underline" title="Underline"><Underline/></button>
<button className="listTool" data-action="bullets" title="Bulleted list"><List/></button>
<button className="listTool" data-action="numbered" title="Numbered list"><ListOrdered/></button>
<button className="mediaTool" data-action="table" title="Insert table"><Table2/></button>
<button className="mediaTool" data-action="figure" title="Insert figure"><AddPhoto/></button>
<button className="extraStyle" data-action="equation" title="Insert equation"><Omega/></button>
<button data-action="insert" data-icon="ellipsis" title="Insert" aria-label="More formatting and insert options"></button>
<button data-action="search" data-icon="search" title="Find"></button>
</div>

<div id="tabs" aria-label="Open files"></div>
<div id="breadcrumbs"><BreadcrumbFile className="crumbIcon"/><span id="filename">main.tex</span><span id="crumbSection"></span>
<span className="crumbStatus"><span id="reviewMode"/><button id="cursor" data-action="locate" title="Show current line in PDF (Ctrl/⌘ + Alt + J)"></button><button id="state" data-action="save"></button></span></div>
<div id="surface"></div>
<div id="message" role="status" hidden>
<button id="closeMessage" title="Dismiss error"><X/></button><div id="messageBody"/>
</div>

</section>
</>;
}

function PreviewPane(){
return <>
<section id="viewer">
<div className="bar pdfbar">
<div className="group"><button className="primary" id="compile" disabled>Recompile</button><button className="primary" data-action="compiler" title="Compile options" aria-haspopup="menu" aria-expanded="false" ><ChevronDown/></button></div>
<button id="live" aria-pressed="false" title="Save and compile after a pause in typing" data-icon="zap">Live</button>
<button id="compare" aria-pressed="false" data-icon="git-compare" disabled title="Compile a change to compare with the previous PDF">Compare</button>
<button data-action="logs" id="logsButton" data-icon="file-chart-column" title="Logs and output files"><span id="issues" hidden/></button>
<a id="download" title="Download PDF" data-icon="download" download="main.pdf" hidden></a>
<div className="right">
<button id="prev" data-icon="chevron-up" title="Previous page"></button>
<button id="next" data-icon="chevron-down" title="Next page"></button>
<input id="page" aria-label="Page" defaultValue="1" inputMode="numeric"/><span id="pages">/ –</span>
<i></i><button id="minus" data-icon="minus" title="Zoom out"></button>
<button id="plus" data-icon="plus" title="Zoom in"></button>
<button id="zoom" title="PDF view options" aria-expanded="false"><span id="zoomLabel">Fit width</span><ChevronDown/></button>
</div>
</div>
<div id="review" hidden><div className="toggle" id="versions">
<button data-version="before">Before</button>
<button data-version="diff" className="active">Overlay</button>
<button data-version="after">After</button>
</div><b>Removed</b><b>Added</b><button id="changes">Checking pages…</button><button id="closeReview" title="Close comparison"><X/></button></div>
<div id="pdf"><div id="empty">Compile to preview your document.</div></div>
<section id="report" hidden>
<div className="logTabs" role="tablist" aria-label="Log entries">
<button role="tab" id="diagnostics" data-level="all" className="active">All logs<span className="logCount"/></button>
<button role="tab" data-level="error">Errors<span className="logCount"/></button>
<button role="tab" data-level="warning">Warnings<span className="logCount"/></button>
<button role="tab" data-level="info">Info<span className="logCount"/></button>
<button role="tab" id="raw" data-level="raw">Raw logs</button>
<button id="closeReport" data-icon="x" title="Close logs"></button></div>
<div id="output"></div>
<div className="logActions"><button id="saveLog" data-icon="download" title="Download log" aria-label="Download log"></button><button id="outputFiles" data-icon="files" title="Other logs and files">Other logs and files</button><button id="clearCache" title="Clear cached files"><Trash2/>Clear cached files</button></div></section>
<div className="pdfStatus"><button data-action="logs" id="result" title="Open logs">Preparing PDF…</button><span id="duration"></span></div>
</section>
</>;
}

const categories=[
    ["writing","Editor",Code],["appearance","Appearance",Brush],["compiler","Compiler",PictureAsPdf],
    ["preview","PDF preview",Preview],["overview","Project info",Info],["shortcuts","Shortcuts",Keyboard]
] as const;
const panelCheck:readonly Panel[]=categories.map(([id])=>id);void panelCheck;
const shortcuts=[
    ["Save all files","S"],["Compile","Enter"],["Jump to symbol or file","K"],
    ["Show current line in PDF","Alt J"],["Show suggestions","Space"],
    ["Find in current file","F"],["Search project","Shift F"],["Bold","B"],["Italic","I"],
    ["Undo","Z"],["Redo","Shift Z"],["Command palette","Shift P"],["Go to line","Shift L"],["Focus mode","Shift M"],
    ["Select all","A"],["Add comment","Alt M"],["Toggle comment","/"],["Delete line","D"],["Uppercase","U"],["Lowercase","Shift U"]
];
export {dialogs};
function Dialogs(){
    const [insertion,setInsertion]=useState<InsertOptions>();
    useImperativeHandle(editMedia,()=>setInsertion,[]);
    const [jump,setJump]=useState<JumpOptions>();
    const [downloads,setDownloads]=useState<Exports>();
    const [panel,setPanel]=useState<Panel>("overview");
    const [overview,setOverview]=useState<Overview>();
    const describe=useRef<()=>Overview>(null);
    const prefs=useRef<HTMLDialogElement>(null);
    function changePanel(next:Panel){
        setPanel(next);
        if(next==="overview")setOverview(describe.current?.());
    }
    useImperativeHandle(dialogs,()=>({
        jump:setJump,insert:setInsertion,export:setDownloads,
        settings(next,read){
            describe.current=read;
            flushSync(()=>changePanel(next));
            if(!prefs.current?.open)prefs.current?.showModal();
        }
    }));
    return <>
<div id="menuHost"/>
<CommandDialog/>
<EquationDialog/>
{downloads && <ExportDialog actions={downloads} dismiss={()=>setDownloads(undefined)}/>}
{insertion && <InsertDialog options={insertion} dismiss={()=>{setInsertion(undefined);insertion.restoreFocus?.();}}/>}
{jump && <JumpDialog options={jump} dismiss={()=>setJump(undefined)}/>}
<dialog id="preferences" ref={prefs} aria-label="Project settings">
<div className="dialogTop"><h2>Settings</h2><Close id="done" label="Close settings"/></div>
<div className="prefsLayout">
<nav id="categories">

{categories.map(([id,label,Icon])=><button key={id} data-panel={id} aria-pressed={panel===id}
    className={panel===id?"active":""} onClick={()=>changePanel(id)}><Icon/>{label}</button>)}
</nav>
<section>

<div className="pane" id="overview" hidden={panel!=="overview"}>{overview && <>
    <h3>{overview.name}</h3>
    <div className="stats">{Object.entries(overview.stats).map(([key,value])=>
        <div key={key}><strong>{value}</strong><small>{key}</small></div>)}</div>
    {Object.entries(overview.facts).map(([key,value])=><div className="fact" key={key}>{key}<strong>{value}</strong></div>)}
</>}</div>
<div className="pane" hidden={panel!=="writing"} id="writing">
<label>Indentation<Select aria-label="Indentation" id="indent"><option value="2">2 spaces</option><option value="4">4 spaces</option><option value="8">8 spaces</option></Select></label>
<label><div>Automatic suggestions<small>Suggest code completions while typing.</small></div><input type="checkbox" id="autoSuggest" defaultChecked/></label>
<label><div>Wrap long lines<small>Keep lengthy lines within the editor.</small></div><input type="checkbox" id="wrapLines" defaultChecked/></label>
<label>Fold sections and environments<input type="checkbox" id="folding" defaultChecked/></label>
<label>Auto-close brackets<input type="checkbox" id="pairBrackets"/></label>
<label>Show line numbers<input type="checkbox" id="numbers" defaultChecked/></label>
<label><div>Highlight current line<small>Shade the line containing the cursor.</small></div><input type="checkbox" id="activeLine" defaultChecked/></label>
<label><div>Code check<small>Flag unmatched environments, braces and math while you type.</small></div><input type="checkbox" id="codeCheck" defaultChecked/></label>
<label><div>Spell check<small>Use the browser dictionary for this language.</small></div><Select aria-label="Spell check" id="spelling" defaultValue="off"><option value="off">Off</option><option value="en-US">English (US)</option><option value="en-GB">English (UK)</option><option value="de">German</option><option value="fr">French</option><option value="es">Spanish</option><option value="it">Italian</option><option value="pt">Portuguese</option><option value="nl">Dutch</option></Select></label>
<label><div>Keybindings<small>Work in Vim or Emacs emulation mode.</small></div><Select aria-label="Keybindings" id="keymap" defaultValue="default"><option value="default">None</option><option value="vim">Vim</option><option value="emacs">Emacs</option></Select></label>

</div>
<div className="pane" hidden={panel!=="appearance"} id="appearance">
<div className="fact">Theme<ThemeButtons/></div>
<label>Font size<Select aria-label="Font size" id="size" defaultValue="12">{[10,11,12,13,14,16,18,20,22,24].map(size=><option key={size} value={size}>{size}px</option>)}</Select></label>
<label>Font family<Select aria-label="Font family" id="fontFamily" defaultValue="monaco"><option value="monaco">Monaco / Menlo / Consolas</option><option value="lucida">Lucida / Source Code Pro</option></Select></label>
<label>Line height<Select aria-label="Line height" id="leading" defaultValue="1.6"><option value="1.33">Compact</option><option value="1.6">Normal</option><option value="2">Wide</option></Select></label>
<pre id="sample"><span>\section</span>{"{Methods}"}
We estimate <span>$E = mc^2$</span>.</pre>
</div>
<div className="pane" hidden={panel!=="compiler"} id="compiler">
<label><div>Main document<small>The top-level file that LaTeX compiles.</small></div><Select aria-label="Main document" id="mainFile" defaultValue="main.tex"><option value="main.tex">main.tex</option></Select></label>
<label>TeX engine<Select aria-label="TeX engine" id="engine"><option value="">Project default</option><option value="pdflatex">pdfLaTeX</option><option value="xelatex">XeLaTeX</option><option value="lualatex">LuaLaTeX</option></Select></label>
<label><div>Compile on open<small>Build the PDF when you open this project.</small></div><input type="checkbox" defaultChecked id="onOpen"/></label>
<label><div>Live compilation<small>Save and compile after you pause typing.</small></div><input type="checkbox" id="automatic"/></label>
<label>Typing pause<Select aria-label="Typing pause" id="delay" defaultValue="1200"><option value="600">0.6 seconds</option><option value="1200">1.2 seconds</option><option value="2500">2.5 seconds</option><option value="5000">5 seconds</option></Select></label>
<label><div>Compile mode<small>Draft mode shows images as boxes for faster builds.</small></div><Select aria-label="Compile mode" id="compileMode" defaultValue="normal"><option value="normal">Normal</option><option value="draft">Fast (draft)</option></Select></label>
<label><div>Stop on first error<small>Turn off to view the PDF that LaTeX produces despite errors.</small></div><input type="checkbox" defaultChecked id="stopOnError"/></label>
<label>Open report on error<input type="checkbox" defaultChecked id="showErrors"/></label>
<p>Live saves edited files before compiling the main document. These settings apply to the web editor.</p>
</div>
<div className="pane" hidden={panel!=="preview"} id="preview">
<label>Default view<Select aria-label="Default view" id="sizing"><option value="width">Fit width</option><option value="page">Fit page</option><option value="actual">100%</option></Select></label>
<label>Page background<Select aria-label="Page background" id="paper"><option value="mist">Mist</option><option value="slate">Slate</option><option value="warm">Parchment</option></Select></label>
<label>Page spacing<Select aria-label="Page spacing" id="gap" defaultValue="15"><option value="6">Compact</option><option value="15">Regular</option><option value="32">Wide</option></Select></label>
</div>
<div className="pane" id="shortcuts" hidden={panel!=="shortcuts"}>
{shortcuts.map(([label,key])=><div className="fact" key={key}>{label}<kbd>{/Mac/.test(navigator.platform)?"⌘ ":"Ctrl "}{key}</kbd></div>)}
</div>
<footer hidden={panel==="overview"||panel==="shortcuts"}><span id="prefStatus" role="status"></span><button id="resetPrefs">Reset section</button></footer>
</section></div></dialog>
</>;
}

function Editor(){return <>
<Header/>
<main>
<Sidebar/>
<div className="split" id="sideSplit"><button data-action="files" title="Toggle files"><ChevronLeft/></button></div>
<SourcePane/>
<div className="split" id="divider"><button data-action="layout" title="Toggle PDF"><ChevronRight/></button></div>
<PreviewPane/>
</main>
<Dialogs/>
</>}



const key = location.hash.slice(1);
if(key){
    sessionStorage.setItem("session",key);
    history.replaceState(null,"",location.pathname+location.search);
}
const root=createRoot(document.getElementById("app")!);
if(new URLSearchParams(location.search).has("project")){
    flushSync(()=>root.render(<Editor/>));
    import("./controller/editor.js");
}else{
    document.title="Projects · Texium";
    root.render(<Projects/>);
}
