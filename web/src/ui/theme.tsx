import {useSyncExternalStore} from "react";
import {Monitor,Moon,Sun} from "./icons";

const key="texium.theme";
const system=matchMedia("(prefers-color-scheme: dark)");
function preference(){
    const value=localStorage.getItem(key)??document.documentElement.dataset.theme;
    return value==="dark"||value==="light"?value:"system";
}
function sync(){
    const theme=preference();
    document.documentElement.dataset.dark=String(theme==="dark"||(theme==="system"&&system.matches));
    window.dispatchEvent(new Event("texium-theme"));
}
window.addEventListener("storage",sync);
window.addEventListener("pageshow",sync);
system.addEventListener("change",sync);
sync();
function subscribe(update:()=>void){
    window.addEventListener("texium-theme",update);
    return ()=>window.removeEventListener("texium-theme",update);
}
let saving=Promise.resolve();
export function setTheme(value:string){
    localStorage.setItem(key,value);
    saving=saving.then(async()=>{
        const response=await fetch("/api/projects/theme",{method:"PUT",body:value,keepalive:true,
            headers:{Authorization:"Bearer "+sessionStorage.getItem("session")}});
        if(!response.ok)throw Error(await response.text());
    }).catch(error=>console.warn("Theme saved only in this browser",error));
    sync();
}
export function useTheme(){
    const theme=useSyncExternalStore(subscribe,preference);
    const dark=useSyncExternalStore(subscribe,()=>document.documentElement.dataset.dark==="true");
    return {theme,dark};
}
export function ThemeButtons(){
    const {theme}=useTheme();
    return <div className="themeOptions" role="group" aria-label="Workspace theme">
        {([["light",Sun],["system",Monitor],["dark",Moon]] as const).map(([key,Icon])=>
            <button key={key} title={key+" theme"} aria-pressed={theme===key} onClick={()=>setTheme(key)}><Icon/>{key}</button>)}
    </div>;
}
