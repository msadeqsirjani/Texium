import {useState,type InputHTMLAttributes,type ReactNode} from "react";
import {Notification} from "../ui/notification";

// A labelled field. Password managers rely on its name and autoComplete values.
export function Field({label,help,...input}:{label:string;help?:string}&InputHTMLAttributes<HTMLInputElement>){
    const id="field-"+input.name;
    return <div className="accountField">
        <label htmlFor={id}>{label}</label>
        <input id={id} required {...input} aria-describedby={help?id+"-help":undefined}/>
        {help&&<small id={id+"-help"}>{help}</small>}
    </div>;
}

// Runs `submit` with the field values and shows its error or its success message.
export function Form({action,busy,submit,children}:{
    action:string;busy:string;submit:(values:Record<string,string>)=>Promise<string|void>;children:ReactNode;
}){
    const [pending,setPending]=useState(false);
    const [error,setError]=useState("");
    const [done,setDone]=useState("");
    return <form className="accountForm" onSubmit={async event=>{
        event.preventDefault();
        if(pending)return;
        const form=event.currentTarget;
        setPending(true);setError("");setDone("");
        try{
            const values=Object.fromEntries([...new FormData(form)].map(([name,value])=>[name,String(value)]));
            if(values.password!==undefined&&values.confirm!==undefined&&values.password!==values.confirm)throw Error("Passwords do not match.");
            const message=await submit(values);
            if(message){
                setDone(message);
                for(const input of form.querySelectorAll<HTMLInputElement>("input[type=password]"))input.value="";
            }
        }catch(e){setError(e instanceof Error?e.message:String(e));}
        finally{setPending(false);}
    }}>
        {error&&<Notification type="error" content={error}/>}
        {done&&<Notification type="success" content={done}/>}
        {children}
        <button type="submit" disabled={pending}>{pending?busy+"…":action}</button>
    </form>;
}
