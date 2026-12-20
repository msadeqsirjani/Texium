// Invite people by email. Adapted from Overleaf (add-collaborators.tsx,
// add-collaborators-select.tsx). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import {useState} from "react";
import {Select} from "../ui/select";
import {roleNames,share,type MemberRole} from "./api";
import {useShare} from "./share-dialog";

export function AddCollaborators(){
    const {project,sharing,busy,monitor,sent}=useShare();
    const [emails,setEmails]=useState("");
    const [role,setRole]=useState<MemberRole>("editor");
    async function submit(event:React.FormEvent){
        event.preventDefault();
        const members=[sharing.owner,...sharing.members].map(person=>person.email);
        const wanted=emails.split(",").map(email=>email.trim().toLowerCase()).filter(email=>email&&!members.includes(email));
        if(!wanted.length)return;
        let last:{email:string;link:string;emailed:boolean}|undefined;
        const done=await monitor(async()=>{
            for(const email of wanted){
                const made=await share.invite(project,email,role);
                last={email:made.invite.email,link:made.link,emailed:made.emailed};
            }
        },wanted.length>1?"Invites sent.":"Invite sent.");
        if(last)sent(last);
        if(done)setEmails("");
    }
    return <form className="addCollaborators" onSubmit={submit}>
        <label htmlFor="shareEmails" className="srOnly">Add people</label>
        <input id="shareEmails" type="text" autoComplete="off" placeholder="Add people" value={emails}
            aria-describedby="shareEmailsHelp" data-initial-focus onChange={e=>setEmails(e.target.value)}/>
        <small id="shareEmailsHelp">Separate multiple email addresses using the comma (,) character.</small>
        <div className="addCollaboratorControls">
            <Select aria-label="Role of invited people" value={role} onChange={e=>setRole(e.target.value as MemberRole)}>
                {Object.entries(roleNames).map(([key,label])=><option key={key} value={key}>{label}</option>)}
            </Select>
            <button type="submit" className="primary" disabled={busy||!emails.trim()}>Invite</button>
        </div>
    </form>;
}
