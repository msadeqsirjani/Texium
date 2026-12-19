import {useTheme} from "../ui/theme";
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
    const {body,confirmation,error,form,info,loaded,progress,rows,saveForm,setForm,tags,visible}=library;
    return <div id="projects" data-dark={dark}>
        <Header library={library} dark={dark}/>
        <div className="libraryLayout">
            <Sidebar library={library} theme={theme}/>
            <div className="libraryBody" ref={body}>
                <Toolbar library={library}/>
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
