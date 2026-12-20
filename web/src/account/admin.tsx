// Manage the people of a server: add, send links, suspend, promote and delete.
import {useEffect,useState} from "react";
import {Notification} from "../ui/notification";
import {request,type User} from "./api";
import {Field,Form} from "./form";
import {AccountHeader} from "./header";

type Person={id:number;email:string;name:string;admin:boolean;suspended:boolean;activated:boolean;projects:number;seen:number|null;you:boolean};
type Link={link:string;time:string;email:string};

function CopyLink({link,time,email}:Link){
    const [copied,setCopied]=useState(false);
    return <div role="status"><p>Send this link to {email}. It works once, for {time}.</p>
        <div className="accountLink"><input readOnly value={link} aria-label={"Link for "+email} onFocus={e=>e.target.select()}/>
            <button onClick={()=>{void navigator.clipboard.writeText(link).then(()=>setCopied(true));}}>{copied?"Copied":"Copy"}</button></div></div>;
}

export function Admin(){
    const [user,setUser]=useState<User>();
    const [people,setPeople]=useState<Person[]>();
    const [link,setLink]=useState<Link>();
    const [error,setError]=useState("");
    const load=()=>request<Person[]>("admin/users").then(setPeople,(e:Error)=>setError(e.message));
    useEffect(()=>{
        document.title="Manage users · Texium";
        request<{user:User|null}>("session").then(({user})=>{
            if(!user)location.replace("/login");
            else if(!user.admin)location.replace("/");
            else{setUser(user);void load();}
        },(e:Error)=>setError(e.message));
    },[]);
    async function act(work:()=>Promise<unknown>){
        setError("");
        try{await work();await load();}
        catch(e){setError(e instanceof Error?e.message:String(e));}
    }
    const sendLink=(person:Person)=>act(async()=>{
        const made=await request<{link:string;time:string}>("admin/users/"+person.id+"/link","POST",{});
        setLink({...made,email:person.email});
    });
    const time=(value:number|null)=>value?new Date(value).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"}):"Never";
    if(!user)return <main className="accountPage">{error&&<Notification type="error" content={error}/>}</main>;
    return <>
        <AccountHeader user={user} page="admin" failed={setError}/>
        <main className="accountSettings accountWide"><h1>Manage users</h1>
            {error&&<Notification type="error" content={error}/>}
            <section><h2>Add a user</h2>
                <p>Texium sends no email. Copy the activation link and send it yourself.</p>
                <Form action="Add user" busy="Adding" submit={async({email,name})=>{
                    const made=await request<{link:string;time:string}>("admin/users","POST",{email,name});
                    setLink({...made,email});await load();
                    return "Added "+email+".";
                }}>
                    <Field label="Email" name="email" type="email" autoComplete="off"/>
                    <Field label="Name" name="name" autoComplete="off" maxLength={80}/>
                </Form>
                {link&&<CopyLink {...link}/>}
            </section>
            <section className="accountUsers"><h2>Users</h2>
                {people&&<table><thead><tr><th>Name</th><th>Email</th><th>Status</th><th>Projects</th><th>Last login</th><th><span className="srOnly">Actions</span></th></tr></thead>
                    <tbody>{people.map(person=><tr key={person.id} data-email={person.email}>
                        <td>{person.name}{person.you&&" (you)"}</td><td>{person.email}</td>
                        <td>{person.suspended?<span className="accountBadge warn">Suspended</span>:!person.activated?<span className="accountBadge warn">Not activated</span>:"Active"}
                            {person.admin&&<> <span className="accountBadge">Admin</span></>}</td>
                        <td>{person.projects}</td><td>{time(person.seen)}</td>
                        <td>{!person.you&&<div className="accountActions">
                            <button onClick={()=>sendLink(person)}>{person.activated?"Reset link":"Activation link"}</button>
                            <button onClick={()=>act(()=>request("admin/users/"+person.id,"PUT",{suspended:!person.suspended}))}>{person.suspended?"Restore":"Suspend"}</button>
                            <button onClick={()=>act(()=>request("admin/users/"+person.id,"PUT",{admin:!person.admin}))}>{person.admin?"Remove admin":"Make admin"}</button>
                            {!person.projects&&<button className="danger" onClick={()=>{
                                if(confirm("Delete the account of "+person.email+"? This cannot be undone."))void act(()=>request("admin/users/"+person.id,"DELETE"));
                            }}>Delete</button>}
                        </div>}</td>
                    </tr>)}</tbody></table>}
            </section>
        </main>
    </>;
}
