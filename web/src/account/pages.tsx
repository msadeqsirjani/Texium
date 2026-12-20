// Sign-in, first-run setup, activation, password reset and account settings.
// Layout and wording follow Overleaf's login, launchpad and settings pages.
import {useEffect,useState,type ReactNode} from "react";
import {Notification} from "../ui/notification";
import {request,type Link,type User,type Visit} from "./api";
import {Field,Form} from "./form";

const passwordHelp="At least 8 characters, without your email address.";

function Brand(){
    return <div className="accountBrand"><svg viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="M2 5h28l-4 6H6zM9 13h14l-7 15z"/></svg>Texium</div>;
}
function Card({title,children}:{title:string;children:ReactNode}){
    useEffect(()=>{document.title=title+" · Texium";},[title]);
    return <main className="accountPage"><Brand/><section className="accountCard"><h1>{title}</h1>{children}</section></main>;
}
function NewPassword(){
    return <>
        <Field label="New password" name="password" type="password" autoComplete="new-password" minLength={8} maxLength={128} help={passwordHelp}/>
        <Field label="Confirm new password" name="confirm" type="password" autoComplete="new-password"/>
    </>;
}
const enter=()=>location.replace("/");

function Login(){
    return <Card title="Log in">
        <Form action="Log in" busy="Logging in" submit={async({email,password})=>{await request("session","POST",{email,password});enter();}}>
            <Field label="Email" name="email" type="email" autoComplete="username" autoFocus/>
            <Field label="Password" name="password" type="password" autoComplete="current-password"/>
        </Form>
        <p className="accountNote">Forgot your password? Ask your administrator for a reset link.</p>
    </Card>;
}

// The token stays in the URL fragment, so it never appears in a server or proxy log.
function useLink(){
    const [token]=useState(()=>location.hash.slice(1));
    const [link,setLink]=useState<Link>();
    const [error,setError]=useState("");
    useEffect(()=>{
        if(!token){setError("This link is incomplete. Copy the whole link, including the part after #.");return;}
        request<Link>("link","POST",{token}).then(setLink,(e:Error)=>setError(e.message));
    },[token]);
    return {token,link,error};
}

function Setup(){
    const {token,link,error}=useLink();
    if(!link||link.purpose!=="setup")return <Unusable title="Set up Texium" error={error||link&&"This link has another purpose."}/>;
    return <Card title="Set up Texium">
        <p>Create the administrator account for this server.</p>
        <Form action="Create account" busy="Creating account" submit={async({email,name,password})=>{await request("setup","POST",{token,email,name,password});enter();}}>
            <Field label="Email" name="email" type="email" autoComplete="username" autoFocus/>
            <Field label="Name" name="name" autoComplete="name" maxLength={80}/>
            <NewPassword/>
        </Form>
    </Card>;
}

function Choose({purpose}:{purpose:"activate"|"reset"}){
    const {token,link,error}=useLink();
    const title=purpose==="activate"?"Activate your account":"Reset your password";
    if(!link?.user||link.purpose!==purpose)return <Unusable title={title} error={error||link&&"This link has another purpose."}/>;
    const {email,name}=link.user;
    return <Card title={title}>
        <Form action={purpose==="activate"?"Activate":"Set new password"} busy="Saving"
            submit={async values=>{await request("password","POST",{token,name:values.name??name,password:values.password});enter();}}>
            <Field label="Email" name="email" type="email" autoComplete="username" value={email} readOnly/>
            {purpose==="activate"&&<Field label="Name" name="name" autoComplete="name" maxLength={80} defaultValue={name}/>}
            <NewPassword/>
        </Form>
    </Card>;
}

function Unusable({title,error}:{title:string;error?:string}){
    return <Card title={title}>{error?<><Notification type="error" content={error}/><p className="accountNote"><a href="/login">Go to the login page</a></p></>:
        <p role="status">Checking the link…</p>}</Card>;
}

function Sessions(){
    const [visits,setVisits]=useState<Visit[]>();
    const [error,setError]=useState("");
    const [cleared,setCleared]=useState(false);
    const load=()=>request<Visit[]>("account/sessions").then(setVisits,(e:Error)=>setError(e.message));
    useEffect(()=>{void load();},[]);
    const time=(value:number)=>new Date(value).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});
    return <section><h2>Sessions</h2>
        {error&&<Notification type="error" content={error}/>}
        {cleared&&<Notification type="success" content="Sessions cleared"/>}
        {visits?.length?<>
            <p>These other logins are active on your account. Clear them to log them out.</p>
            <table><thead><tr><th>Logged in</th><th>Last active</th></tr></thead>
                <tbody>{visits.map(({created,seen},i)=><tr key={i}><td>{time(created)}</td><td>{time(seen)}</td></tr>)}</tbody></table>
            <button className="accountSecondary" onClick={()=>{
                setError("");
                request("account/sessions","DELETE").then(()=>{setCleared(true);return load();},(e:Error)=>setError(e.message));
            }}>Clear sessions</button>
        </>:visits&&<p>No other sessions are active.</p>}
    </section>;
}

function Account(){
    const [user,setUser]=useState<User|null>();
    const [error,setError]=useState("");
    useEffect(()=>{
        document.title="Account settings · Texium";
        request<{user:User|null}>("session").then(({user})=>user?setUser(user):location.replace("/login"),(e:Error)=>setError(e.message));
    },[]);
    if(!user)return <main className="accountPage"><Brand/>{error&&<Notification type="error" content={error}/>}</main>;
    return <>
        <header className="accountHeader"><Brand/><span>{user.name}</span>
            <button className="accountSecondary" onClick={()=>{request("session","DELETE").then(()=>location.replace("/login"),(e:Error)=>setError(e.message));}}>Log out</button></header>
        <main className="accountSettings"><h1>Account settings</h1>
            {error&&<Notification type="error" content={error}/>}
            <Notification type="info" content="Projects are not available on this server yet. Use texium serve to edit a project on your own computer."/>
            <div className="accountColumns">
                <section><h2>Update account info</h2>
                    <Form action="Update" busy="Saving" submit={async({name})=>{setUser(await request<User>("account","PUT",{name}));return "Your name was updated.";}}>
                        <Field label="Email" name="email" type="email" value={user.email} readOnly help={user.admin?"Administrator of this server":undefined}/>
                        <Field label="Name" name="name" autoComplete="name" maxLength={80} defaultValue={user.name}/>
                    </Form></section>
                <section><h2>Change password</h2>
                    <Form action="Change" busy="Saving" submit={async({current,password})=>{await request("account/password","PUT",{current,password});return "Password changed. Your other sessions were logged out.";}}>
                        <Field label="Current password" name="current" type="password" autoComplete="current-password"/>
                        <NewPassword/>
                    </Form></section>
            </div>
            <Sessions/>
        </main>
    </>;
}

export function AccountPages(){
    switch(location.pathname){
        case "/setup":return <Setup/>;
        case "/activate":return <Choose purpose="activate"/>;
        case "/reset":return <Choose purpose="reset"/>;
        case "/account":return <Account/>;
        default:return <Login/>;
    }
}
