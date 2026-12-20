// Collapsible outline, asset preview, custom PDF zoom and history comparison.
import assert from "node:assert/strict";
import {spawn,execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {once} from "node:events";
import {chromium,type Browser} from "playwright-core";
import {flatOutline,nestOutline} from "../src/outline/nest.ts";

const outline=flatOutline(String.raw`\chapter{Intro}
\section[short]{One \label{a}\texorpdfstring{$x$}{x}}
\subsection{Deep}
% \section{No}
50\% \begin{verbatim}
\section{No}
\end{verbatim}
\newcommand{\foo}[1]{\section{#1}}
\def\bar{\section{No}}
\section*{Two
 lines}
\begin{frame}<1>[fragile]{Slide}
\end{frame}
\sectionmark{No}
\section{Open`);
assert.deepEqual(outline.map(item=>[item.line,item.title]),[[1,"Intro"],[2,"One x"],[3,"Deep"],[10,"Two lines"],[12,"Slide"]]);
assert.deepEqual(nestOutline(outline)[0].children?.map(item=>item.children?.length),[1,1]);

const cli=resolve(process.env.TEXIUM || "../target/debug/texium");
const cwd=mkdtempSync(join(tmpdir(),"Explore-"));
execFileSync(cli,["init"],{cwd});
const png="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
writeFileSync(join(cwd,"dot.png"),Buffer.from(png,"base64"));
writeFileSync(join(cwd,"broken.png"),"not an image");
writeFileSync(join(cwd,"data.csv"),"a,b\n1,2\n");
writeFileSync(join(cwd,"drawing.svg"),"<svg/>");
writeFileSync(join(cwd,"long.tex"),"\\section{One}\n\\subsection{Deep}\ntext\n\\section{Two}\n");
const mainText=readFileSync(join(cwd,"main.tex"),"utf8");
const server=spawn(cli,["serve"],{cwd,stdio:["ignore","pipe","ignore"]});
let browser:Browser|undefined;
const errors:string[]=[];
try {
    const [line]=await once(server.stdout,"data");
    server.stdout.resume();
    browser=await chromium.launch({channel:"chrome",headless:true});
    const page=await browser.newPage({viewport:{width:1440,height:860}});
    page.setDefaultTimeout(10000);
    page.on("pageerror",e=>{errors.push(e.message);console.log(e.stack);});
    const click=(sel:string)=>page.locator(sel).click();
    const visible=(sel:string,timeout?:number)=>page.locator(sel).waitFor({state:"visible",timeout});
    const hidden=(sel:string)=>page.locator(sel).waitFor({state:"hidden"});
    await page.goto(line.toString().split(/\s+/)[1],{waitUntil:"domcontentloaded"});
    await page.locator(".projectTitle a").first().click();
    await visible("#pdf canvas",35000);

    const open=async(name:string)=>{await click('#tree button[title="'+name+'"]');await visible('#filename[title="'+name+'"]');};
    await open("long.tex");
    await click('.outline-item-link:text-is("Deep")');await visible('#cursor:has-text("Ln 2")');
    await visible('.outline-item-link-highlight:text-is("Deep")');
    await visible('#crumbSection:has-text("One")');await visible('#crumbSection:has-text("Deep")');
    await click('.outline-item-expand-collapse-btn');
    await hidden('.outline-item-link:text-is("Deep")');await visible('.outline-item-link-highlight:text-is("One")');
    await click('.outline-item-expand-collapse-btn');await visible('.outline-item-link:text-is("Deep")');
    console.log("Collapsible outline passed");

    await click('#tree button[title="dot.png"]');await visible(".file-view-image canvas");
    await hidden("#surface");await visible("#toggleOutline:disabled");
    const [download]=await Promise.all([page.waitForEvent("download"),click(".file-view-buttons button")]);
    assert.equal(download.suggestedFilename(),"dot.png");
    assert.equal(readFileSync(await download.path()).toString("base64"),png);
    await click('#tree button[title="data.csv"]');await visible('.text-preview:has-text("1,2")');
    for(const name of ["drawing.svg","broken.png"]){
        await click('#tree button[title="'+name+'"]');await visible('.file-view[aria-label="'+name+'"] .no-preview:has-text("No preview available")');
    }
    await click('#tree button[title="long.tex"]');await visible("#surface");await hidden("#fileView");
    await page.keyboard.press("ControlOrMeta+k");await page.fill("#query","main.tex");await page.keyboard.press("Enter");
    await visible('#filename[title="main.tex"]');await visible('#tree .fileRow:has(>.selected):has-text("main.tex")');
    // The Enter that picks a file must not reach the document.
    await page.waitForTimeout(300);await visible('#state:text-is("Saved")');
    assert.equal(readFileSync(join(cwd,"main.tex"),"utf8"),mainText);
    console.log("Asset preview passed");

    await click("#zoom");await page.fill(".menuInput input","130%");await page.press(".menuInput input","Enter");
    await visible('#zoomLabel:text-is("130%")');await hidden("#popup");
    await click("#zoom");await page.fill(".menuInput input","2");await page.press(".menuInput input","Enter");
    await visible('#zoomLabel:text-is("10%")');
    console.log("Custom zoom passed");

    // Three versions of one file and one of another.
    await open("long.tex");
    const edit=async(text:string,fresh=true)=>{
        await click("#surface .cm-content");await page.keyboard.press("ControlOrMeta+Home");
        await page.keyboard.type(text);await visible('#state:text-is("Saved")');
        if(!fresh)return;
        // "Saved" means the server has the edit. Wait until it reaches the file.
        const file=join(cwd,(await page.locator("#filename").getAttribute("title"))!);
        for(let i=0;i<40&&!readFileSync(file,"utf8").startsWith(text);i++)await page.waitForTimeout(100);
        // Automatic saves merge, so age the newest version to make the next edit a new one.
        execFileSync("python3",["-c",`
import glob,os
for path in glob.glob(${JSON.stringify(join(cwd,".texium/history"))}+"/*/*.snapshot"):
    folder,name=os.path.split(path)
    os.rename(path,os.path.join(folder,str(int(name.split(".")[0])-400000)+".snapshot"))
`]);
    };
    await edit("Alpha ");await edit("Beta ");await open("main.tex");await edit("% Other ");await open("long.tex");await edit("Gamma ",false);
    const added=(text:string)=>page.waitForFunction(expected=>
        [...document.querySelectorAll("#history ins.added")].map(node=>node.textContent).join("")===expected,text);
    await click("[data-action=history]");await page.locator(".revision").nth(3).waitFor();
    const entries=await page.locator(".revision").allInnerTexts();
    assert.equal(entries.length,6,JSON.stringify(entries));
    await click('.revision >> nth=3 >> [title="Compare from this version"]');
    await visible('.historyDatetime:has-text("Comparing from")');
    await added("Gamma Beta Alpha ");
    assert.deepEqual(await page.locator(".revision").evaluateAll(rows=>rows.map(row=>(row as HTMLElement).dataset.position)),
        ["upperSelected","withinSelected","withinSelected","lowerSelected","belowSelected","belowSelected"]);
    assert.equal(await page.locator(".historyBadge").count(),2);await hidden("#restore");
    // Narrow the range from its middle, then look at the other changed file.
    await click('.revision >> nth=2 >> [title="Compare"]');await click('[role=menuitem]:has-text("Compare from this version")');
    await added("Gamma Beta ");
    await click('.historyFileList button[title="main.tex"]');await visible('#history ins.added:has-text("% Other")');
    await click('.revisionPick >> nth=2');await visible('.historyDatetime:has-text("Viewing")');await visible("#restore");
    await click('.revision >> nth=0 >> [title="Compare up to this version"]');await visible('.historyDatetime:has-text("Comparing from")');
    if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/compare.png")});
    console.log("History comparison passed");
    assert.deepEqual(errors,[]);
} finally {
    await browser?.close();
    server.kill();
    rmSync(cwd,{recursive:true,force:true});
}
