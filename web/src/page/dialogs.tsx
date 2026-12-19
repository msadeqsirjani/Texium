import {useImperativeHandle,useRef,useState} from "react";
import {EquationDialog} from "../editor/equation";
import {InsertDialog,type InsertOptions} from "../editor/insert";
import {editMedia} from "../editor/media";
import {CommandDialog} from "../ui/commands";
import {ExportDialog,type Exports} from "../ui/dialog";
import {JumpDialog,type JumpOptions} from "../ui/jump";
import {dialogs} from "../ui/panels";
import {Settings,type SettingsHandle} from "./settings";

// Hosts every editor dialog and lets the controller open them through `dialogs`.
export function Dialogs(){
    const [insertion,setInsertion]=useState<InsertOptions>();
    const [jump,setJump]=useState<JumpOptions>();
    const [downloads,setDownloads]=useState<Exports>();
    const settings=useRef<SettingsHandle>(null);
    useImperativeHandle(editMedia,()=>setInsertion,[]);
    useImperativeHandle(dialogs,()=>({
        jump:setJump,insert:setInsertion,export:setDownloads,
        settings:(panel,describe)=>settings.current?.open(panel,describe)
    }),[]);
    return <>
        <div id="menuHost"/>
        <CommandDialog/>
        <EquationDialog/>
        {downloads && <ExportDialog actions={downloads} dismiss={()=>setDownloads(undefined)}/>}
        {insertion && <InsertDialog options={insertion} dismiss={()=>{setInsertion(undefined);insertion.restoreFocus?.();}}/>}
        {jump && <JumpDialog options={jump} dismiss={()=>setJump(undefined)}/>}
        <Settings ref={settings}/>
    </>;
}
