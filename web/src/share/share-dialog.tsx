// The share dialog of a project on `texium server`. Adapted from Overleaf
// (share-project-modal.tsx, share-project-modal-content.tsx, share-modal-body.tsx).
// Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import {createContext,useCallback,useContext,useEffect,useState} from "react";
import {Modal} from "../ui/dialog";
import {Notification} from "../ui/notification";
import {SuccessIcon} from "../ui/icons";
import {CopyLink} from "../ui/copy-link";
import {share,type Role,type Sharing} from "./api";
import {AddCollaborators} from "./add-collaborators";
import {LinkSharing} from "./link-sharing";
import {EditMember,InviteRow,OwnerInfo,ViewMember} from "./members";

type Sent={email:string;link:string;emailed?:boolean};
type Context={
    project:string;name:string;sharing:Sharing;owner:boolean;busy:boolean;
    // Run a request, then show `success` and reload the list.
    monitor:(work:()=>Promise<unknown>,success?:string)=>Promise<boolean>;
    sent:(link:Sent)=>void;
};
const ShareContext=createContext<Context|null>(null);
export const useShare=()=>useContext(ShareContext)!;

export function ShareDialog({project,name,role,dismiss}:{project:string;name:string;role:Role;dismiss:()=>void}){
    const [sharing,setSharing]=useState<Sharing>();
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState("");
    const [success,setSuccess]=useState("");
    const [link,setLink]=useState<Sent>();
    const restricted=role==="restricted";
    const load=useCallback(()=>share.list(project).then(setSharing),[project]);
    useEffect(()=>{if(!restricted)load().catch((e:Error)=>setError(e.message));},[load,restricted]);
    const monitor=useCallback(async(work:()=>Promise<unknown>,message?:string)=>{
        setBusy(true);setError("");setSuccess("");
        try{await work();await load();if(message)setSuccess(message);return true;}
        catch(e){setError(e instanceof Error?e.message:String(e));return false;}
        finally{setBusy(false);}
    },[load]);
    const owner=role==="owner";
    // Editors first, then Reviewers and Viewers, as in Overleaf.
    const members=sharing?(["editor","reviewer","viewer"] as const).flatMap(r=>sharing.members.filter(m=>m.role===r)):[];
    return <Modal id="shareProject" title="Share Project" closeLabel="Close" dismiss={dismiss} pending={busy}>
        <div className="shareBody">
            {sharing&&<ShareContext.Provider value={{project,name,sharing,owner,busy,monitor,sent:setLink}}>
                {owner?<AddCollaborators/>:<p className="shareNotice">{sharing.linkSharing?"To change access permissions, please ask the project owner":"To add more collaborators or turn on link sharing, please ask the project owner"}</p>}
                {link&&!link.emailed&&<CopyLink link={link.link} label={"Invite link for "+link.email}>
                    <p>Send this link to {link.email}. It works once, for 30 days.</p></CopyLink>}
                {owner&&<LinkSharing/>}
                <OwnerInfo/>
                {members.map(member=>owner?<EditMember key={member.id} member={member}/>:<ViewMember key={member.id} member={member}/>)}
                {sharing.invites.map(invite=><InviteRow key={invite.id} invite={invite}/>)}
            </ShareContext.Provider>}
            {restricted&&<p className="shareNotice">To change access permissions, please ask the project owner</p>}
            {error&&<Notification type="error" content={error}/>}
        </div>
        <footer>
            {success&&<span className="shareSuccess" role="status" aria-live="polite"><SuccessIcon/>{success}</span>}
            <button type="button" disabled={busy} onClick={e=>e.currentTarget.closest("dialog")?.close()}>Close</button>
        </footer>
    </Modal>;
}
