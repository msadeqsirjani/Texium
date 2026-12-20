// Adapted from Overleaf (tree-operations/outline.ts, get-children-lines.ts, breadcrumbs.tsx).
// Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
export type Outline={line:number;title:string;level:number;children?:Outline[]};
type FlatOutline=Pick<Outline,"line"|"title"|"level">[];

const levels:Record<string,number>={book:1,part:2,chapter:3,section:4,subsection:5,subsubsection:6,paragraph:7,subparagraph:8,frame:9};
const literal=/^(?:verbatim|lstlisting|minted|comment|filecontents)\*?$/;

// Position after the group that opens at `from`, or -1 when it is not closed.
function closing(text:string,from:number,open:string,close:string){
    for(let i=from,depth=0;i<text.length;i++){
        if(text[i]==="\\"){i++;continue;}
        if(text[i]===open)depth++;
        else if(text[i]===close&&!--depth)return i+1;
    }
    return -1;
}
const space=(text:string,from:number)=>from+text.slice(from).match(/^[ \t]*\n?[ \t]*/)![0].length;
// Read `[short]{title}` or `{title}` at a position.
function argument(text:string,from:number){
    let at=space(text,from);
    if(text[at]==="["||text[at]==="<"){
        const end=closing(text,at,text[at],text[at]==="["?"]":">");
        if(end<0)return undefined;
        return argument(text,end);
    }
    if(text[at]!=="{")return undefined;
    const end=closing(text,at,"{","}");
    return end<0?undefined:{title:text.slice(at+1,end-1),end};
}
function clean(title:string):string {
    const pdf=title.indexOf("\\texorpdfstring");
    if(pdf>=0){
        const tex=argument(title,pdf+15),plain=tex&&argument(title,tex.end);
        if(plain)return clean(title.slice(0,pdf)+plain.title+title.slice(plain.end));
    }
    return title.replace(/\\label\s*\{[^}]*\}/g,"").replace(/\s+/g," ").trim();
}

// Find headings and Beamer frames. Comments, verbatim text and macro definitions do not count.
export function flatOutline(source:string):FlatOutline {
    // Blank out comments without moving any line.
    const text=source.replace(/(\\[\s\S])|%.*/g,(match,escaped)=>escaped??" ".repeat(match.length));
    const items:FlatOutline=[];
    const pattern=/\\(?:(book|part|chapter|(?:sub){0,2}section|(?:sub)?paragraph)\*?(?![A-Za-z@])|begin\s*\{([^}]*)\}|((?:re)?newcommand|providecommand|def)(?![A-Za-z@]))/g;
    let line=1,counted=0;
    for(let match=pattern.exec(text);match;match=pattern.exec(text)){
        const [,heading,environment,definition]=match;
        if(definition){
            const body=text.indexOf("{",text.indexOf("\\",pattern.lastIndex)+1);
            const name=argument(text,pattern.lastIndex);
            const end=definition==="def"?(body<0?-1:closing(text,body,"{","}")):
                name?argument(text,name.end)?.end??-1:-1;
            if(end>0)pattern.lastIndex=end;
            continue;
        }
        if(environment&&literal.test(environment)){
            const end=text.indexOf("\\end{"+environment+"}",pattern.lastIndex);
            if(end<0)break;
            pattern.lastIndex=end;
            continue;
        }
        if(environment!==undefined&&environment!=="frame")continue;
        const found=argument(text,pattern.lastIndex);
        if(!found)continue;
        for(;counted<match.index;counted++)if(text[counted]==="\n")line++;
        items.push({line,title:clean(found.title),level:levels[heading??"frame"]});
        pattern.lastIndex=found.end;
    }
    return items;
}

export function nestOutline(flat:FlatOutline):Outline[] {
    const parentStack:Outline[]=[];
    const outline:Outline[]=[];
    for(const item of flat){
        const outlineItem:Outline={...item};
        // Pop all higher-leveled potential parents from the parent stack
        while(parentStack.length&&parentStack[parentStack.length-1].level>=outlineItem.level)parentStack.pop();
        // Append to parent if any, and otherwise add root element
        const parent=parentStack[parentStack.length-1];
        if(parent)(parent.children??=[]).push(outlineItem);
        else outline.push(outlineItem);
        parentStack.push(outlineItem);
    }
    return outline;
}

export function getChildrenLines(children?:Outline[]):number[] {
    return (children??[]).flatMap(child=>getChildrenLines(child.children).concat(child.line));
}

// The headings around a highlighted line, outermost first.
export function outlineHierarchy(items:Outline[],highlightedLine:number):Outline[] {
    for(const item of items){
        if(item.line===highlightedLine)return [item];
        if(getChildrenLines(item.children).includes(highlightedLine))
            return [item,...outlineHierarchy(item.children!,highlightedLine)];
    }
    return [];
}
