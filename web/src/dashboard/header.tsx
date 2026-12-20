import {setTheme} from "../ui/theme";
import {Select} from "../ui/select";
import {ChevronDown,EllipsisVertical} from "../ui/icons";
import {Dropdown} from "./dropdown";
import {filters} from "./model";
import {serverMode} from "../session";
import type {Library} from "./use-library";

// Brand, help menus and, on small screens, the view picker that replaces the sidebar.
export function Header({library,dark}:{library:Library;dark:boolean}){
    const {account,editTag,navigate,newOptions,newTag,showHelp,tags,view}=library;
    return <div className="libraryHeader">
        <button className="brand" onClick={()=>navigate("active")}><strong><svg viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="M2 5h28l-4 6H6zM9 13h14l-7 15z"/></svg>Texium</strong><span>{serverMode?"LaTeX projects":"Local LaTeX workspace"}</span></button>
        <nav aria-label="Workspace">
            <Dropdown label="Templates" options={newOptions.slice(0,3)}>Templates<ChevronDown/></Dropdown>
            <Dropdown label="Help" options={[{text:"Dashboard help",action:showHelp},
                {text:"Learn LaTeX",action:()=>window.open("https://www.learnlatex.org/en/","_blank","noopener,noreferrer")}]}>Help<ChevronDown/></Dropdown>
        </nav>
        <div className="mobileViews">
            <Select aria-label="Project view" value={view} onChange={event=>navigate(event.target.value)}>
                {filters.map(([key,text])=><option key={key} value={key}>{text}</option>)}
                {!!tags.length&&<optgroup label="Tags">{tags.map(({name})=><option key={name} value={"tag:"+name}>{name}</option>)}</optgroup>}
            </Select>
            <Dropdown label="Workspace actions" options={[...account,{text:"New tag",action:newTag},
                ...(view.startsWith("tag:")?[{text:"Edit tag",action:()=>editTag(view.slice(4))}]:[]),
                {text:"Help",action:showHelp},
                {text:dark?"Light mode":"Dark mode",action:()=>{const value=dark?"light":"dark";setTheme(value);}}]}><EllipsisVertical/></Dropdown>
        </div>
    </div>;
}
