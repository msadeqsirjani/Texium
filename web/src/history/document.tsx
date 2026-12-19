import {useRef, useState} from "react";
import {ChevronDown,ChevronUp} from "../ui/icons";
import {diffWordsWithSpace} from "diff";

type Line = {number?:number;parts:Array<{text:string;kind?:"added"|"removed";change?:number}>};
export function documentLines(before:string|undefined, after:string){
    const changes = before === undefined || before === after ? [{value:after}] :
        before.length + after.length > 400000 ? undefined : diffWordsWithSpace(before, after);
    const lines:Line[] = [{number:1,parts:[]}];
    let number = 1, count = 0;
    for (const part of changes ?? [{value:after}]) {
        const kind = "added" in part && part.added ? "added" : "removed" in part && part.removed ? "removed" : undefined;
        const change = kind ? count++ : undefined;
        part.value.split("\n").forEach((text, index) => {
            if (index) lines.push(kind === "removed" ? {parts:[]} : {number:++number, parts:[]});
            if (text) lines.at(-1)!.parts.push({text, kind, change});
        });
    }
    return {lines, count, large:!changes};
}

export function Document({lines,count,large}:ReturnType<typeof documentLines>){
    const view = useRef<HTMLDivElement>(null);
    const [current,setCurrent] = useState(-1);
    function move(step:number){
        const next = Math.max(0, Math.min(count - 1, current + step));
        setCurrent(next);
        view.current?.querySelector('[data-change="'+next+'"]')?.scrollIntoView({block:"center"});
    }
    return <>
        <div className="historyDocument" ref={view}>
            {large && <p className="versionNote">This version is too large to highlight changes.</p>}
            {lines.map((line,i)=><div className={"historyLine"+(line.number?"":" removedLine")} key={i}>
                <span className="historyLineNumber">{line.number ?? ""}</span>
                <code>{line.parts.length ? line.parts.map((part,j)=>part.kind === "added" ?
                    <ins key={j} className="added" data-change={part.change}>{part.text}</ins> : part.kind === "removed" ?
                    <del key={j} className="removed" data-change={part.change}>{part.text}</del> : <span key={j}>{part.text}</span>) : " "}</code>
            </div>)}
        </div>
        {count > 0 && <div className="historyNavigation" role="group" aria-label="Changes">
            <button title="Previous change" disabled={current <= 0} onClick={()=>move(-1)}><ChevronUp/></button>
            <span>{current < 0 ? count + " change" + (count === 1 ? "" : "s") : (current + 1) + " of " + count}</span>
            <button title="Next change" disabled={current >= count - 1} onClick={()=>move(1)}><ChevronDown/></button>
        </div>}
    </>;
}

