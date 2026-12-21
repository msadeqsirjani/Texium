// The cursors of other people, in a layer of their own so they never change how
// lines wrap. Adapted from Overleaf (cursor-highlights.ts).
// Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import {MapMode,RangeSet,RangeValue,StateEffect,StateField} from "@codemirror/state";
import {Direction,EditorView,hoverTooltip,layer,RectangleMarker,type Tooltip} from "@codemirror/view";

export type Cursor={position:number;label:string;color:string};

class CursorValue extends RangeValue{
    mapMode=MapMode.Simple;
    cursor:Cursor;
    constructor(cursor:Cursor){super();this.cursor=cursor;}
    eq(other:CursorValue){return other.cursor===this.cursor;}
}

/** Replace the cursors that the open file shows. */
export const setCursors=StateEffect.define<Cursor[]>();

const cursorField=StateField.define<RangeSet<CursorValue>>({
    create:()=>RangeSet.empty,
    update(value,tr){
        value=value.map(tr.changes);
        for(const effect of tr.effects)if(effect.is(setCursors))
            value=RangeSet.of(effect.value.map(cursor=>new CursorValue(cursor).range(Math.min(cursor.position,tr.newDoc.length))),true);
        return value;
    }
});

// The name shows while the pointer is over the cursor.
function tooltip(view:EditorView,pos:number):Tooltip|null{
    const cursors:Cursor[]=[];
    view.state.field(cursorField).between(pos,pos,(_from,_to,value)=>{cursors.push(value.cursor);});
    if(!cursors.length)return null;
    return {pos,end:pos,above:true,create(){
        const dom=document.createElement("div");
        dom.className="cursorTooltip";
        for(const {label,color} of cursors){
            const name=document.createElement("div");
            name.className="cursorLabel";
            name.style.setProperty("--cursor",color);
            name.textContent=label;
            dom.append(name);
        }
        return {dom};
    }};
}

class CursorMarker extends RectangleMarker{
    readonly color:string;
    constructor(color:string,left:number,top:number,height:number){
        super("remoteCursor",left,top,null,height);
        this.color=color;
    }
    draw(){const element=super.draw();element.style.setProperty("--cursor",this.color);return element;}
    update(element:HTMLElement,previous:CursorMarker){
        if(!super.update(element,previous))return false;
        element.style.setProperty("--cursor",this.color);
        return true;
    }
    eq(other:CursorMarker){return super.eq(other)&&this.color===other.color;}
}

const cursorLayer=layer({
    above:true,
    class:"remoteCursors",
    update:update=>update.docChanged||update.selectionSet||update.transactions.some(tr=>tr.effects.some(effect=>effect.is(setCursors))),
    markers(view){
        const markers:CursorMarker[]=[];
        const box=view.scrollDOM.getBoundingClientRect();
        const left=(view.textDirection===Direction.LTR?box.left:box.right-view.scrollDOM.clientWidth)-view.scrollDOM.scrollLeft;
        const top=box.top-view.scrollDOM.scrollTop;
        view.state.field(cursorField).between(view.viewport.from,view.viewport.to,(from,_to,{cursor})=>{
            const at=view.coordsAtPos(from);
            if(at)markers.push(new CursorMarker(cursor.color,at.left-left,at.top-top,at.bottom-at.top));
        });
        return markers;
    }
});

export const cursorHighlights=[cursorField,cursorLayer,hoverTooltip(tooltip,{hoverTime:1})];
