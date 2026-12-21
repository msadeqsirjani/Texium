// Other people in the project: their cursors in the open file, and the circles
// in the header that lead to where each of them is.
import {createElement} from "react";
import {createRoot,type Root} from "react-dom/client";
import {setCursors} from "../live/cursors";
import {OnlineUsers,type OnlineUser} from "../live/online-users";
import type {Person} from "../live/poll";
import {colorFor} from "../ui/user-color";
import {authorization} from "../session";
import {clientId, editor, files, projectId, state} from "./context";
import {goTo} from "./documents";
import {poller} from "./live";
import {report} from "./notify";
import {item, popup, section} from "./popup";

let people:Person[]=[];
let root:Root|undefined;

const me=()=>state.project.user?.id;
const color=(person:Person)=>colorFor(person.id??undefined,me());

/** Show the cursors of others in the open file. */
export function showCursors(){
    const file=files.get(state.active);
    if(!file?.live||editor.buffer!==file.doc)return;
    const {path,position}=file.live;
    const here=people.filter(person=>person.client!==clientId&&person.path===path);
    // A cursor in a text that this tab does not have yet. The next poll brings both.
    if(here.some(person=>person.version!==position.version))return;
    editor.view.dispatch({effects:setCursors.of(here.map(person=>({
        position:file.live!.locate(person.position),color:color(person),
        label:person.id===null||person.id===me()?"You, in another tab":person.name??""
    })))});
}

async function follow(person:Person){
    const index=state.project.files.indexOf(person.path);
    if(index<0)return;
    await goTo(index,0);
    const live=files.get(index)?.live;
    if(!live||state.active!==index)return;
    const line=editor.view.state.doc.lineAt(live.locate(person.position)).number-1;
    await goTo(index,line);
}

function showOnline(){
    // One circle for each person, however many tabs they have. Not for oneself.
    const others=new Map(people.filter(person=>person.id!==null&&person.id!==me()).map(person=>[person.id,person]));
    const users:OnlineUser[]=[...others.values()].map(person=>({id:person.id!,name:person.name??"",path:person.path,
        color:color(person),go:()=>void follow(person).catch(report)}));
    root?.render(createElement(OnlineUsers,{users,more:(anchor:HTMLElement,rest:OnlineUser[])=>
        popup(anchor,[section("Connected users"),...rest.map(user=>item(user.name+" · "+user.path,user.go))])}));
}

/** Show who else is here in `host`, and follow them while the page is open. */
export function showOnlineUsers(host:HTMLElement){
    root=createRoot(host);
    poller.onPeople=list=>{
        people=list;
        showCursors();
        showOnline();
        // The server forgot this tab, for example while the computer slept.
        if(!list.some(person=>person.client===clientId))files.get(state.active)?.live?.moved();
    };
    poller.refreshPeople();
    addEventListener("pagehide",()=>void fetch("/api/live/leave",{method:"POST",keepalive:true,
        headers:{...authorization(),"X-Texium-Project":projectId,"X-Texium-Client":clientId}}));
    addEventListener("pageshow",event=>{if(event.persisted)files.get(state.active)?.live?.moved();});
}
