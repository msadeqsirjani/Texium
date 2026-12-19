import {$, dirty, editor, main, state} from "./context.js";
import {actions} from "./actions.js";
import {lineDialog, selectCase} from "./formatting.js";
import {focusMode} from "./layout.js";
import {palette} from "./menus.js";
import {message} from "./notify.js";
import {viewer} from "./pdf.js";
import {hidePopup, trigger} from "./popup.js";
import {reviewComments} from "./reviews.js";

window.addEventListener("beforeunload", event => {
    if (dirty()) {event.preventDefault();event.returnValue = true;}
});
window.addEventListener("keydown", event => {
    if (document.querySelector("dialog[open]") || document.querySelector(".choiceList")) return;
    if(trigger&&$("menuHost").contains(event.target)){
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
        else if (state.comparing) $("compare").click();
        else message("");
        return;
    }
    if (!event.metaKey && !event.ctrlKey) return;
    if(event.target.closest("textarea,input,select"))return;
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
        const cmd={KeyL:event.shiftKey?lineDialog:null,KeyD:()=>editor.command("deleteLine"),
            Slash:()=>editor.command("toggleLineComment"),KeyU:()=>selectCase(!event.shiftKey)}[event.code];
        if(cmd){event.preventDefault();event.stopPropagation();cmd();return;}
    }
    if(event.shiftKey&&event.code==="KeyM"){event.preventDefault();focusMode();return;}
    if(event.shiftKey&&event.code==="KeyP"){event.preventDefault();palette();return;}
    const action = {k:()=>$("quick").click(),s:actions.save,Enter:actions.compile,f:actions.search,b:actions.bold,i:actions.italic}[event.key];
    if (action) {event.preventDefault(); action();}
},true);
