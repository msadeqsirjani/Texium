import {ArchiveOutline,FindInPage,GroupOutline,PersonOutline,Plus,TrashOutline} from "../ui/icons";
import type {Library} from "./use-library";

// Shown when the current view or search has no projects.
export function Empty({library:{clearQuery,loaded,newOptions,query,view}}:{library:Library}){
    const Icon=view==="shared"?GroupOutline:view==="archived"?ArchiveOutline:view==="trash"?TrashOutline:view==="owned"?PersonOutline:FindInPage;
    return <div className="libraryEmpty"><div className="emptyIcon"><Icon/></div>
        <h2>{!loaded?"Loading projects…":query?"No matching projects":view==="active"?"No projects yet":view==="library"?"No bibliography files":view==="shared"?"Nothing shared with you yet":view==="archived"?"No archived projects":view==="trash"?"No trashed projects":"No projects yet"}</h2>
        {query?<button onClick={clearQuery}>Clear search</button>:loaded&&view==="active"?<button onClick={newOptions[0].action}><Plus/>Create a blank project</button>:
        view==="shared"?<button onClick={newOptions[3].action}>Import a shared ZIP</button>:view==="library"?<p>Add a .bib file to a project to see its bibliography here.</p>:null}
    </div>;
}
