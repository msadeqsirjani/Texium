import {ArrowDown,ArrowUp,Download,FileCopy,Pencil,PictureAsPdf,Star,Tag,X} from "../ui/icons";
import {owner,relative,type Project,type SortKey} from "./model";
import {MoveButtons} from "./toolbar";
import type {Library} from "./use-library";

function Column({library:{asc,sort,sortBy},name,text}:{library:Library;name:SortKey;text:string}){
    return <th className={name} aria-sort={name===sort?asc?"ascending":"descending":"none"}>
        <button onClick={()=>sortBy(name)}>
            {text}{name===sort&&(asc?<ArrowUp/>:<ArrowDown/>)}
        </button></th>;
}

function Row({library,project:p}:{library:Library;project:Project}){
    const {chooseRow,download,navigate,pdf,removeTag,selected,setForm,tags,toggleStar,view}=library;
    return <tr className={selected.includes(p.id)?"chosen":""}>
        <td><input type="checkbox" aria-label={"Select "+p.name} checked={selected.includes(p.id)}
            onChange={e=>chooseRow(p.id,e.target.checked,(e.nativeEvent as MouseEvent).shiftKey)}/></td>
        <td><div className="projectTitle">
            <a href={"/?project="+p.id}>{p.name}</a>
            {p.meta.starred&&<Star className="starMark" fill="currentColor" aria-label="Starred"/>}
            {p.meta.tags.map(tag=><span className="tagPill" key={tag}>
                <button onClick={()=>navigate("tag:"+tag)}><i style={{backgroundColor:tags.find(t=>t.name===tag)?.color}}/>{tag}</button>
                <button title={"Remove tag "+tag} onClick={()=>removeTag(p,tag)}><X/></button>
            </span>)}
            {view==="library"&&p.bibliographies?.map(path=><a key={path} className="bibLink" href={"/?project="+p.id+"&file="+encodeURIComponent(path)}>{path}</a>)}
        </div></td>
        <td className="owner">{owner(p)}</td>
        <td className="modified"><time dateTime={new Date(p.modified||p.recent).toISOString()} title={new Date(p.modified||p.recent).toLocaleString()}>
            {relative(p.modified||p.recent)}{!p.meta.sharedBy&&" by You"}</time>
            <div className="rowActions">
                <button title={p.meta.starred?"Unstar":"Star"} aria-pressed={p.meta.starred}
                    onClick={()=>toggleStar(p)}><Star/></button>
                <button title="Rename project" onClick={()=>setForm({type:"rename",initial:p.name,targets:[p]})}><Pencil/></button>
                <button title="Copy project" onClick={()=>setForm({type:"copy",targets:[p]})}><FileCopy/></button>
                <button title="Download ZIP" onClick={()=>download([p])}><Download/></button>
                <button title="Compile and download PDF" onClick={()=>pdf(p)}><PictureAsPdf/></button>
                <button title="Add tag" onClick={()=>setForm({type:"tag",targets:[p]})}><Tag/></button>
                <MoveButtons library={library} group={[p]}/>
            </div>
        </td>
    </tr>;
}

export function ProjectTable({library}:{library:Library}){
    const {busy,chooseAll,rows,targets}=library;
    return <fieldset disabled={busy} className="projectTable">
        <table><thead><tr>
            <th><input type="checkbox" aria-label="Select all"
                ref={node=>{if(node)node.indeterminate=targets.length>0&&targets.length<rows.length;}}
                checked={targets.length===rows.length} onChange={e=>chooseAll(e.target.checked)}/></th>
            <Column library={library} name="name" text="Title"/>
            <Column library={library} name="owner" text="Owner"/>
            <Column library={library} name="modified" text="Last modified"/>
        </tr></thead><tbody>
        {rows.map(p=><Row key={p.id} library={library} project={p}/>)}
        </tbody></table>
    </fieldset>;
}
