// Accept an invite or join through a sharing link. Wording follows Overleaf
// (share-project/invite.tsx, token-access/require-accept-screen.tsx).
// Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import {useEffect,useState} from "react";
import {Notification} from "../ui/notification";
import {request,type User} from "./api";
import {Card} from "./header";

type Offer={project:string;role:string;sender?:string;owner?:string;email?:string};
const RETURN="texium.return";

// The login page sends people back to the invite that brought them there.
export function returnAfterLogin(){
    const back=sessionStorage.getItem(RETURN);
    sessionStorage.removeItem(RETURN);
    return back&&/^\/(?:invite|join)#\w+$/.test(back)?back:null;
}

export function JoinPage({kind}:{kind:"invite"|"join"}){
    // The token stays in the URL fragment, so it never appears in a server or proxy log.
    const [token]=useState(()=>location.hash.slice(1));
    const [user,setUser]=useState<User|null>();
    const [offer,setOffer]=useState<Offer>();
    const [error,setError]=useState("");
    const [busy,setBusy]=useState(false);
    useEffect(()=>{
        request<{user:User|null}>("session").then(({user})=>{
            setUser(user);
            if(user)return request<Offer>(kind,"POST",{token}).then(setOffer);
        }).catch((e:Error)=>setError(e.message));
    },[kind,token]);
    async function join(){
        setBusy(true);setError("");
        try{
            const {id}=await request<{id:string}>(kind,"POST",{token,accept:true});
            location.replace("/?project="+encodeURIComponent(id));
        }catch(e){setError(e instanceof Error?e.message:String(e));setBusy(false);}
    }
    const problem=error&&<><Notification type="error" content={error}/><p className="accountNote"><a href="/">Go to your projects</a></p></>;
    if(user===null)return <Card title="Join Project">
        <p>Log in to join this project. Ask your administrator for an account if you do not have one.</p>
        <button className="accountPrimary" onClick={()=>{sessionStorage.setItem(RETURN,location.pathname+location.hash);location.assign("/login");}}>Log in</button>
    </Card>;
    if(!offer)return <Card title="Join Project">{problem}</Card>;
    return <Card title="Join Project">
        {kind==="invite"
            ?<><p><strong>{offer.sender}</strong> would like you to join <strong>{offer.project}</strong></p>
                <p>You are accepting this invite as <strong>{user!.email}</strong></p></>
            :<p>You’re joining <strong>{offer.project}</strong> as <strong>{user!.email}</strong></p>}
        <p>Your name and email address will be visible to project editors.</p>
        {problem}
        <button className="accountPrimary" disabled={busy} onClick={join}>{busy?"Joining…":"Join Project"}</button>
    </Card>;
}
