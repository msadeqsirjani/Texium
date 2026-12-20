// Who may create an account: nobody, people with the sign-up link, or anyone.
import {useEffect,useState} from "react";
import {CopyLink} from "../ui/copy-link";
import {Notification} from "../ui/notification";
import {request} from "./api";

type Setting={mode:"closed"|"link"|"open";sandboxed:boolean;link?:string};
const choices=[
    ["closed","Closed","Only administrators add people."],
    ["link","With a sign-up link","Anyone you send the link to can create an account. Make a new link to stop the old one."],
    ["open","Open to everyone","Anyone who reaches this server can create an account."]
] as const;

export function SignUp(){
    const [setting,setSetting]=useState<Setting>();
    const [error,setError]=useState("");
    useEffect(()=>{void request<Setting>("admin/signup").then(setSetting,(e:Error)=>setError(e.message));},[]);
    async function change(work:()=>Promise<Setting>){
        setError("");
        try{setSetting(await work());}catch(e){setError(e instanceof Error?e.message:String(e));}
    }
    if(!setting)return null;
    return <section className="accountSignUp"><h2>Sign-up</h2>
        <p>Texium sends no email, so it cannot confirm the address of people who sign up themselves. Invites to that address do not appear on their project list, but invite links still work.</p>
        {error&&<Notification type="error" content={error}/>}
        <fieldset aria-label="Who may sign up">{choices.map(([mode,label,detail])=>
            <label key={mode} className="signUpChoice"><input type="radio" name="signUp" value={mode} checked={setting.mode===mode}
                disabled={mode==="open"&&!setting.sandboxed}
                onChange={()=>void change(()=>request<Setting>("admin/signup","PUT",{mode}))}/>
                <span><b>{label}</b><small>{mode==="open"&&!setting.sandboxed?"Builds on this machine have no sandbox. Install bubblewrap to allow this.":detail}</small></span></label>)}
        </fieldset>
        {setting.link&&<CopyLink link={setting.link} label="Sign-up link"><p>Share this sign-up link. It works until you make a new one.</p></CopyLink>}
        {setting.link&&<button className="accountSecondary" onClick={()=>void change(()=>request<Setting>("admin/signup/link","POST",{}))}>Make a new link</button>}
    </section>;
}
