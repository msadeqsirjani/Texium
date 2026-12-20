// Turn link sharing on or off and copy the links. Adapted from Overleaf
// (link-sharing.tsx). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import {useState} from "react";
import {ChevronDown,ChevronUp,Copy,Check} from "../ui/icons";
import {share} from "./api";
import {useShare} from "./share-dialog";

function AccessToken({text,link}:{text:string;link:string}){
    const [copied,setCopied]=useState(false);
    return <div className="accessToken"><p>{text}</p>
        <div><code>{link}</code>
            <button type="button" aria-label={"Copy: "+text} title="Copy" onClick={()=>{void navigator.clipboard.writeText(link).then(()=>setCopied(true));}}>
                {copied?<Check/>:<Copy/>}</button></div></div>;
}

export function LinkSharing(){
    const {project,sharing,busy,monitor}=useShare();
    const [shown,show]=useState(true);
    const turn=(enabled:boolean)=>monitor(()=>share.links(project,enabled));
    if(!sharing.linkSharing)return <div className="publicAccess">
        <strong>Link sharing is off</strong>
        <button type="button" className="inlineLink" disabled={busy} onClick={()=>{show(true);void turn(true);}}>Turn on link sharing</button>
    </div>;
    return <div className="publicAccess">
        <strong>Link sharing is on</strong>
        <button type="button" className="inlineLink" disabled={busy} onClick={()=>turn(false)}>Turn off link sharing</button>
        <button type="button" className="chevron" aria-label={shown?"Hide links":"Show links"} aria-expanded={shown} onClick={()=>show(!shown)}>
            {shown?<ChevronUp/>:<ChevronDown/>}</button>
        {shown&&sharing.links&&<div className="accessTokens">
            <AccessToken text="Anyone with this link can edit this project" link={sharing.links.editor}/>
            <AccessToken text="Anyone with this link can view this project" link={sharing.links.viewer}/>
        </div>}
    </div>;
}
