import {useState} from "react";
import {ChevronRight,MessageSquare,ReviewOutline} from "../ui/icons";

function Rail(){
    return <nav className="rail">
        <button data-action="files" data-icon="files" title="File tree"></button>
        <button data-action="projectSearch" data-icon="search" title="Search project"></button>
        <button data-action="outline" data-icon="list-tree" title="File outline"></button>
        <button data-action="comments" title="Review" aria-label="Review"><MessageSquare className="fillIcon"/><ReviewOutline className="lineIcon"/><span id="commentCount" hidden/></button>
        <button data-action="logs" data-icon="error" title="Logs and output files"></button>
        <button data-action="help" data-icon="circle-help" title="Keyboard shortcuts"></button>
        <button data-action="settings" data-icon="settings" title="Editor settings"></button>
    </nav>;
}

// The controller fills the results and moves this panel over the file tree.
function SearchPanel(){
    return <div id="searchPanel" hidden>
        <div className="bar"><strong>Search</strong><button data-icon="x" id="closeSearch" title="Close search"></button></div>
        <div className="controls">
            <div className="toggle"><button id="inFile" className="active">Current file</button><button id="inProject">Project</button></div>
            <div className="field"><input type="search" id="term" aria-label="Find text" placeholder="Find text"/>
                <button id="sensitive" title="Match case" aria-pressed="false">Aa</button>
                <button id="whole" title="Whole word" aria-pressed="false">ab</button></div>
            <input id="replacement" aria-label="Replacement" placeholder="Replace with"/>
            <div className="row"><button id="replaceOne">Replace</button><button id="replaceAll" title="Replace all in the current file">All in file</button></div>
            <div className="row"><small id="hits" role="status"></small><button id="back" data-icon="chevron-up" title="Previous match"></button><button id="forward" data-icon="chevron-down" title="Next match"></button></div>
        </div><div id="results"></div></div>;
}

export function Sidebar(){
    const [tree,setTree]=useState(true);
    const [outline,setOutline]=useState(true);
    return <>
        <Rail/>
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
            <SearchPanel/>
        </aside>
    </>;
}
