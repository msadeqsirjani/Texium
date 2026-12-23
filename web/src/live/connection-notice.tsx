// Adapted from Overleaf (lost-connection-alert.tsx). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import {useEffect,useState} from "react";
import {createRoot} from "react-dom/client";
import {Notification} from "../ui/notification";
import {connection} from "./status";

const secondsUntil=(at:number)=>Math.max(0,Math.ceil((at-Date.now())/1000));

function LostConnection(){
    const [retryAt,setRetryAt]=useState<number|null>(null);
    const [,tick]=useState(0);
    useEffect(()=>connection.listen(setRetryAt),[]);
    useEffect(()=>{
        if(retryAt===null)return;
        const timer=setInterval(()=>tick(n=>n+1),1000);
        return ()=>clearInterval(timer);
    },[retryAt]);
    if(retryAt===null)return null;
    return <Notification type="warning" content={<span className="connectionNotice">
        <span><strong>Lost Connection</strong> Reconnecting in {secondsUntil(retryAt)} secs.</span>
        <button type="button" onClick={()=>connection.tryNow()}>Try Now</button></span>}/>;
}

type Replaced={id:number;name:string;restore:()=>Promise<void>;removed?:boolean};
let next=0;
let showReplaced:(file:Replaced)=>void=()=>{};

/** Another program changed an open file, so its text here was replaced. */
export function fileReplaced(name:string,restore:()=>Promise<void>){showReplaced({id:++next,name,restore});}

/** A pulled revision can delete a file while another tab has unsent edits. */
export function fileRemoved(name:string,text:string){
    showReplaced({id:++next,name,removed:true,restore:async()=>{
        const url=URL.createObjectURL(new Blob([text],{type:"text/plain;charset=utf-8"}));
        const link=document.createElement("a");link.href=url;link.download=name.split("/").pop()!;link.click();
        setTimeout(()=>URL.revokeObjectURL(url),2000);
    }});
}

function FileReplaced(){
    const [files,setFiles]=useState<Replaced[]>([]);
    useEffect(()=>{showReplaced=file=>setFiles(previous=>[...previous,file]);},[]);
    const dismiss=(id:number)=>setFiles(previous=>previous.filter(file=>file.id!==id));
    return <>{files.map(file=><Notification key={file.id} type="warning" content={<span className="connectionNotice">
        <span><strong>{file.name}</strong> {file.removed?"was removed while you had unsaved edits.":"changed on disk, so the editor loaded it again."}</span>
        <button type="button" onClick={()=>{dismiss(file.id);void file.restore();}}>{file.removed?"Download my text":"Restore my text"}</button>
        <button type="button" onClick={()=>dismiss(file.id)}>{file.removed?"Dismiss":"Keep the file on disk"}</button></span>}/>)}</>;
}

export function showConnectionNotice(host:HTMLElement){
    createRoot(host).render(<><LostConnection/><FileReplaced/></>);
}
