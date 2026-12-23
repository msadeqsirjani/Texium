// The editor shares its normal save and file-tree workflows with Git.
import {serverMode} from "../session";
import {dialog,request,state} from "./context";
import {applyTree} from "./documents";
import {item} from "./popup";
import {saved} from "./project";
import {message,result,status} from "./notify";
import type {Tree} from "./types";
import type {Choice} from "../ui/commands";

type GitStatus={branch:string;upstream:string|null;ahead:number;behind:number;changes:{path:string;code:string;from?:string}[];conflicts:string[];merging?:boolean};
type GitResult={message:string;status:GitStatus;tree?:Tree};
type Action="commit"|"pull"|"push"|"resolve";

async function details():Promise<Choice[]>{
    await saved();
    const git:GitStatus=await (await request("git")).json();
    const rows:Choice[]=[{label:"Branch",value:git.branch},{label:"Upstream",value:git.upstream??"Not configured"}];
    if(git.upstream)rows.push({label:"Synchronization",value:`${git.ahead} ahead · ${git.behind} behind`});
    if(git.merging)rows.push({label:"Merge",value:"In progress"});
    if(!git.changes.length)rows.push({label:"Working tree",value:"Clean"});
    else for(const change of git.changes)rows.push({label:change.from?`${change.from} → ${change.path}`:change.path,
        value:git.conflicts.includes(change.path)?"Conflict":change.code==="??"?"Untracked":change.code.trim()});
    return rows;
}

async function operation(action:Action,commitMessage?:string,token?:string){
    await saved();
    if(state.busy||state.running)throw Error("Wait for the current operation to finish.");
    state.busy=true;clearTimeout(state.liveTimer);status();
    try{
        const response:GitResult=await (await request("git","POST",JSON.stringify({action,message:commitMessage,token}))).json();
        if(response.tree)await applyTree(response.tree);
        if(response.status.conflicts.length){
            message(response.message+" Conflicting files: "+response.status.conflicts.join(", "),true);
            result("Git merge conflicts","error");
        }else result(response.message,"ok");
    }finally{state.busy=false;status();}
}

function showStatus(){dialog({title:"Git status",stats:true,load:details});}
function commit(){dialog({title:"Commit project changes",label:"Commit message",description:serverMode?"Stage and commit the listed project changes using your Texium account name and email.":"Stage and commit the project changes listed below.",stats:true,load:details,submit:"Commit changes",run:text=>operation("commit",text)});}
function pull(){
    const description="Fetch and merge upstream changes. Commit local changes before pulling. Conflicting files remain in the project for resolution.";
    if(serverMode){dialog({title:"Pull from GitHub",description:description+" For private repositories, enter a fine-grained token with Contents read access.",label:"GitHub access token (optional)",secret:true,optional:true,submit:"Pull now",run:token=>operation("pull",undefined,token)});return;}
    dialog({title:"Pull from remote",description,choices:[{label:"Pull now",value:"pull"}],strict:true,run:()=>operation("pull")});
}
function push(){
    const description="Send the current branch's commits to its configured upstream repository.";
    if(serverMode){dialog({title:"Push to GitHub",description:description+" Provide a fine-grained token with Contents read and write access for this repository.",label:"GitHub access token",secret:true,submit:"Push now",run:token=>operation("push",undefined,token)});return;}
    dialog({title:"Push commits",description,choices:[{label:"Push now",value:"push"}],strict:true,run:()=>operation("push")});
}
function resolve(){dialog({title:"Stage resolved conflicts",description:"Confirm that you have resolved every conflicting file. Review all conflict markers before continuing, then commit to finish the merge.",choices:[{label:"Stage resolved files",value:"resolve"}],strict:true,run:()=>operation("resolve")});}

export function gitMenu(){return [item("Git status",showStatus),item("Commit changes",commit,null,state.busy),item("Pull from remote",pull,null,state.busy),item("Push commits",push,null,state.busy),...(serverMode?[item("Stage resolved conflicts",resolve,null,state.busy)]:[])];}
