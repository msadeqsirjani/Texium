import {ChevronLeft,ChevronRight,SyncToCode,SyncToPdf} from "../ui/icons";
import {Dialogs} from "./dialogs";
import {Header} from "./header";
import {PreviewPane} from "./preview-pane";
import {Sidebar} from "./sidebar";
import {SourcePane} from "./source-pane";

// Static layout of the editor. The controller finds these elements by id and wires them once.
export function EditorPage(){
    return <>
        <Header/>
        <div id="globalAlerts"/>
        <div id="connectionAlerts"/>
        <main>
            <Sidebar/>
            <div className="split" id="sideSplit"><button className="toggler" data-action="files" title="Toggle files"><ChevronLeft/></button></div>
            <SourcePane/>
            <div className="split" id="divider"><button className="toggler" data-action="layout" title="Toggle PDF"><ChevronRight/></button>
                <div className="syncControls">
                    <button data-action="locate" title="Go to code location in PDF"><SyncToPdf/></button>
                    <button data-action="locateSource" title="Go to PDF location in code (Tip: double click on the PDF for best results)"><SyncToCode/></button>
                </div></div>
            <PreviewPane/>
        </main>
        <Dialogs/>
    </>;
}
