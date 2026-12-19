import {ChevronLeft,ChevronRight} from "../ui/icons";
import {Dialogs} from "./dialogs";
import {Header} from "./header";
import {PreviewPane} from "./preview-pane";
import {Sidebar} from "./sidebar";
import {SourcePane} from "./source-pane";

// Static layout of the editor. The controller finds these elements by id and wires them once.
export function EditorPage(){
    return <>
        <Header/>
        <main>
            <Sidebar/>
            <div className="split" id="sideSplit"><button data-action="files" title="Toggle files"><ChevronLeft/></button></div>
            <SourcePane/>
            <div className="split" id="divider"><button data-action="layout" title="Toggle PDF"><ChevronRight/></button></div>
            <PreviewPane/>
        </main>
        <Dialogs/>
    </>;
}
