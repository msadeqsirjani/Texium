import {completion} from "../editor/completion";
import {dialogs} from "../ui/panels";
import {search} from "./search.js";
import {workspace} from "./workspace.js";
import {$, editor, files, request, state} from "./context.js";
import {actions} from "./actions.js";
import {clearCache, outputFiles, run, settingsChanged, stopBuild} from "./build.js";
import {goTo, openFile, tree} from "./documents.js";
import {updateView} from "./layout.js";
import {report, result} from "./notify.js";
import {attachReview, refreshReviews} from "./reviews.js";
import "./keyboard.js";

for(const node of document.querySelectorAll('[data-action="style"],[data-action="insert"],[data-action="mobileMenu"],#zoom')){
    node.setAttribute("aria-haspopup","menu");
    node.setAttribute("aria-expanded","false");
}
document.querySelectorAll("[data-action]").forEach(node => node.onclick = () => actions[node.dataset.action](node));
$("compile").onclick = () => state.running ? stopBuild() : actions.compile();
try {
    state.project = await (await request("project")).json();
    $("projectName").textContent = state.project.name;
    document.title = state.project.name + " · Texium";
    state.panels = workspace({dialogs,editor,request,project:state.project,files,goTo,apply:settingsChanged,report,clearCache,outputFiles});
    state.suggestions = completion({project:state.project,editor,files,active:()=>state.active,automatic:()=>$("autoSuggest").checked,
        read:async index=>(await request("source","GET",undefined,index)).text()});
    state.finder = search({editor,project:state.project,files,request,active:()=>state.active,openFile,report});
    tree();
    updateView();
    attachReview();
    await openFile(0);
    refreshReviews().catch(report);
    window.addEventListener("focus",()=>refreshReviews().catch(report));
    const requestedFile=new URLSearchParams(location.search).get("file");
    const requestedIndex=state.project.files.indexOf(requestedFile);
    if(requestedIndex>0)await openFile(requestedIndex);
    if ($("onOpen").checked) await run(true);
    else result("Ready to compile", "pending");
} catch (error) {
    if (!state.project && error.response?.status===404) location.replace("/");
    else report(error);
}
