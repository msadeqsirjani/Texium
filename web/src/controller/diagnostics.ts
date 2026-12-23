/** Compiler diagnostics are shared by the report, source annotations and error banner. */
export type Level="error"|"warning"|"info";
export type Diagnostic={level:Level;raw:string;title:string;line:number;file?:string};
export type SourcePaths=Record<string,string>;

const normalized=(path:string)=>path.trim().replaceAll("\\","/");
function sourceFile(path:string,files:readonly string[],paths?:SourcePaths):string|undefined{
    const name=normalized(path);
    // The server has checked real filesystem paths against the project's index.
    // An unmapped absolute path may be a package on the host, not this project.
    if(paths){
        const mapped=Object.hasOwn(paths,name)?paths[name]:undefined;
        return mapped&&files.includes(mapped)?mapped:undefined;
    }
    const relative=name.replace(/^(\.\/)+/,"");
    return files.includes(relative)?relative:undefined;
}

export function diagnostics(log:string,files:readonly string[],paths?:SourcePaths):Diagnostic[]{
    const issues:Diagnostic[]=[];
    for(const raw of log.split(/\r?\n/)){
        const located=raw.match(/^(.+?\.(?:tex|sty|cls|bib)):\s*(\d+):\s*(.*)$/);
        if(located){
            const line=Number(located[2]);
            issues.push({level:"error",raw,title:located[3]||raw,line,
                file:line>0?sourceFile(located[1],files,paths):undefined});
            continue;
        }
        const level=raw.startsWith("! ")?"error":/^(?:Over|Under)full /.test(raw)?"info":
            /^(?:LaTeX|Package|Class|pdfTeX).*Warning/.test(raw)?"warning":undefined;
        if(level){
            const at=raw.match(/(?:input line |lines? )(\d+)/);
            issues.push({level,raw,title:raw.replace(/^! /,""),line:at?Number(at[1]):0});
        }
    }
    return issues;
}
