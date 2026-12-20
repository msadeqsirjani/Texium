// Only decorate balanced, single-line groups. Leave unknown syntax editable.
const styles:Record<string,string>={
    textbf:"strong",textit:"italic",emph:"italic",underline:"underline",texttt:"mono",
    section:"h1",subsection:"h2",subsubsection:"h3",chapter:"h1",paragraph:"strong",subparagraph:"italic",caption:"caption"
};
type Group={command:string;start:number;from:number;to:number;style:string};
export function formattedGroups(line:string){
    const stack:Array<Omit<Group,"to">|null>=[];
    const groups:Group[]=[];
    for(let i=0;i<line.length;i++){
        if(line[i]==="%")break;
        if(line[i]==="\\"){
            const verb=/^\\verb\*?([^a-zA-Z\s])/.exec(line.slice(i,i+7));
            if(verb){
                const end=line.indexOf(verb[1],i+verb[0].length);
                if(end<0)break;
                i=end;continue;
            }
            const match=/^\\([a-zA-Z]+)\*?\{/.exec(line.slice(i,i+24));
            if(match && Object.hasOwn(styles,match[1])){
                const from=i+match[0].length;
                stack.push({command:match[1],style:styles[match[1]],start:i,from});
                i=from-1;
            }else i++;
        }else if(line[i]==="{")stack.push(null);
        else if(line[i]==="}"){
            const group=stack.pop();
            if(group)groups.push({...group,to:i});
        }
    }
    return groups;
}

export function listSource(text:string,kind:"enumerate"|"itemize"){
    const rows=text.split("\n");
    const last=rows.length-1;
    const begin=rows[0].trim().match(/^\\begin\{(itemize|enumerate)\}$/);
    if(begin && rows[last].trim()==="\\end{"+begin[1]+"}"){
        const body=rows.slice(1,-1);
        if(begin[1]===kind)return body.map(row=>row.replace(/^  \\item /,"")).join("\n");
        return ["\\begin{"+kind+"}",...body,"\\end{"+kind+"}"].join("\n");
    }
    return ["\\begin{"+kind+"}",...rows.map(row=>"  \\item "+row),"\\end{"+kind+"}"].join("\n");
}
