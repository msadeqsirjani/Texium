import {X} from "./icons";
export function Close({id,label,disabled}:{id?:string;label:string;disabled?:boolean}) {
    return <button type="button" className="dialogClose" id={id} title={label} aria-label={label}
        disabled={disabled} onClick={event=>event.currentTarget.closest("dialog")?.close()}><X/></button>;
}

import {useLayoutEffect,useRef,useState,type ReactNode,type RefObject} from "react";
import {FileArchive,FileCode,FileText,Download,Share2} from "./icons";

export function Modal({id,title,closeLabel,dismiss,pending,children,dialogRef}:{
    id:string;title:string;closeLabel:string;dismiss:()=>void;pending?:boolean;
    children:ReactNode;dialogRef?:RefObject<HTMLDialogElement|null>;
}){
    const local=useRef<HTMLDialogElement>(null);
    const ref=dialogRef??local;
    useLayoutEffect(()=>{
        const dialog=ref.current!;
        const opener=document.activeElement;
        dialog.showModal();
        const input=dialog.querySelector<HTMLInputElement>("[data-initial-focus]");
        input?.focus();
        input?.select();
        return ()=>{
            if(dialog.open)dialog.close();
            if(opener instanceof HTMLElement && opener.isConnected)opener.focus({preventScroll:true});
        };
    },[]);
    return <dialog className="actionDialog" id={id} aria-labelledby={id+"Title"} ref={ref}
        onClose={dismiss} onCancel={event=>{if(pending)event.preventDefault();}}>
        <div className="dialogTop"><h2 id={id+"Title"}>{title}</h2>
            <Close label={closeLabel} disabled={pending}/></div>
        {children}
    </dialog>;
}

type DownloadAction=()=>void|Promise<void>;
export type Exports={review:()=>Promise<File>;source:DownloadAction;archive:DownloadAction;pdf?:DownloadAction};
export function ExportDialog({actions,dismiss}:{actions:Exports;dismiss:()=>void}){
    const [error,setError]=useState("");
    const [pending,setPending]=useState(false);
    const [file,prepare]=useState<File>();
    async function review(share:boolean){
        setError("");setPending(true);
        try{
            const copy=file??await actions.review();
            if(share){
                if(!navigator.canShare({files:[copy]}))throw Error("Your device cannot share ZIP files. Download the review ZIP instead.");
                if(!navigator.userActivation.isActive){prepare(copy);return;}
                await navigator.share({files:[copy],title:copy.name});
            }else{
                const link=document.createElement("a");
                link.download=copy.name;link.href=URL.createObjectURL(copy);link.click();
                setTimeout(()=>URL.revokeObjectURL(link.href),1000);
            }
        }catch(e){if((e as Error).name!=="AbortError")setError((e as Error).message);}
        finally{setPending(false);}
    }
    const choices=[
        ["Download current source",FileCode,actions.source],
        ["Download project ZIP",FileArchive,actions.archive],
        ["Download PDF",FileText,actions.pdf]
    ] as const;
    return <Modal id="info" title="Share project" closeLabel="Close" dismiss={dismiss} pending={pending}>
        <div className="shareCopy">
            <strong>Share a review copy</strong>
            <p>Includes source files, assets and all comments, including resolved threads. The recipient can import the ZIP as a separate Texium project.</p>
            <div className="shareActions">
                <button disabled={pending} onClick={()=>review(false)}><Download/>Download review ZIP</button>
                {"canShare" in navigator&&"share" in navigator&&<button disabled={pending} onClick={()=>review(true)}>
                    <Share2/>{file?"Open sharing options":"Share via device"}
                </button>}
            </div>
        </div>
        <strong className="privateDownloads">Downloads without review comments</strong>
        <div id="details">{choices.map(([name,Icon,run])=>run &&
            <button key={name} disabled={pending} onClick={async()=>{
                setError("");setPending(true);
                try{await run();}catch(e){setError(e instanceof Error?e.message:String(e));}
                finally{setPending(false);}
            }}><Icon/>{name}<Download/></button>)}</div>
        {error && <p role="alert">{error}</p>}
    </Modal>;
}
