import type {Diagnostic} from "@codemirror/lint";

const verbatim=/^(verbatim|Verbatim|BVerbatim|LVerbatim|lstlisting|minted|comment|filecontents)\*?$|^code\*?$|.+(code|example|listing|verbatim)\*?$/i;
const verbatimDefinition=/\\(?:DefineVerbatimEnvironment|lstnewenvironment|newtcblisting|NewTCBListing|newminted|newmintedfile)\s*\*?\s*\{([^{}]+)\}/g;
const defining=/^(newcommand|renewcommand|providecommand|DeclareRobustCommand|def|edef|gdef|xdef|let|newenvironment|renewenvironment|NewDocumentCommand|RenewDocumentCommand|NewDocumentEnvironment|RenewDocumentEnvironment)$/;
type Math={open:string;from:number;to:number;depth:number};
const closers:Record<string,string>={"$":"$","$$":"$$","\\(":"\\)","\\[":"\\]"};

// Report structural mistakes that stop LaTeX: environments, braces and math
// delimiters. Definitions are skipped because they often hold unbalanced parts.
export function checkLatex(source:string):Diagnostic[]{
    const found:Diagnostic[]=[];
    const error=(from:number,to:number,message:string)=>found.push({from,to,severity:"error",message,source:"Code check"});
    const envs:Array<{name:string;from:number;to:number}>=[];
    const braces:number[]=[];
    // Text inside math, such as \text{for $x$}, opens nested math at a deeper brace level.
    const math:Math[]=[];
    const custom=new Set(Array.from(source.matchAll(verbatimDefinition),match=>match[1].trim()));
    let definition=-1;
    const ignored=()=>definition>=0&&braces.length>definition;
    let i=0;
    const n=source.length;
    function group(at:number){
        let j=at;
        while(source[j]===" ")j++;
        if(source[j]!=="{")return null;
        const end=source.indexOf("}",j);
        const newline=source.indexOf("\n",j);
        if(end<0||(newline>=0&&newline<end))return null;
        return {name:source.slice(j+1,end).trim(),end:end+1};
    }
    function openMath(from:number,to:number,token:string){
        math.push({open:token,from,to,depth:braces.length});
    }
    function closeMath(from:number,to:number,token:string){
        const top=math.at(-1);
        if(!top)error(from,to,token+" closes math that was never opened.");
        else if(closers[top.open]!==token)error(from,to,token+" does not match "+top.open+".");
        math.pop();
    }
    const nested=()=>math.length>0&&braces.length>math.at(-1)!.depth;
    while(i<n){
        const ch=source[i];
        if(ch==="%"){
            const end=source.indexOf("\n",i);
            i=end<0?n:end;
            continue;
        }
        if(ch==="\n"){
            const next=source.indexOf("\n",i+1);
            const blank=next>=0&&!source.slice(i+1,next).trim();
            if(blank&&math.length&&!ignored()){
                error(math[0].from,math[0].to,"Math starting here is not closed before the paragraph ends.");
                math.length=0;
            }
            if(definition>=0&&braces.length<=definition)definition=-1;
            i++;
            continue;
        }
        if(ch==="{"){braces.push(i);i++;continue;}
        if(ch==="}"){
            if(braces.length)braces.pop();
            else error(i,i+1,"Unmatched closing brace.");
            i++;
            continue;
        }
        if(ch==="$"){
            const token=source[i+1]==="$"?"$$":"$";
            const to=i+token.length;
            if(!ignored()){
                if(!math.length||nested())openMath(i,to,token);
                else closeMath(i,to,token);
            }
            i=to;
            continue;
        }
        if(ch!=="\\"){i++;continue;}
        const next=source[i+1]??"";
        if(!/[A-Za-z@]/.test(next)){
            const token="\\"+next;
            if(!ignored()&&(next==="("||next==="[")){
                if(math.length&&!nested())error(i,i+2,token+" opens math inside "+math.at(-1)!.open+".");
                else openMath(i,i+2,token);
            }else if(!ignored()&&(next===")"||next==="]"))closeMath(i,i+2,token);
            i+=2;
            continue;
        }
        let j=i+1;
        while(j<n&&/[A-Za-z@]/.test(source[j]))j++;
        const name=source.slice(i+1,j);
        if(defining.test(name)){
            if(definition<0)definition=braces.length;
            i=j;
            continue;
        }
        if(name==="iffalse"){
            const end=source.indexOf("\\fi",j);
            i=end<0?n:end+3;
            continue;
        }
        if(name==="verb"||name==="lstinline"&&/[^\s{\[]/.test(source[j]??"")){
            const delimiter=source[j]==="*"?source[j+1]:source[j];
            const start=source[j]==="*"?j+2:j+1;
            const end=delimiter?source.indexOf(delimiter,start):-1;
            const newline=source.indexOf("\n",start);
            i=end>=0&&(newline<0||end<newline)?end+1:j;
            continue;
        }
        if((name==="begin"||name==="end")&&!ignored()){
            const arg=group(j);
            if(!arg){i=j;continue;}
            if(name==="begin"){
                if(verbatim.test(arg.name)||custom.has(arg.name)){
                    const close=source.indexOf("\\end{"+arg.name+"}",arg.end);
                    if(close<0){
                        error(i,arg.end,"\\begin{"+arg.name+"} is never closed.");
                        return found;
                    }
                    i=close+arg.name.length+6;
                    continue;
                }
                envs.push({name:arg.name,from:i,to:arg.end});
            }else{
                const depth=envs.map(e=>e.name).lastIndexOf(arg.name);
                if(depth<0)error(i,arg.end,"\\end{"+arg.name+"} has no matching \\begin.");
                else{
                    for(const open of envs.splice(depth+1))error(open.from,open.to,"\\begin{"+open.name+"} is closed by \\end{"+arg.name+"}.");
                    envs.pop();
                }
            }
            i=arg.end;
            continue;
        }
        i=j;
    }
    for(const open of envs)error(open.from,open.to,"\\begin{"+open.name+"} is never closed.");
    for(const at of braces)error(at,at+1,"Unclosed brace.");
    if(math.length)error(math[0].from,math[0].to,"Math starting here is never closed.");
    return found;
}
