import {permissions} from "./permissions";
import {review} from "../review/review";
import {state as reviewState,type Thread} from "../review/store";
import type {Settings as Workspace} from "../dashboard/model";
import {editor, files, mobile, projectId, request, state} from "./context";
import {$, main} from "./dom";
import {goTo, openFile} from "./documents";

let openThreads:Thread[]=[],latestThreads:Thread[]=[],reviewVersion=0,treeClosed=false;
let reviewRevision:string|null=null;
export function markReviews(){
    review.refresh();
}
function showThreads(threads:Thread[]){
    ++reviewVersion;
    latestThreads=threads;
    openThreads=threads.filter(t=>!t.resolved);
    const badge=$("commentCount");
    badge.hidden=!openThreads.length;
    badge.textContent=String(openThreads.length);
    badge.parentElement!.title=openThreads.length?"Review panel · "+openThreads.length+" open comment"+(openThreads.length===1?"":"s"):"Review panel";
    review.threads(threads);
}
export async function refreshReviews(){
    // Viewers who joined by link see no comments, as in Overleaf.
    if(!permissions.review)return;
    const version=reviewVersion;
    const response=await request("comments");
    const threads:Thread[]=await response.json();
    if(version===reviewVersion){reviewRevision=response.headers.get("etag");showThreads(threads);}
}
// Comment on the selection, or on the cursor line, in the review panel.
export function reviewComments(){
    if(!state.project||!files.has(state.active)||!permissions.comment)return;
    review.add();
}
export function attachReview(){
    review.attach({
        editor,
        path:()=>state.project&&files.has(state.active)?state.project.files[state.active]:undefined,
        async load(){
            if(!permissions.review)return {threads:[],author:""};
            const [response,prefs]=await Promise.all([request("comments"),request("projects/settings").then(r=>r.json() as Promise<Partial<Workspace>>)]);
            reviewRevision=response.headers.get("etag");
            const threads:Thread[]=await response.json();
            showThreads(threads);
            return {threads,author:prefs.name||"Local author"};
        },
        async save(threads,created){
            let route="comments";
            if(created){
                const file=files.get(state.project.files.indexOf(created.path));
                if(file?.live){
                    await file.live.flush();
                    const draft=reviewState.draft;
                    if(!draft||draft.path!==created.path||file.live.pending)throw Error("The source changed while adding the comment. Try again.");
                    const {epoch,version}=file.live.position;
                    route+="?"+new URLSearchParams({path:created.path,epoch:String(epoch),version:String(version)});
                    threads=[{...created,line:draft.line,column:draft.column,quote:draft.quote,detached:draft.detached},...latestThreads];
                }
            }
            const response=await request(route,"PUT",JSON.stringify(threads),state.active,undefined,reviewRevision);
            reviewRevision=response.headers.get("etag");
            const saved:Thread[]=await response.json();
            showThreads(saved);
            return saved;
        },
        async jump({path,line,column,quote,detached}){
            if(detached)throw Error("The quoted text has changed or was removed.");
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
        readOnly:!permissions.comment,
        reviewOnly:permissions.comment&&!permissions.write,
        me:state.project.user&&{id:state.project.user.id,owner:permissions.owner},
        resolveSuggestion:permissions.write?async(id,accept)=>{
            const live=files.get(state.active)?.live;
            if(!live)throw Error("Open the source file first.");
            await live.resolve(id,accept);
        }:undefined,
        suggestionPending:()=>files.get(state.active)?.live?.pending??false,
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
