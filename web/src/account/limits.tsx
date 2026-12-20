// Storage limits on the admin page: the default for everyone, and one person's own.
import {useEffect,useState} from "react";
import {formatBytes,GB} from "../ui/bytes";
import {request} from "./api";
import {Field,Form} from "./form";

export type Storage={used:number;limit:number;custom:boolean};
const gigabytes=(bytes:number)=>String(Math.round(bytes/GB*1000)/1000);
const bytes=(text:string)=>Math.round(Number(text)*GB);

export function DefaultLimits({changed}:{changed:()=>void}){
    const [storage,setStorage]=useState<number>();
    useEffect(()=>{void request<{storage:number}>("admin/limits").then(limits=>setStorage(limits.storage));},[]);
    if(storage===undefined)return null;
    return <section><h2>Limits</h2>
        <p>Each person's projects may use this much storage, unless you give them their own limit below. Build output does not count.</p>
        <Form action="Save" busy="Saving" submit={async({storage})=>{
            await request("admin/limits","PUT",{storage:bytes(storage)});
            changed();
            return "Limits saved.";
        }}>
            <Field label="Storage per person (GB)" name="storage" type="number" min="0.001" step="0.001" defaultValue={gigabytes(storage)}/>
        </Form>
    </section>;
}

export function StorageCell({storage}:{storage:Storage}){
    const full=storage.used>=storage.limit;
    return <>{formatBytes(storage.used)} of {formatBytes(storage.limit)}
        {storage.custom&&<> <span className="accountBadge">Own limit</span></>}
        {full&&<> <span className="accountBadge warn">Full</span></>}</>;
}

// Set one person's limit, or return them to the default.
export function StorageEditor({person,storage,save,close}:{person:string;storage:Storage;save:(bytes:number|null)=>Promise<void>;close:()=>void}){
    const [value,setValue]=useState(gigabytes(storage.limit));
    return <form className="storageEditor" onSubmit={event=>{event.preventDefault();void save(bytes(value)).then(close);}}>
        <label>Storage for {person} (GB)<input type="number" min="0.001" step="0.001" required value={value} autoFocus
            onChange={event=>setValue(event.target.value)}/></label>
        <button type="submit">Save</button>
        {storage.custom&&<button type="button" onClick={()=>void save(null).then(close)}>Use default</button>}
        <button type="button" onClick={close}>Cancel</button>
    </form>;
}
