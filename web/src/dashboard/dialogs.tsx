import {Modal} from "../ui/dialog";
import {serverMode} from "../session";
import type {Library} from "./use-library";

export function HelpDialog({library:{info,showInfo}}:{library:Library}){
    return <Modal id="dashboardInfo" title={info} closeLabel="Close" dismiss={()=>showInfo("")}>
        <p>Choose New project to start with a template or import a ZIP. Open a project by selecting its title.</p>
        <p>Select projects to download, archive, tag or move them to Trash. Shift-click to select a range.</p>
        <p>{serverMode?"Shared with you lists projects that others invited you to. Library opens bibliography files in your projects."
            :"Shared with you lists imported copies with an owner name. Library opens bibliography files in your projects."}</p>
        <footer><button type="button" onClick={()=>showInfo("")}>Close</button></footer>
    </Modal>;
}

export function ConfirmMove({library:{busy,cancelMove,confirmMove,confirmation,error}}:{library:Library}){
    if(!confirmation)return null;
    const {status,group}=confirmation;
    // Wording of leaving follows Overleaf (leave-modal).
    return <Modal id="confirmMove" title={status==="delete"?"Permanently delete projects":status==="leave"?"Leave Projects":status==="trash"?"Trash projects":"Archive projects"}
        closeLabel="Close confirmation" pending={busy} dismiss={cancelMove}>
        <p>{status==="delete"?"The following projects and their files will be permanently deleted.":status==="leave"?"You are about to leave the following projects:":<>You are about to {status==="trash"?"trash":"archive"} the following projects.</>}</p>
        <ul>{group.map(p=><li key={p.id}>{p.name}</li>)}</ul>
        <p>{status==="delete"?"This removes project history, review discussions, Git data and access for every collaborator. You cannot restore these projects after deletion.":status==="leave"?"This action cannot be undone.":"You can restore them at any time. Their files stay in place."}</p>
        {error && <p role="alert">{error}</p>}
        <footer><button type="button" disabled={busy} onClick={e=>e.currentTarget.closest("dialog")?.close()}>Cancel</button>
        <button className="danger" disabled={busy} onClick={confirmMove}>{status==="delete"?"Delete permanently":"Confirm"}</button></footer>
    </Modal>;
}
