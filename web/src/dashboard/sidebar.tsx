import {setTheme,useTheme} from "../ui/theme";
import {EllipsisVertical,Monitor,Moon,Sun,PhDotsThreeVertical,PhPlus,PhQuestion,PhTagSimple,PhUser} from "../ui/icons";
import {Dropdown} from "./dropdown";
import {filters} from "./model";
import {serverMode} from "../session";
import type {Library} from "./use-library";

// Views, tags, account and theme.
export function Sidebar({library,theme}:{library:Library;theme:ReturnType<typeof useTheme>["theme"]}){
    const {account,active,editTag,expand,expanded,navigate,newTag,projects,settings,showHelp,tags,view}=library;
    function navButton(key:string){
        const [,label,Icon]=filters.find(([k])=>k===key)!;
        const sub=["owned","shared","archived","star"].includes(key);
        return <button key={key} className={sub?"subView":undefined} aria-pressed={view===key} onClick={()=>navigate(key)}>{!sub&&<Icon/>}{label}{key==="library"&&<small>New</small>}</button>;
    }
    return <div className="libraryNav">
        <div className="views">
            {navButton("active")}<hr/>
            {navButton("owned")}{navButton("shared")}{navButton("archived")}
            {(projects.some(p=>p.meta.starred)||view==="star")&&navButton("star")}
            <hr/>
            <div className="tagHeading"><button aria-expanded={expanded} onClick={()=>expand(!expanded)}><PhTagSimple/>Project tags</button>
                <button title="New tag" onClick={newTag}><PhPlus/></button></div>
            {expanded&&<>
                {tags.map(({name,color})=><div className="tagRow" key={name}>
                    <button aria-pressed={view==="tag:"+name} onClick={()=>navigate("tag:"+name)}>
                        <i style={{backgroundColor:color}}/><span>{name}</span></button>
                    <span>{active.filter(p=>p.meta.tags.includes(name)).length}</span>
                    <button title={"Edit tag "+name} onClick={()=>editTag(name)}><PhDotsThreeVertical/></button>
                </div>)}
                <button className="unfiled" aria-pressed={view==="unfiled"} onClick={()=>navigate("unfiled")}>Uncategorized<span>{active.filter(p=>!p.meta.tags.length).length}</span></button>
            </>}
            <hr/>{navButton("library")}{navButton("trash")}
        </div>
        <div className="account">
            <Dropdown label="Account" options={account}><PhUser/><span>{settings.name||(serverMode?"Account":"Local workspace")}</span><EllipsisVertical/></Dropdown>
            <div className="themes"><button title="Help" onClick={showHelp}><PhQuestion/></button>
                {([["light",Sun],["system",Monitor],["dark",Moon]] as const).map(([key,Icon])=>
                    <button key={key} title={key+" theme"} aria-pressed={theme===key} onClick={()=>{setTheme(key);}}><Icon/></button>)}
            </div>
        </div>
    </div>;
}
