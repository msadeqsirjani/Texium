import {PhFolder,Plus} from "../ui/icons";
import type {Library} from "./use-library";

// Shown when the current view or search has no projects.
export function Empty({library:{clearQuery,loaded,newOptions,query,view}}:{library:Library}){
    return <div className="libraryEmpty"><PhFolder/>
        <h2>{!loaded?"Loading projects…":query?"No matching projects":view==="active"?"No projects yet":view==="library"?"No bibliography files":view==="shared"?"No shared projects":"No projects here"}</h2>
        {query?<button onClick={clearQuery}>Clear search</button>:loaded&&view==="active"?<button onClick={newOptions[0].action}><Plus/>Create a blank project</button>:
        view==="shared"?<button onClick={newOptions[3].action}>Import a shared ZIP</button>:view==="library"?<p>Add a .bib file to a project to see its bibliography here.</p>:null}
    </div>;
}
