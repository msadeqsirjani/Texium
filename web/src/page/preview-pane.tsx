import {ChevronDown,Trash2,X} from "../ui/icons";

function Toolbar(){
    return <div className="bar pdfbar">
        <div className="group"><button className="primary" id="compile" disabled>Recompile</button><button className="primary" data-action="compiler" title="Compile options" aria-haspopup="menu" aria-expanded="false" ><ChevronDown/></button></div>
        <button data-action="logs" id="logsButton" data-icon="file-chart-column" title="Logs and output files"><span id="issues" hidden/></button>
        <a id="download" title="Download PDF" data-icon="download" download="main.pdf" hidden></a>
        <div className="right">
            <button id="prev" data-icon="chevron-up" title="Previous page"></button>
            <button id="next" data-icon="chevron-down" title="Next page"></button>
            <input id="page" aria-label="Page" defaultValue="1" inputMode="numeric"/><span id="pages">/ –</span>
            <button id="minus" data-icon="minus" title="Zoom out"></button>
            <button id="plus" data-icon="plus" title="Zoom in"></button>
            <button id="zoom" title="PDF zoom level" aria-expanded="false"><span id="zoomLabel">Fit width</span><span className="caret"/></button>
        </div>
    </div>;
}

// Two successful builds side by side or overlaid.
function Comparison(){
    return <div id="review" hidden>
        <div className="toggle" id="versions">
            <button data-version="before">Before</button>
            <button data-version="diff" className="active">Overlay</button>
            <button data-version="after">After</button>
        </div>
        <b>Removed</b><b>Added</b><button id="changes">Checking pages…</button><button id="closeReview" title="Close comparison"><X/></button>
    </div>;
}

function Logs(){
    return <section id="report" hidden>
        <div className="logTabs" role="tablist" aria-label="Log entries">
            <button role="tab" id="diagnostics" data-level="all" className="active">All logs<span className="logCount"/></button>
            <button role="tab" data-level="error">Errors<span className="logCount"/></button>
            <button role="tab" data-level="warning">Warnings<span className="logCount"/></button>
            <button role="tab" data-level="info">Info<span className="logCount"/></button>
            <button role="tab" id="raw" data-level="raw">Raw logs</button>
            <button id="closeReport" data-icon="x" title="Close logs"></button></div>
        <div id="output"></div>
        <div className="logActions"><button id="saveLog" data-icon="download" title="Download log" aria-label="Download log"></button><button id="outputFiles" data-icon="files" title="Other logs and files">Other logs and files</button><button id="clearCache" title="Clear cached files"><Trash2/>Clear cached files</button></div></section>;
}

export function PreviewPane(){
    return <section id="viewer">
        <Toolbar/>
        <Comparison/>
        <div id="previewNotice" role="status" hidden>Showing the last compiled PDF</div>
        <div id="pdf"><div id="empty">Compile to preview your document.</div></div>
        <Logs/>
        <div className="srOnly" role="status"><span id="result">Preparing PDF…</span> <span id="duration"></span></div>
    </section>;
}
