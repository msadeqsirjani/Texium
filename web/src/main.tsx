import "./styles/editor.css";
import "./styles/panels.css";
import "./styles/dialogs.css";
import "./styles/toolbar.css";
import "./styles/dashboard.css";
import "./styles/logs.css";
import "./styles/history.css";
import "./styles/review.css";
import "./ui/tooltips";
import {createRoot} from "react-dom/client";
import {flushSync} from "react-dom";
import {Projects} from "./dashboard/projects";
import {EditorPage} from "./page/editor-page";

const key = location.hash.slice(1);
if(key){
    sessionStorage.setItem("session",key);
    history.replaceState(null,"",location.pathname+location.search);
}
const root=createRoot(document.getElementById("app")!);
if(new URLSearchParams(location.search).has("project")){
    flushSync(()=>root.render(<EditorPage/>));
    import("./controller/editor.js");
}else{
    document.title="Projects · Texium";
    root.render(<Projects/>);
}
