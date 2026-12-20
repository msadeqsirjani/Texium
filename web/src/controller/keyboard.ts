import {dirty, editor, state} from "./context";
import {$, main} from "./dom";
import {actions} from "./actions";
import {lineDialog, selectCase} from "./formatting";
import {focusMode} from "./layout";
import {palette} from "./menus";
import {message} from "./notify";
import {compare, viewer} from "./pdf";
import {hidePopup, trigger} from "./popup";
import {reviewComments} from "./reviews";

window.addEventListener("beforeunload", event => {
    if (dirty()) {event.preventDefault();event.returnValue = true;}
});
window.addEventListener("keydown", event => {
    if (document.querySelector("dialog[open]") || document.querySelector(".choiceList")) return;
    if(trigger&&$("menuHost").contains(event.target as Node)){
        if(!event.ctrlKey&&!event.metaKey)return;
        hidePopup();
        editor.focus();
    }
    if(document.fullscreenElement===viewer)return;
    if (event.key === "Escape") {
        if (editor.completing) return;
        if (trigger) { trigger.focus(); hidePopup(); }
        else if (main.classList.contains("searching")) state.finder.close();
        else if (!$("report").hidden) state.panels.logs(false);
        else if (state.comparing) compare();
        else message("");
        return;
    }
    if (!event.metaKey && !event.ctrlKey) return;
    if((event.target as Element).closest("textarea,input,select"))return;
    // A selected table cell handles undo, copy and paste itself. Only let it compile.
    if((event.target as Element).closest(".table-generator")&&!["s","Enter"].includes(event.key))return;
    if(event.altKey&&event.code==="KeyM"){event.preventDefault();reviewComments();return;}
    if (event.altKey && event.code === "KeyJ") {
        event.preventDefault();
        actions.locate();
        return;
    }
    if (event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        actions.projectSearch();
        return;
    }
    if(editor.view.hasFocus){
        const commands:Record<string,(()=>void)|null>={KeyL:event.shiftKey?lineDialog:null,KeyD:()=>editor.command("deleteLine"),
            Slash:()=>editor.command("toggleLineComment"),KeyU:()=>selectCase(!event.shiftKey)};
        const cmd=commands[event.code];
        if(cmd){event.preventDefault();event.stopPropagation();cmd();return;}
    }
    if(event.shiftKey&&event.code==="KeyM"){event.preventDefault();focusMode();return;}
    if(event.shiftKey&&event.code==="KeyP"){event.preventDefault();palette();return;}
    const shortcuts: Record<string, () => void> = {k:actions.jump,s:actions.compile,Enter:actions.compile,f:actions.search,b:actions.bold,i:actions.italic};
    const action = shortcuts[event.key];
    if (action) {event.preventDefault(); action();}
},true);
