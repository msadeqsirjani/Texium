import "./styles/editor.css";
import "./styles/panels.css";
import "./styles/dialogs.css";
import "./styles/toolbar.css";
import "./styles/dashboard.css";
import "./styles/logs.css";
import "./styles/history.css";
import "./styles/review.css";
import "./styles/outline.css";
import "./styles/table.css";
import "./styles/file-view.css";
import "./styles/account.css";
import "./ui/tooltips";
import {createRoot} from "react-dom/client";
import {flushSync} from "react-dom";
import {Projects} from "./dashboard/projects";
import {EditorPage} from "./page/editor-page";
import {accountPage} from "./session";

const root=createRoot(document.getElementById("app")!);
if(accountPage){
    void import("./account/pages").then(({AccountPages})=>root.render(<AccountPages/>));
}else if(new URLSearchParams(location.search).has("project")){
    flushSync(()=>root.render(<EditorPage/>));
    import("./controller/editor");
}else{
    document.title="Projects · Texium";
    root.render(<Projects/>);
}
