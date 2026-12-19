import {review} from "../review/review";
import {$, editor, files, main, mobile, projectId, request, state} from "./context.js";
import {goTo, openFile} from "./documents.js";

let openThreads=[],reviewVersion=0,reviewRevision,changesRevision,treeClosed=false;
export function markReviews(){
    review.refresh();
}
function showThreads(threads){
    ++reviewVersion;
    openThreads=threads.filter(t=>!t.resolved);
    const badge=$("commentCount");
    badge.hidden=!openThreads.length;
    badge.textContent=String(openThreads.length);
    badge.parentElement.title=openThreads.length?"Review · "+openThreads.length+" open comment"+(openThreads.length===1?"":"s"):"Review";
    review.threads(threads);
}
export async function refreshReviews(){
    const version=reviewVersion;
    const response=await request("comments");
    const threads=await response.json();
    if(version===reviewVersion){reviewRevision=response.headers.get("etag");showThreads(threads);}
}
// Comment on the selection, or on the cursor line, in the review panel.
export function reviewComments(){
    if(!state.project||!files.has(state.active))return;
    review.add();
}
export function attachReview(){
    review.attach({
        editor,
        path:()=>state.project&&files.has(state.active)?state.project.files[state.active]:undefined,
        async load(){
            const [response,prefs]=await Promise.all([request("comments"),request("projects/settings").then(r=>r.json())]);
            reviewRevision=response.headers.get("etag");
            const threads=await response.json();
            showThreads(threads);
            return {threads,author:prefs.name||"Local author"};
        },
        async save(threads){
            const response=await request("comments","PUT",JSON.stringify(threads),state.active,undefined,reviewRevision);
            reviewRevision=response.headers.get("etag");
            showThreads(threads);
        },
        async jump({path,line,column,quote}){
            const index=state.project.files.indexOf(path);
            if(index<0)throw Error("This file was moved or deleted.");
            if(index!==state.active&&!await openFile(index))throw Error("Could not open this file.");
            const doc=editor.view.state.doc;
            const from=editor.locateReview({line,column,quote});
            if(from<0)throw Error("The quoted text has changed or was removed.");
            await goTo(index,doc.lineAt(from).number-1);
            editor.view.dispatch({selection:{anchor:from,head:from+quote.length},scrollIntoView:true});
            requestAnimationFrame(()=>editor.focus());
        },
        tracked:{
            async load(){
                const response=await request("changes");
                changesRevision=response.headers.get("etag");
                return response.json();
            },
            async save(list){
                const response=await request("changes","PUT",JSON.stringify(list),state.active,undefined,changesRevision);
                changesRevision=response.headers.get("etag");
            }
        },
        modeKey:"texium.mode."+projectId,
        // The review tab replaces the left panel, as other rail tabs do.
        opened(open){
            main.classList.toggle("reviewing",open);
            if(open){treeClosed=main.classList.contains("closed");main.classList.add("closed");}
            else if(!treeClosed&&!mobile.matches)main.classList.remove("closed");
            editor.refresh();
        }
    });
}
