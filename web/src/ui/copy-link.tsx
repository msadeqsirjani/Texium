// A link to send by hand, with a button that copies it. Texium sends no email.
import {useState} from "react";

export function CopyLink({link,label,children}:{link:string;label:string;children?:React.ReactNode}){
    const [copied,setCopied]=useState(false);
    return <div className="copyLink" role="status">{children}
        <div className="copyLinkRow"><input readOnly value={link} aria-label={label} onFocus={e=>e.target.select()}/>
            <button type="button" onClick={()=>{void navigator.clipboard.writeText(link).then(()=>setCopied(true));}}>{copied?"Copied":"Copy"}</button></div></div>;
}
