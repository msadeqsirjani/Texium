import type {Overview} from "../ui/panels";

const shortcuts=[
    ["Compile","Enter"],["Compile (alternative)","S"],["Jump to symbol or file","K"],
    ["Show current line in PDF","Alt J"],["Show suggestions","Space"],
    ["Find in current file","F"],["Search project","Shift F"],["Bold","B"],["Italic","I"],
    ["Undo","Z"],["Redo","Shift Z"],["Command palette","Shift P"],["Go to line","Shift L"],["Focus mode","Shift M"],
    ["Select all","A"],["Add comment","Alt M"],["Toggle comment","/"],["Delete line","D"],["Uppercase","U"],["Lowercase","Shift U"]
];

export function ProjectInfo({hidden,overview}:{hidden:boolean;overview?:Overview}){
    return <div className="pane" id="overview" hidden={hidden}>{overview && <>
        <h3>{overview.name}</h3>
        <div className="stats">{Object.entries(overview.stats).map(([key,value])=>
            <div key={key}><strong>{value}</strong><small>{key}</small></div>)}</div>
        {Object.entries(overview.facts).map(([key,value])=><div className="fact" key={key}>{key}<strong>{value}</strong></div>)}
    </>}</div>;
}

export function Shortcuts({hidden}:{hidden:boolean}){
    return <div className="pane" id="shortcuts" hidden={hidden}>
        {shortcuts.map(([label,key])=><div className="fact" key={key}>{label}<kbd>{/Mac/.test(navigator.platform)?"⌘ ":"Ctrl "}{key}</kbd></div>)}
    </div>;
}
