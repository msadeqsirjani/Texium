import {AddComment,AddPhoto,BookMarked,Bookmark,BreadcrumbFile,Calculator,ChevronDown,Link,List,Omega,SectionLevel,Table2,X} from "../ui/icons";

// Groups marked data-overflow move into the "more" popover, last first, when space runs out.
function Toolbar(){
    return <div className="bar tools" role="toolbar" aria-label="Editor tools">
        <div className="toolGroup">
            <button data-action="undo" data-icon="undo-2" title="Undo"></button>
            <button data-action="redo" data-icon="redo-2" title="Redo"></button>
        </div>
        <div className="toolGroup" data-overflow>
            <button data-action="style" className="style" title="Section heading level"><SectionLevel className="sectionLevel"/><ChevronDown/><span id="styleLabel" className="srOnly">Normal text</span></button>
        </div>
        <div className="toolGroup" data-overflow>
            <button data-action="bold" data-icon="bold" title="Bold"></button>
            <button data-action="italic" data-icon="italic" title="Italic"></button>
        </div>
        <div className="toolGroup" data-overflow>
            <button data-action="math" title="Insert math"><Calculator/></button>
            <button data-action="symbol" title="Insert symbol"><Omega/></button>
        </div>
        <div className="toolGroup">
            <span data-overflow><button data-action="link" title="Insert link"><Link/></button></span>
            <span data-overflow><button data-action="comment" title="Add comment"><AddComment/></button></span>
            <span data-overflow><button data-action="crossReference" title="Insert cross-reference"><Bookmark/></button></span>
            <span data-overflow><button data-action="citation" title="Insert citation"><BookMarked/></button></span>
            <span data-overflow><button data-action="figureMenu" title="Insert figure"><AddPhoto/></button></span>
            <span data-overflow><button data-action="tableMenu" title="Insert table"><Table2/></button></span>
        </div>
        <div className="toolGroup" data-overflow>
            <button data-action="listMenu" title="Insert list"><List/></button>
        </div>
        <button id="moreTools" data-icon="ellipsis" title="More editor toolbar items" aria-expanded="false" hidden></button>
        <div className="toolEnd">
            <div className="toggle"><button id="code" className="active">Code</button><button id="visual" title="Change editor mode: Code / Visual">Visual</button></div>
            <button data-action="search" data-icon="search" title="Search file"></button>
        </div>
    </div>;
}

export function SourcePane(){
    return <section id="editor">
        <Toolbar/>
        <div id="toolOverflow" role="toolbar" aria-label="More editor tools" hidden/>
        <div id="tabs" aria-label="Open files"></div>
        <div id="breadcrumbs"><span id="crumbFolders"/><BreadcrumbFile className="crumbIcon"/><span id="filename">main.tex</span><span id="crumbSection"></span>
            <span className="crumbStatus"><span id="reviewMode"/></span></div>
        <div id="leaseNotice" className="leaseNotice" role="status" hidden/>
        <span id="cursor" className="srOnly"/><span id="state" className="srOnly"/>
        <div id="surface"></div>
        <div id="fileView"/>
        <div id="message" role="status" hidden>
            <button id="closeMessage" title="Dismiss error"><X/></button><div id="messageBody"/>
        </div>
    </section>;
}
