import {AddPhoto,BreadcrumbFile,ChevronDown,List,ListOrdered,Omega,Table2,Underline,X} from "../ui/icons";

function Toolbar(){
    return <div className="bar tools">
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
    </div>;
}

export function SourcePane(){
    return <section id="editor">
        <Toolbar/>
        <div id="tabs" aria-label="Open files"></div>
        <div id="breadcrumbs"><BreadcrumbFile className="crumbIcon"/><span id="filename">main.tex</span><span id="crumbSection"></span>
            <span className="crumbStatus"><span id="reviewMode"/><button id="cursor" data-action="locate" title="Show current line in PDF (Ctrl/⌘ + Alt + J)"></button><button id="state" data-action="save"></button></span></div>
        <div id="surface"></div>
        <div id="message" role="status" hidden>
            <button id="closeMessage" title="Dismiss error"><X/></button><div id="messageBody"/>
        </div>
    </section>;
}
