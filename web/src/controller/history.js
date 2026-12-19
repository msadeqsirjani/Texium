import {editor, files, request, state} from "./context.js";
import {openFile} from "./documents.js";

// Project history for the history screen: every file's saved versions in one timeline.
export function historyData() {
    if (!files.has(state.active)) return;
    const open = index => files.has(index) ? files.get(index) : undefined;
    return {
        project:state.project.name,paths:state.project.files,active:state.active,
        current:index => open(index)?.doc.getValue(),
        dirty:index => { const file = open(index); return !!file && !file.doc.isClean(file.generation); },
        timeline:async ()=>(await request("history/project")).json(),
        read:async (index,id)=>(await request(id ? "history/"+id : "source","GET",undefined,index)).text(),
        labels:async index=>(await request("history/labels","GET",undefined,index)).json(),
        label:async (index,id,name)=>{await request("history/"+id+"/label","PUT",name,index,undefined,"");},
        // Restoring opens the file if needed and replaces its text as one undoable edit.
        restore:async (index,text)=>{
            if (state.busy) throw Error("Wait for the current operation to finish.");
            if (index !== state.active && !await openFile(index)) throw Error("Unable to open this file.");
            const file = files.get(index);
            if (!file.doc.isClean(file.generation)) throw Error("Save your edits before restoring a version.");
            editor.replaceRange(text,{line:0,ch:0},{line:editor.lastLine(),ch:Infinity});
            editor.setCursor(0,0);
        }
    };
}
