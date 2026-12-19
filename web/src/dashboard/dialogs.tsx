import {Modal} from "../ui/dialog";
import type {Library} from "./use-library";

export function HelpDialog({library:{info,showInfo}}:{library:Library}){
    return <Modal id="dashboardInfo" title={info} closeLabel="Close" dismiss={()=>showInfo("")}>
        <p>Choose New project to start with a template or import a ZIP. Open a project by selecting its title.</p>
        <p>Select projects to download, archive, tag or move them to Trash. Shift-click to select a range.</p>
        <p>Shared with you lists imported copies with an owner name. Library opens bibliography files in your projects.</p>
        <footer><button type="button" onClick={()=>showInfo("")}>Close</button></footer>
    </Modal>;
}

export function ConfirmMove({library:{busy,cancelMove,confirmMove,confirmation,error}}:{library:Library}){
    if(!confirmation)return null;
    return <Modal id="confirmMove" title={confirmation.status==="trash"?"Trash projects":"Archive projects"}
        closeLabel="Close confirmation" pending={busy} dismiss={cancelMove}>
        <p>You are about to {confirmation.status==="trash"?"trash":"archive"} the following projects.</p>
        <ul>{confirmation.group.map(p=><li key={p.id}>{p.name}</li>)}</ul>
        <p>You can restore them at any time. Your local files will stay in place.</p>
        {error && <p role="alert">{error}</p>}
        <footer><button type="button" disabled={busy} onClick={e=>e.currentTarget.closest("dialog")?.close()}>Cancel</button>
        <button className="danger" disabled={busy} onClick={confirmMove}>Confirm</button></footer>
    </Modal>;
}
