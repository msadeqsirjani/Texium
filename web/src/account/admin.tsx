// Manage the people of a server: add, send links, suspend, promote and delete.
import {Fragment,useEffect,useState} from "react";
import {Notification} from "../ui/notification";
import {request,type User} from "./api";
import {Field,Form} from "./form";
import {AccountHeader} from "./header";
import {CopyLink} from "../ui/copy-link";
import {SignUp} from "./signup";
import {DefaultLimits,StorageCell,StorageEditor,type Storage} from "./limits";

type Person={id:number;email:string;name:string;admin:boolean;suspended:boolean;activated:boolean;projects:number;seen:number|null;you:boolean;storage:Storage;confirmed:boolean};
type Link={link:string;time:string;email:string;emailed?:boolean};

export function Admin(){
    const [user,setUser]=useState<User>();
    const [people,setPeople]=useState<Person[]>();
    const [link,setLink]=useState<Link>();
    const [error,setError]=useState("");
    const [editing,setEditing]=useState<number>();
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
        const made=await request<{link:string;time:string;emailed?:boolean}>("admin/users/"+person.id+"/link","POST",{});
        setLink({...made,email:person.email});
    });
    const time=(value:number|null)=>value?new Date(value).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"}):"Never";
    if(!user)return <main className="accountPage">{error&&<Notification type="error" content={error}/>}</main>;
    return <>
        <AccountHeader user={user} page="admin" failed={setError}/>
        <main className="accountSettings accountWide"><h1>Manage users</h1>
            {error&&<Notification type="error" content={error}/>}
            <section><h2>Add a user</h2>
                <p>When this server has email, the new person gets their activation link by email. Otherwise, copy the link and send it yourself.</p>
                <Form action="Add user" busy="Adding" submit={async({email,name})=>{
                    const made=await request<{link:string;time:string;emailed?:boolean}>("admin/users","POST",{email,name});
                    setLink({...made,email});await load();
                    return "Added "+email+".";
                }}>
                    <Field label="Email" name="email" type="email" autoComplete="off"/>
                    <Field label="Name" name="name" autoComplete="off" maxLength={80}/>
                </Form>
                {link&&(link.emailed
                    ?<Notification type="success" content={<>We emailed the link to {link.email}. It works once, for {link.time}.</>}/>
                    :<CopyLink link={link.link} label={"Link for "+link.email}><p>Send this link to {link.email}. It works once, for {link.time}.</p></CopyLink>)}
            </section>
            <SignUp/>
            <DefaultLimits changed={()=>void load()}/>
            <section className="accountUsers"><h2>Users</h2>
                {people&&<table><thead><tr><th>Name</th><th>Email</th><th>Status</th><th>Projects</th><th>Storage</th><th>Last login</th><th><span className="srOnly">Actions</span></th></tr></thead>
                    <tbody>{people.map(person=><Fragment key={person.id}><tr data-email={person.email}>
                        <td>{person.name}{person.you&&" (you)"}</td><td>{person.email}</td>
                        <td>{person.suspended?<span className="accountBadge warn">Suspended</span>:!person.activated?<span className="accountBadge warn">Not activated</span>:"Active"}
                            {person.admin&&<> <span className="accountBadge">Admin</span></>}
                            {!person.confirmed&&<> <span className="accountBadge" title="This person signed up themselves. Nobody confirmed the email address.">Signed up</span></>}</td>
                        <td>{person.projects}</td><td><StorageCell storage={person.storage}/></td><td>{time(person.seen)}</td>
                        <td><div className="accountActions">
                            <button onClick={()=>setEditing(editing===person.id?undefined:person.id)}>Storage limit</button>
                            {!person.you&&<>
                            <button onClick={()=>sendLink(person)}>{person.activated?"Reset link":"Activation link"}</button>
                            <button onClick={()=>act(()=>request("admin/users/"+person.id,"PUT",{suspended:!person.suspended}))}>{person.suspended?"Restore":"Suspend"}</button>
                            <button onClick={()=>act(()=>request("admin/users/"+person.id,"PUT",{admin:!person.admin}))}>{person.admin?"Remove admin":"Make admin"}</button>
                            {!person.projects&&<button className="danger" onClick={()=>{
                                if(confirm("Delete the account of "+person.email+"? This cannot be undone."))void act(()=>request("admin/users/"+person.id,"DELETE"));
                            }}>Delete</button>}
                        </>}</div></td>
                    </tr>
                    {editing===person.id&&<tr className="storageRow"><td colSpan={7}><StorageEditor person={person.email} storage={person.storage}
                        close={()=>setEditing(undefined)}
                        save={storageLimit=>act(()=>request("admin/users/"+person.id,"PUT",{storageLimit}))}/></td></tr>}
                    </Fragment>)}</tbody></table>}
            </section>
        </main>
    </>;
}
