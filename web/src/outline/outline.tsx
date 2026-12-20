// Adapted from Overleaf (outline-list.tsx, outline-item.tsx, outline-root.tsx).
// Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import {memo,useEffect,useRef,useState,type MouseEvent} from "react";
import {createRoot,type Root} from "react-dom/client";
import {ChevronDown,ChevronRight} from "../ui/icons";
import {getChildrenLines,type Outline} from "./nest";

type Jump=(line:number,syncToPdf:boolean)=>void;

const OutlineItem=memo(function OutlineItem({outlineItem,jumpToLine,highlightedLine,matchesHighlightedLine,containsHighlightedLine}:{
    outlineItem:Outline;jumpToLine:Jump;highlightedLine?:number|null;matchesHighlightedLine?:boolean;containsHighlightedLine?:boolean;
}){
    const [expanded,setExpanded]=useState(true);
    const titleElement=useRef<HTMLButtonElement>(null);
    const wasHighlighted=useRef(false);
    const isHighlighted=!!matchesHighlightedLine||(!expanded&&!!containsHighlightedLine);
    useEffect(()=>{
        if(!wasHighlighted.current&&isHighlighted)titleElement.current?.scrollIntoView({block:"nearest"});
        wasHighlighted.current=isHighlighted;
    },[isHighlighted]);
    return <li className={"outline-item"+(outlineItem.children?"":" outline-item-no-children")} role="treeitem"
        aria-expanded={outlineItem.children?expanded:undefined} aria-current={isHighlighted} aria-label={outlineItem.title} translate="no">
        <div className="outline-item-row">
            {outlineItem.children&&<button className="outline-item-expand-collapse-btn" aria-label={expanded?"Collapse":"Expand"}
                onClick={()=>setExpanded(value=>!value)}>{expanded?<ChevronDown/>:<ChevronRight/>}</button>}
            <button className={"outline-item-link"+(isHighlighted?" outline-item-link-highlight":"")} ref={titleElement} data-line={outlineItem.line}
                onClick={(event:MouseEvent)=>jumpToLine(outlineItem.line,event.detail===2)}>{outlineItem.title}</button>
        </div>
        {expanded&&outlineItem.children&&<OutlineList outline={outlineItem.children} jumpToLine={jumpToLine}
            highlightedLine={containsHighlightedLine?highlightedLine:null} containsHighlightedLine={containsHighlightedLine}/>}
    </li>;
});

const OutlineList=memo(function OutlineList({outline,jumpToLine,isRoot,highlightedLine,containsHighlightedLine}:{
    outline:Outline[];jumpToLine:Jump;isRoot?:boolean;highlightedLine?:number|null;containsHighlightedLine?:boolean;
}){
    return <ul className={"outline-item-list"+(isRoot?" outline-item-list-root":"")} role={isRoot?"tree":"group"}>
        {outline.map((item,index)=>{
            const matches=!!containsHighlightedLine&&highlightedLine===item.line;
            const contains=!!containsHighlightedLine&&highlightedLine!=null&&getChildrenLines(item.children).includes(highlightedLine);
            // Only items around the highlighted line receive it, so the others stay memoized.
            return <OutlineItem key={item.level+"-"+index} outlineItem={item} jumpToLine={jumpToLine}
                highlightedLine={matches||contains?highlightedLine:null} matchesHighlightedLine={matches} containsHighlightedLine={contains}/>;
        })}
    </ul>;
});

let root:Root|undefined;
export function renderOutline(outline:Outline[],highlightedLine:number|null,jumpToLine:Jump){
    root??=createRoot(document.getElementById("outline")!);
    root.render(outline.length?
        <OutlineList outline={outline} jumpToLine={jumpToLine} isRoot highlightedLine={highlightedLine} containsHighlightedLine/>:
        <div className="outline-body-no-elements">We can’t find any sections or subsections in this file.</div>);
}
