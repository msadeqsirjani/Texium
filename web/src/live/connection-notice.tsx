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

export function showConnectionNotice(host:HTMLElement){
    createRoot(host).render(<LostConnection/>);
}
