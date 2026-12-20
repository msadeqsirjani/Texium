import {useTheme} from "../ui/theme";
import {Notification} from "../ui/notification";
import {formatBytes} from "../ui/bytes";
import {ConfirmMove,HelpDialog} from "./dialogs";
import {Empty} from "./empty";
import {Header} from "./header";
import {ProjectForm} from "./project-form";
import {ProjectTable} from "./project-table";
import {Sidebar} from "./sidebar";
import {Toolbar} from "./toolbar";
import {useLibrary} from "./use-library";

export function Projects(){
    const library=useLibrary();
    const {theme,dark}=useTheme();
    const {body,busy,confirmation,error,form,info,invites,joinInvite,loaded,progress,resendConfirmation,rows,saveForm,setForm,storage,tags,unconfirmed,visible}=library;
    const used=storage?storage.used/storage.limit:0;
    return <div id="projects" data-dark={dark}>
        <Header library={library} dark={dark}/>
        <div className="libraryLayout">
            <Sidebar library={library} theme={theme}/>
            <div className="libraryBody" ref={body}>
                <Toolbar library={library}/>
                {unconfirmed&&<div className="libraryNotices"><Notification type="warning" content={<span className="noticeLine">
                    {/* Wording follows Overleaf's confirm-email notification. */}
                    <span>Please confirm your email {unconfirmed.email} by clicking on the link in the confirmation email.</span>
                    {unconfirmed.resent?<span>Email sent.</span>:<button disabled={busy} onClick={resendConfirmation}>Resend confirmation email</button>}</span>}/></div>}
                {used>=0.9&&<div className="libraryNotices"><Notification type={used>=1?"error":"warning"} content={<span className="noticeLine">
                    <span>{used>=1?"Your storage is full. You cannot add to your projects until you delete files or projects.":
                        "You have used "+Math.round(used*100)+"% of your storage ("+formatBytes(storage!.used)+" of "+formatBytes(storage!.limit)+")."}</span>
                    <a href="/account">Account settings</a></span>}/></div>}
                {invites.length>0&&<div className="libraryNotices">{invites.map(invite=>invite.joined
                    // Wording follows Overleaf's project invite notification.
                    ?<Notification key={invite.id} type="success" content={<span className="noticeLine">
                        <span>You’ve joined <b>{invite.project}</b></span><a href={"/?project="+encodeURIComponent(invite.joined)}>Open Project</a></span>}/>
                    :<Notification key={invite.id} content={<span className="noticeLine">
                        <span><b>{invite.sender}</b> would like you to join <b>{invite.project}</b></span>
                        <button disabled={busy} onClick={()=>joinInvite(invite)}>Join Project</button></span>}/>)}</div>}
                {error&&!confirmation&&<p role="alert">{error}</p>}
                {progress&&<p role="status">{progress}</p>}
                {rows.length>0&&<ProjectTable library={library}/>}
                {loaded&&rows.length>0&&<p className="libraryCount">Showing {rows.length} out of {visible.length} {visible.length===1?"project":"projects"}.</p>}
                {!rows.length&&!error&&<Empty library={library}/>}
            </div>
        </div>
        {info&&<HelpDialog library={library}/>}
        {confirmation&&<ConfirmMove library={library}/>}
        {form&&<ProjectForm {...form} tags={tags} dismiss={()=>setForm(undefined)} save={saveForm}/>}
    </div>;
}
