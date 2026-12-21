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

type Replaced={name:string;restore:()=>Promise<void>};
let showReplaced:(file:Replaced|undefined)=>void=()=>{};

/** Another program changed an open file, so its text here was replaced. */
export function fileReplaced(name:string,restore:()=>Promise<void>){showReplaced({name,restore});}

function FileReplaced(){
    const [file,setFile]=useState<Replaced>();
    useEffect(()=>{showReplaced=setFile;},[]);
    if(!file)return null;
    return <Notification type="warning" content={<span className="connectionNotice">
        <span><strong>{file.name}</strong> changed on disk, so the editor loaded it again.</span>
        <button type="button" onClick={()=>{setFile(undefined);void file.restore();}}>Restore my text</button>
        <button type="button" onClick={()=>setFile(undefined)}>Keep the file on disk</button></span>}/>;
}

export function showConnectionNotice(host:HTMLElement){
    createRoot(host).render(<><LostConnection/><FileReplaced/></>);
}
