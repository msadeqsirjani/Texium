import {followProject} from "./events";
import {showOnlineUsers} from "./presence";
import {showConnectionNotice} from "../live/connection-notice";
import {applyRole,permissions} from "./permissions";
import {completion} from "../editor/completion";
import {dialogs} from "../ui/panels";
import {search} from "./search";
import {workspace} from "./workspace";
import {editor, files, request, state} from "./context";
import {$, all} from "./dom";
import {actions} from "./actions";
import {clearCache, compile, outputFiles, settingsChanged, stopBuild} from "./build";
import {goTo, openFile, tree} from "./documents";
import {updateView} from "./layout";
import {report, result} from "./notify";
import {attachReview, refreshReviews} from "./reviews";
import {attachToolbar} from "./toolbar";
import {responseOf} from "./types";
import "./keyboard";

for(const node of document.querySelectorAll('[data-action="style"],[data-action="math"],[data-action="figureMenu"],[data-action="listMenu"],[data-action="tableMenu"],[data-action="mobileMenu"],#zoom')){
    node.setAttribute("aria-haspopup","menu");
    node.setAttribute("aria-expanded","false");
}
const runAction = (node: HTMLElement) => actions[node.dataset.action as keyof typeof actions](node);
for (const node of all("[data-action]")) node.onclick = () => runAction(node);
attachToolbar(runAction);
$("compile").onclick = () => state.running ? stopBuild() : actions.compile();
let loaded = () => {};
followProject(new Promise<void>(done => loaded = done));
try {
    state.project = await (await request("project")).json();
    applyRole(state.project.role,state.project.user);
    // The main document and compiler belong to the project, so only roles that can edit change them.
    if(!permissions.write)for(const id of ["mainFile","engine","compileMode","stopOnError"])($(id) as HTMLInputElement).disabled=true;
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
    showConnectionNotice($("connectionAlerts"));
    showOnlineUsers($("onlineUsers"));
    loaded();
    window.addEventListener("focus",()=>refreshReviews().catch(report));
    const requestedFile=new URLSearchParams(location.search).get("file");
    const requestedIndex=state.project.files.indexOf(requestedFile ?? "");
    if(requestedIndex>0)await openFile(requestedIndex);
    if ($("onOpen").checked) await compile();
    else result("Ready to compile", "pending");
} catch (error) {
    if (!state.project && responseOf(error)?.status===404) location.replace("/");
    else report(error);
}
