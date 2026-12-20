import {useImperativeHandle,useRef,useState,type Ref} from "react";
import {flushSync} from "react-dom";
import {BrushOutline,CodeOutline,HelpOutline,InfoOutline,PdfOutline,PreviewOutline,type LucideIcon} from "../ui/icons";
import {Close} from "../ui/dialog";
import type {Overview,Panel} from "../ui/panels";
import {ProjectInfo,Shortcuts} from "./project-info";
import {AppearancePane,CompilerPane,EditorPane,PreviewSettings} from "./settings-panes";

export type SettingsHandle={open:(panel:Panel,describe:()=>Overview)=>void};
const categories:[Panel,string,LucideIcon][]=[
    ["writing","Editor",CodeOutline],["appearance","Appearance",BrushOutline],["compiler","Compiler",PdfOutline],
    ["preview","PDF preview",PreviewOutline],["overview","Project info",InfoOutline],["shortcuts","Shortcuts",HelpOutline]
];

// Every pane stays mounted so the controller can read all settings at any time.
export function Settings({ref}:{ref:Ref<SettingsHandle>}){
    const [panel,setPanel]=useState<Panel>("overview");
    const [overview,setOverview]=useState<Overview>();
    const describe=useRef<()=>Overview>(null);
    const dialog=useRef<HTMLDialogElement>(null);
    function changePanel(next:Panel){
        setPanel(next);
        if(next==="overview")setOverview(describe.current?.());
    }
    useImperativeHandle(ref,()=>({
        open(next,read){
            describe.current=read;
            flushSync(()=>changePanel(next));
            if(!dialog.current?.open)dialog.current?.showModal();
        }
    }));
    return <dialog id="preferences" ref={dialog} aria-label="Project settings">
        <div className="dialogTop"><h2>Settings</h2><Close id="done" label="Close settings"/></div>
        <div className="prefsLayout">
            <nav id="categories">
                {categories.map(([id,label,Icon])=><button key={id} data-panel={id} aria-pressed={panel===id}
                    className={panel===id?"active":""} onClick={()=>changePanel(id)}><Icon/>{label}</button>)}
            </nav>
            <section>
                <ProjectInfo hidden={panel!=="overview"} overview={overview}/>
                <EditorPane hidden={panel!=="writing"}/>
                <AppearancePane hidden={panel!=="appearance"}/>
                <CompilerPane hidden={panel!=="compiler"}/>
                <PreviewSettings hidden={panel!=="preview"}/>
                <Shortcuts hidden={panel!=="shortcuts"}/>
                <footer hidden={panel==="overview"||panel==="shortcuts"}><span id="prefStatus" role="status"></span><button id="resetPrefs">Reset section</button></footer>
            </section>
        </div>
    </dialog>;
}
