import {editor, files, request, state} from "./context.js";
import {actions} from "./actions.js";
import {openFile} from "./documents.js";

export function historyData() {
    const index = state.active, file = files.get(index);
    if (!file) return;
    const {undo,redo} = editor.historySize();
    const current = file.doc.getValue();
    return {
        project:state.project.name,paths:state.project.files,
        select:async next=>{
            if(!await openFile(next))throw Error("Unable to open this file.");
            return historyData();
        },
        labels:async ()=>(await request("history/labels","GET",undefined,index)).json(),
        label:async (id,name)=>{await request("history/"+id+"/label","PUT",name,index);},
        path:state.project.files[index],current,live:state.live,dirty:!file.doc.isClean(file.generation),
        undo:undo ? actions.undo : undefined,redo:redo ? actions.redo : undefined,
        list:async ()=>(await request("history","GET",undefined,index)).json(),
        read:async id=>(await request(id ? "history/"+id : "source","GET",undefined,index)).text(),
        restore:text=>{
            if (state.busy || files.get(state.active)!==file || !file.doc.isClean(file.generation) || file.doc.getValue()!==current)
                throw Error("The editor changed or is busy. Reopen history and try again.");
            editor.replaceRange(text,{line:0,ch:0},{line:editor.lastLine(),ch:Infinity});
            editor.setCursor(0,0);
        }
    };
}
