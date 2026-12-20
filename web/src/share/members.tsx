// Rows of the share dialog: the owner, members and pending invites. Adapted from
// Overleaf (owner-info.tsx, edit-member.tsx, view-member.tsx, invite.tsx,
// transfer-ownership-modal.tsx). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import {useEffect,useState} from "react";
import {Modal} from "../ui/dialog";
import {Select} from "../ui/select";
import {UserRound,X} from "../ui/icons";
import {roleNames,share,type Invite,type Member,type MemberRole} from "./api";
import {useShare} from "./share-dialog";

function Person({email,name}:{email:string;name?:string}){
    return <div className="memberEmail"><UserRound/><div>{email}{name&&name!==email&&<small>{name}</small>}</div></div>;
}

export function OwnerInfo(){
    const {sharing:{owner}}=useShare();
    return <div className="projectMember"><Person email={owner.email} name={owner.name}/><span className="memberRole">Owner</span></div>;
}

export function ViewMember({member}:{member:Member}){
    return <div className="projectMember"><Person email={member.email} name={member.name}/><span className="memberRole">{roleNames[member.role]}</span></div>;
}

type Choice=MemberRole|"owner"|"removeAccess";

export function EditMember({member}:{member:Member}){
    const {project,busy,monitor}=useShare();
    const [choice,setChoice]=useState<Choice>(member.role);
    const [transferring,setTransferring]=useState(false);
    useEffect(()=>setChoice(member.role),[member.role]);
    // Lower-impact changes apply at once. Removing access asks first.
    function change(next:Choice){
        setChoice(next);
        if(next==="owner")setTransferring(true);
        else if(next!=="removeAccess")void monitor(()=>share.setRole(project,member,next),"Access updated.");
    }
    const reset=()=>setChoice(member.role);
    return <form className="projectMember" onSubmit={e=>{e.preventDefault();void monitor(()=>share.remove(project,member),"Access removed.");}}>
        <Person email={member.email} name={member.name}/>
        <div className="memberActions">
            <Select aria-label={"Role of "+member.email} value={choice} disabled={busy} onChange={e=>change(e.target.value as Choice)}>
                <option value="owner">Make owner</option>
                {Object.entries(roleNames).map(([key,label])=><option key={key} value={key}>{label}</option>)}
                <option value="removeAccess">Remove access</option>
            </Select>
            {choice==="removeAccess"&&<div className="confirmChange">
                <button type="button" onClick={reset}>Cancel</button>
                <button type="submit" className="primary" disabled={busy}>Confirm</button>
            </div>}
        </div>
        {transferring&&<TransferOwnership member={member} cancel={()=>{setTransferring(false);reset();}}/>}
    </form>;
}

function TransferOwnership({member,cancel}:{member:Member;cancel:()=>void}){
    const {project,name}=useShare();
    const [pending,setPending]=useState(false);
    const [failed,setFailed]=useState("");
    async function confirm(){
        setPending(true);setFailed("");
        try{await share.transfer(project,member);location.reload();}
        catch(e){setFailed(e instanceof Error?e.message:String(e));setPending(false);}
    }
    return <Modal id="transferOwnership" title="Change project owner" closeLabel="Cancel" dismiss={cancel} pending={pending}>
        <p>Are you sure you want to make <strong>{member.email}</strong> the owner of <strong>{name}</strong>?</p>
        <p>This action cannot be undone. The new owner will be able to change project access settings (including removing your own access).</p>
        {failed&&<p role="alert">{failed}</p>}
        <footer>
            <button type="button" disabled={pending} onClick={e=>e.currentTarget.closest("dialog")?.close()}>Cancel</button>
            <button type="button" className="primary" disabled={pending} onClick={confirm}>Change owner</button>
        </footer>
    </Modal>;
}

export function InviteRow({invite}:{invite:Invite}){
    const {project,owner,busy,monitor,sent}=useShare();
    async function resend(){
        let made:{email:string;link:string;emailed:boolean}|undefined;
        await monitor(async()=>{made=await share.resend(project,invite);},"Invite resent.");
        if(made)sent(made);
    }
    return <div className="projectInvite">
        <div><div>{invite.email}</div>
            <small>Invite not yet accepted.{owner&&<> <button type="button" className="inlineLink" disabled={busy} onClick={resend}>Resend</button></>}</small></div>
        <span className="memberRole">{roleNames[invite.role]}</span>
        {owner&&<button type="button" className="revokeInvite" aria-label={"Revoke invite for "+invite.email} title="Revoke invite" disabled={busy}
            onClick={()=>monitor(()=>share.revoke(project,invite),"Invite revoked.")}><X/></button>}
    </div>;
}
