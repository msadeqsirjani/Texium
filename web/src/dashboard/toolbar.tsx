import {ChevronDown,Download,Inbox,Logout,RestorePage,Search,Trash2,X} from "../ui/icons";
import {serverMode} from "../session";
import {Dropdown} from "./dropdown";
import type {Project} from "./model";
import {ProjectTags} from "./project-tags";
import type {Library} from "./use-library";

// Archive, trash or restore buttons, shared by the selection bar and each row.
export function MoveButtons({library:{move,view},group}:{library:Library;group:Project[]}){
    return <>
        {view==="archived"||view==="trash"
            ?<button title="Restore" onClick={()=>move(group,"active")}><RestorePage/></button>
            :<button title="Archive" onClick={()=>move(group,"archived")}><Inbox/></button>}
        {view!=="trash"&&<button title="Move to trash" onClick={()=>move(group,"trash")}><Trash2/></button>}
        {view==="trash"&&group.every(p=>p.role&&p.role!=="owner")&&<button title="Leave" onClick={()=>move(group,"leave")}><Logout/></button>}
        {serverMode&&view==="trash"&&group.every(p=>p.role==="owner")&&<button title="Delete permanently" onClick={()=>move(group,"delete")}><Trash2/></button>}
    </>;
}

// Title, actions on the selected projects, search and the New project menu.
export function Toolbar({library}:{library:Library}){
    const {applyTags,busy,clearSelection,compact,download,newOptions,query,search,setForm,tags,targets,title}=library;
    return <div className="libraryControls">
    <div className="libraryTitle"><h1>{title}</h1>
        {!!targets.length&&<fieldset disabled={busy} className="bulk" aria-label="Selected project actions">
            <button title="Clear selection" onClick={clearSelection}>{targets.length} selected <X/></button>
            <div><button title="Download selected" onClick={()=>download(targets)}><Download/></button><MoveButtons library={library} group={targets}/></div>
            <ProjectTags tags={tags} projects={targets} save={applyTags}
                create={()=>setForm({type:"tag",targets})}/>
            {targets.length===1&&<Dropdown label="More" options={[
                // Only the owner renames a shared project, as in Overleaf.
                ...(targets[0].role&&targets[0].role!=="owner"?[]:[{text:"Rename",action:()=>setForm({type:"rename",initial:targets[0].name,targets})}]),
                {text:"Make a copy",action:()=>setForm({type:"copy",targets})}]}>More<ChevronDown/></Dropdown>}
        </fieldset>}
    </div>
    <div className="libraryTools">
        <label><Search/><input type="search" aria-label="Filter projects" placeholder={compact?"Search projects…":"Search in "+title.toLowerCase()+"…"} value={query}
            onChange={e=>search(e.target.value)}/></label>
        <Dropdown label="New project" primary options={newOptions}>New project</Dropdown>
    </div>
    </div>;
}
