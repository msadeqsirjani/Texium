// Adapted from Overleaf (unsaved-docs-alert.tsx). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import {createRoot,type Root} from "react-dom/client";
import {Notification} from "./notification";

let root:Root|undefined;
let shown=0;
export function showUnsavedDocs(unsaved:Map<string,{seconds:number;blocked?:boolean}>){
    // Avoid an empty render every second.
    if(!unsaved.size&&!shown)return;
    shown=unsaved.size;
    root??=createRoot(document.getElementById("globalAlerts")!);
    root.render(<>{[...unsaved].map(([path,{seconds,blocked}])=><Notification key={path} type="warning"
        content={`${blocked?"Could not save":"Saving"} ${path.split("/").pop()}... (${seconds} seconds of unsaved changes)`}/>)}</>);
}
