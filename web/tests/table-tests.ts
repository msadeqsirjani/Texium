// The visual table editor: parsing, cells, borders, rows, columns, merging, widths and captions.
import assert from "node:assert/strict";
import {spawn,execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {once} from "node:events";
import {chromium,type Browser} from "playwright-core";

const cli=resolve(process.env.TEXIUM || "../target/debug/texium");
const cwd=mkdtempSync(join(tmpdir(),"Tables-"));
execFileSync(cli,["init"],{cwd});
const wrap=(body:string)=>String.raw`\documentclass{article}
\usepackage{array,booktabs}
\begin{document}
Text above the table.

More text above.

Still more text.

${body}

After.
\end{document}
`;
const table=String.raw`\begin{table}[htbp]
  \centering
  \begin{tabular}{|l|c|r|}
    \hline
    Method & \textbf{Score} & $x^2$ \\ \hline
    A \& B & 90\% & last % note & more
    \\ \hline
  \end{tabular}
\end{table}`;
writeFileSync(join(cwd,"main.tex"),wrap(table));
const server=spawn(cli,["serve"],{cwd,stdio:["ignore","pipe","ignore"]});
let browser:Browser|undefined;
const errors:string[]=[];
try {
    const [line]=await once(server.stdout,"data");
    server.stdout.resume();
    browser=await chromium.launch({channel:"chrome",headless:true});
    const context=await browser.newContext({viewport:{width:1600,height:900},permissions:["clipboard-read","clipboard-write"]});
    const page=await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror",e=>{errors.push(e.message);console.log(e.stack);});
    const click=(sel:string)=>page.locator(sel).click();
    const visible=(sel:string,timeout?:number)=>page.locator(sel).first().waitFor({state:"visible",timeout});
    const hidden=(sel:string)=>page.locator(sel).first().waitFor({state:"hidden"});
    const key=(name:string)=>page.keyboard.press(name);
    const text=()=>page.locator("#surface .cm-editor").evaluate(async el=>(await import("/api.js")).EditorView.findFromDOM(el as HTMLElement)!.state.doc.toString());
    const setText=(value:string)=>page.locator("#surface .cm-editor").evaluate(async (el,insert)=>{
        const view=(await import("/api.js")).EditorView.findFromDOM(el as HTMLElement)!;
        view.dispatch({changes:{from:0,to:view.state.doc.length,insert}});
    },value);
    // Source of the tabular, without the spaces that do not matter to LaTeX.
    const body=async()=>(await text()).match(/\\begin\{tabular\}[\s\S]*\\end\{tabular\}/)![0].replace(/\s+/g,"");
    const is=async(expected:string)=>assert.equal(await body(),expected.replace(/\s+/g,""));
    const cell=(index:number)=>page.locator(".table-generator-cell").nth(index);
    const option=async(menu:string,name:string)=>{await click(menu);await page.locator('[role=menuitem]').filter({hasText:name}).first().click();};
    await page.goto(line.toString().split(/\s+/)[1],{waitUntil:"domcontentloaded"});
    await click(".projectTitle a");await visible("#pdf canvas",35000);
    await click("#visual");await visible(".table-generator");

    assert.deepEqual(await page.locator(".table-generator-cell").evaluateAll(cells=>cells.map(cell=>cell.querySelector("math")?"math":cell.textContent)),
        ["Method","Score","math","A & B","90%","last"]);
    await visible(".table-generator-cell .tex-strong");
    assert.equal(await text(),wrap(table));

    // Keyboard: select, replace, move, leave a cell unchanged with Escape, undo.
    await cell(0).click();await visible(".table-generator-floating-toolbar");
    await page.keyboard.type("R&D 5%");await key("Enter");
    await is(String.raw`\begin{tabular}{|l|c|r|}\hline R\&D5\%&\textbf{Score}&$x^2$\\\hline A\&B&90\%&last%note&more\\\hline\end{tabular}`);
    await key("ControlOrMeta+z");assert.equal(await text(),wrap(table));
    await key("Tab");await key("ArrowDown");await key("Enter");await page.keyboard.type("x");await key("Escape");
    assert.equal(await text(),wrap(table));
    await key("Shift+ArrowLeft");assert.equal(await page.locator(".table-generator-cell.selected").count(),2);
    await key("Delete");
    await is(String.raw`\begin{tabular}{|l|c|r|}\hline Method&\textbf{Score}&$x^2$\\\hline &&last%note&more\\\hline\end{tabular}`);
    await key("ControlOrMeta+z");assert.equal(await text(),wrap(table));
    console.log("Cell rendering, keyboard editing and undo passed");

    const simple=String.raw`\begin{table}
\begin{tabular}{|l|c|r|}
\hline
A & B & C \\ \hline
D & E & F \\ \hline
\end{tabular}
\end{table}`;
    await setText(wrap(simple));await cell(0).click();
    await option("#table-generator-borders-dropdown","Booktabs");
    await is(String.raw`\begin{tabular}{lcr}\toprule A&B&C\\\midrule D&E&F\\\bottomrule\end{tabular}`);
    await option("#table-generator-borders-dropdown","No borders");
    await is(String.raw`\begin{tabular}{lcr}A&B&C\\D&E&F\\\end{tabular}`);
    await option("#table-generator-borders-dropdown","All borders");
    await is(String.raw`\begin{tabular}{|l|c|r|}\hline A&B&C\\\hline D&E&F\\\hline\end{tabular}`);
    await visible("#table-generator-align-dropdown:disabled");
    await click(".column-selector >> nth=0");await click("#table-generator-align-dropdown");await click("#table-generator-align-right");
    await is(String.raw`\begin{tabular}{|r|c|r|}\hline A&B&C\\\hline D&E&F\\\hline\end{tabular}`);
    await option("#table-generator-add-dropdown","Insert column right");
    await is(String.raw`\begin{tabular}{|r|l|c|r|}\hline A&&B&C\\\hline D&&E&F\\\hline\end{tabular}`);
    await click("#table-generator-remove-column-row");
    await is(String.raw`\begin{tabular}{|r|c|r|}\hline A&B&C\\\hline D&E&F\\\hline\end{tabular}`);
    await click(".row-selector >> nth=1");await option("#table-generator-add-dropdown","Insert row below");
    await is(String.raw`\begin{tabular}{|r|c|r|}\hline A&B&C\\\hline D&E&F\\\hline&&\\\hline\end{tabular}`);
    await click("#table-generator-remove-column-row");
    await is(String.raw`\begin{tabular}{|r|c|r|}\hline A&B&C\\\hline D&E&F\\\hline\end{tabular}`);
    await cell(3).click();await cell(4).click({modifiers:["Shift"]});await click("#table-generator-merge-cells");
    await is(String.raw`\begin{tabular}{|r|c|r|}\hline A&B&C\\\hline\multicolumn{2}{|c|}{DE}&F\\\hline\end{tabular}`);
    assert.equal(await cell(3).getAttribute("colspan"),"2");
    await cell(3).click();await click("#table-generator-merge-cells");
    await is(String.raw`\begin{tabular}{|r|c|r|}\hline A&B&C\\\hline D E&&F\\\hline\end{tabular}`);
    console.log("Borders, alignment, rows, columns and merging passed");

    await click(".column-selector >> nth=1");await option("#format_text_wrap","Fixed width, wrap text");
    await page.locator("#tableWidthDialog input").fill("30");await click("#tableWidthDialog button[type=submit]");await hidden("#tableWidthDialog");
    await is(String.raw`\begin{tabular}{|r|>{\centering\arraybackslash}p{0.3\linewidth}|r|}\hline A&B&C\\\hline D E&&F\\\hline\end{tabular}`);
    await visible('.table-generator-column-indicator-button:has-text("30%")');
    await option("#format_text_wrap","Stretch width to text");
    await is(String.raw`\begin{tabular}{|r|c|r|}\hline A&B&C\\\hline D E&&F\\\hline\end{tabular}`);
    await option("#table-generator-caption-dropdown","Caption above");
    assert.match(await text(),/\\begin\{table\}\s*\\caption\{Caption\}\s*\\label\{tab:my_table\}\s*\\begin\{tabular\}/);
    await option("#table-generator-caption-dropdown","Caption below");
    assert.match(await text(),/\\end\{tabular\}\s*\\caption\{Caption\}\s*\\label\{tab:my_table\}\s*\\end\{table\}/);
    await option("#table-generator-caption-dropdown","No caption");
    assert.doesNotMatch(await text(),/caption|label/);
    console.log("Column widths and captions passed");

    await cell(0).click();await cell(4).click({modifiers:["Shift"]});await key("ControlOrMeta+c");
    await page.waitForFunction(async()=>(await navigator.clipboard.readText()).includes("A"));
    assert.deepEqual((await page.evaluate(()=>navigator.clipboard.readText())).split("\n").map(row=>row.split("\t").map(value=>value.trim())),[["A","B"],["D E",""]]);
    await page.evaluate(()=>navigator.clipboard.writeText("1\t2\n3\t4"));await cell(1).click();await key("ControlOrMeta+v");
    await is(String.raw`\begin{tabular}{|r|c|r|}\hline A&1&2\\\hline D E&3&4\\\hline\end{tabular}`);
    await click("#table-generator-show-help");await visible("#tableHelpDialog");await click("#tableHelpDialog button[type=submit]");await hidden("#tableHelpDialog");
    await key("ControlOrMeta+Enter");await visible("#viewer.building");await visible('#result:text-is("PDF up to date")',35000);
    await cell(0).click();await click("#table-generator-remove-table");assert.equal(await text(),wrap(""));
    console.log("Clipboard, help, compilation and removal passed");

    // Tables the editor cannot show stay as source with a notice.
    for(const unsupported of [String.raw`\begin{tabular}{cc} a & b & c \\ \end{tabular}`,String.raw`\begin{tabular}{c} {a \\ \end{tabular}`,
        String.raw`\begin{tabularx}{\textwidth}{XX} a & b \\ \end{tabularx}`,String.raw`\begin{tabular}{c} a \\`]){
        await setText(wrap(unsupported));await visible(".table-generator-error-container");
        assert.equal(await page.locator(".table-generator-table").count(),0);assert.equal(await text(),wrap(unsupported));
    }
    await setText(wrap(String.raw`% \begin{tabular}{c} a \\ \end{tabular}`));await hidden(".table-generator-error-container");
    await setText(wrap(String.raw`\resizebox{\linewidth}{!}{\begin{tabular}[t]{@{}l!{:}p{2cm}@{}} a & {b & c} \\[2pt] d & $e & f$ \end{tabular}}`));
    await visible(".table-generator-table");assert.equal(await page.locator(".table-generator-cell").count(),4);
    await page.locator(".reviewModeToggle").click();await page.getByText("Viewing",{exact:true}).click();
    await cell(0).click();assert.equal(await page.locator(".table-generator-floating-toolbar").count(),0);
    console.log("Unsupported, nested and read-only tables passed");
    assert.deepEqual(errors,[]);
} finally {
    await browser?.close();
    server.kill();
    rmSync(cwd,{recursive:true,force:true});
}
