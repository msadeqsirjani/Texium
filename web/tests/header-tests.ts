// End-to-end checks with a disposable project and the real local compiler.
import assert from "node:assert/strict";
import {spawn,execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,existsSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {once} from "node:events";
import {chromium,type Browser,type Page} from "playwright-core";

const cli=resolve(process.env.TEXIUM || "../target/debug/texium");
const cwd=mkdtempSync(join(tmpdir(),"Academic-"));
execFileSync(cli,["init"],{cwd});
writeFileSync(join(cwd,"notes.tex"),"Included words\n\\label{fig:old}\n% \\label{fig:ignored}");
writeFileSync(join(cwd,"library.bib"),"@article{smith2026, title={Sample}}\n@book{brown2025, title={Book}}");
const server=spawn(cli,["serve"],{cwd,stdio:["ignore","pipe","ignore"]});
let browser:Browser|undefined,page!:Page;
const errors:string[]=[];
try {
    const [line]=await once(server.stdout,"data");
    server.stdout.resume();
    browser=await chromium.launch({channel:"chrome",headless:true});
    page=await browser.newPage({viewport:{width:1440,height:860}});
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(60000);
    page.on("pageerror",e=>{errors.push(e.message);console.log(e.stack);});
    const click=(sel:string)=>page.locator(sel).click();
    const visible=(sel:string)=>page.locator(sel).waitFor({state:"visible"});
    const hidden=(sel:string)=>page.locator(sel).waitFor({state:"hidden"});
    const esc=()=>page.keyboard.press("Escape");
    await page.goto(line.toString().split(/\s+/)[1],{waitUntil:"domcontentloaded"});
    await visible(".projectTitle a");
    assert.equal(await page.locator("#editor").count(),0);
    await click(".projectTitle a");
    await page.waitForSelector("#pdf canvas",{timeout:35000});
    await visible("#compile:enabled");
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll("[id]")].map(e=>e.id).filter((id,i,a)=>a.indexOf(id)!==i)),[]);
    const header=(name:string)=>page.locator('#menus button:text-is("'+name+'")');
    const row=(label:string,level=0)=>page.locator('#popup'+(level||"")+' > button[data-label="'+label+'"]');
    const menu=async (name:string,...labels:string[])=>{
        await header(name).click();
        for(const [i,label] of labels.entries())await row(label,i).click();
    };
    const screenshot=async (name:string)=>{
        if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/menu-"+name+".png")});
    };
    const editor=page.locator("#surface .cm-editor");
    const text=()=>editor.evaluate(async (el:HTMLElement)=>(await import("/api.js")).EditorView.findFromDOM(el)!.state.doc.toString());
    const select=async (value:string)=>editor.evaluate(async (el:HTMLElement,value)=>{
        const view=(await import("/api.js")).EditorView.findFromDOM(el)!;
        view.dispatch({changes:{from:0,to:view.state.doc.length,insert:value},selection:{anchor:0,head:value.length}});
    },value);
    const original=await text();
    for(const width of [841,960,1100,1152,1440]){
        await page.setViewportSize({width,height:820});
        const name=await page.locator("#title").boundingBox(),help=await header("Help").boundingBox();
        assert(help&&name&&name.x>=help.x+help.width-1,"title overlaps Help at "+width);
    }
    for(const [name,group,first] of [["File","Download","Source (.zip)"],["Insert","Math","Inline math"],["Insert","Figure","From computer"],["View","PDF zoom","Zoom in"]]){
        await header(name).click();
        await row(group).hover();
        await row(first,1).waitFor();
        assert(await row(group).evaluate(node=>node===document.activeElement));
        await screenshot(group.replace(" ","-"));
        await row(first,1).hover();
        await row(group).click();
        await visible("#popup1 button[data-label]:focus");
        await page.keyboard.press("ArrowLeft");await hidden("#popup1");
        await page.keyboard.press("ArrowRight");await visible("#popup1");
        await esc();await hidden("#popup1");await visible("#popup");
        await esc();await hidden("#popup");
    }
    await header("File").click();await header("Edit").hover();await row("Undo").waitFor();
    await page.keyboard.press("ArrowRight");await row("Math").waitFor();await esc();
    for(const [name,action,panel] of [["File","New file","#fileDialog"],["File","New folder","#fileDialog"],["File","Upload file","#fileDialog"],
        ["File","Make a copy","#commandDialog"],["File","Version history","#history"],["File","Settings","#preferences"],
        ["Edit","Go to line","#commandDialog"],["Insert","Comment",".reviewDraft"],["Insert","LaTeX comment","#commandDialog"],
        ["Insert","Cross-reference","#commandDialog"],["Help","Keyboard shortcuts","#preferences"]]){
        await menu(name,action);await visible(panel);await esc();await hidden(panel);
    }
    await menu("Insert","Table");
    await page.waitForFunction(()=>document.querySelector("#surface .cm-content")!.textContent!.includes("\\begin{tabular}{ccc}"));
    await menu("Edit","Undo");await page.waitForFunction(()=>!document.querySelector("#surface .cm-content")!.textContent!.includes("tabular"));
    await menu("File","Submit");await visible("#commandDialog");await esc();
    await menu("File","Word count");await visible("#commandDialog dd >> nth=0");
    assert.equal(await page.locator("#commandDialog dd").count(),7);await esc();
    for(const [label,extension] of [["Source (.zip)","zip"],["PDF (.pdf)","pdf"],["Word (.docx)","docx"],["Markdown (.md)","md"],["HTML (.html)","html"],["Current file","tex"]]){
        const [result]=await Promise.all([page.waitForEvent("download"),menu("File","Download",label)]);
        assert(result.suggestedFilename().endsWith("."+extension));
        assert(readFileSync(await result.path()).length>0);
    }
    await select(original.replace("\\end{document}","\\input{notes}\n\\end{document}"));
    const [converted]=await Promise.all([page.waitForEvent("download"),menu("File","Download","Markdown (.md)")]);
    assert(readFileSync(await converted.path(),"utf8").includes("Included words"));
    await select(original);await visible('#state:text-is("Saved")');
    console.log("Header flyouts, keyboard traversal, File actions, count and downloads passed");
    for(const [label,selector] of [["Show breadcrumbs","#breadcrumbs"],["Show editor tabs","#tabs"]]){
        const before=await page.isVisible(selector);
        await menu("View",label);assert.notEqual(await page.isVisible(selector),before);
        await menu("View",label);assert.equal(await page.isVisible(selector),before);
    }
    for(const [name,selector] of [["Editor only","main.solo"],["PDF only","main.pdfOnly"],["Split view","main:not(.solo):not(.pdfOnly)"]]){
        await menu("View",name);await visible(selector);
    }
    await menu("View","Focus mode");await visible("main.focusMode");await menu("View","Split view");await hidden("main.focusMode");
    await menu("View","Presentation mode");
    await page.waitForFunction(()=>document.fullscreenElement?.id==="pdf");
    await page.evaluate(()=>document.exitFullscreen());
    await menu("View","Show equation preview");
    await header("View").click();assert.equal(await row("Show equation preview").getAttribute("aria-checked"),"false");await row("Show equation preview").click();
    for(const label of ["Zoom in","Zoom out","Fit height","Fit width"])await menu("View","PDF zoom",label);
    await menu("View","Command palette");await page.fill("#commandDialog input","Word count");await page.keyboard.press("Enter");
    await visible("#commandDialog dd >> nth=0");await esc();
    await page.setViewportSize({width:320,height:540});
    await click("[data-action=mobileMenu]");await row("Insert").click();await row("Math",1).click();await row("Inline math",2).waitFor();
    assert(await page.locator(".editorMenu").evaluateAll(els=>els.every(el=>{
        const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1;
    })));
    await screenshot("mobile");
    await click("#popup2 .menuBack");await hidden("#popup2");await click("#popup1 .menuBack");await esc();
    await page.setViewportSize({width:1440,height:820});
    for(const [name,selector] of [["Inline math","Inline"],["Display math","Display"]]){
        await menu("Insert","Math",name);await visible('#equationForm [aria-pressed=true]:text-is("'+selector+'")');await esc();
    }
    await select("a\nb");await menu("Format","Increase indentation");assert.match(await text(),/^\s+a\n\s+b/);
    await menu("Format","Decrease indentation");assert.equal(await text(),"a\nb");
    await menu("Edit","Go to line");await page.fill("#commandDialog input","2");await click("#commandDialog button[type=submit]");
    await visible('#cursor:has-text("Ln 2")');
    await menu("Edit","Delete line");assert.equal(await text(),"a");
    await select("Sample");await menu("Format","Paragraph");assert.equal(await text(),"\\paragraph{Sample}");
    await menu("Format","Subparagraph");assert.equal(await text(),"\\subparagraph{Sample}");
    await menu("Format","Normal text");assert.equal(await text(),"Sample");
    await menu("Format","Uppercase");assert.equal(await text(),"SAMPLE");
    await menu("Format","Lowercase");assert.equal(await text(),"sample");
    await menu("Edit","Toggle comment");assert((await text()).startsWith("%"));
    await menu("Edit","Toggle comment");assert.equal(await text(),"sample");
    await menu("Edit","Select all");await menu("Format","Italics");assert.equal(await text(),"\\textit{sample}");
    await menu("Edit","Undo");assert.equal(await text(),"sample");await menu("Edit","Redo");assert.equal(await text(),"\\textit{sample}");
    await select("");await menu("Insert","Cross-reference");await click('#commandResults button:has-text("fig:old")');
    assert.equal(await text(),"\\ref{fig:old}");
    await menu("Insert","LaTeX comment");await page.fill("#commandDialog input","Check this");await click("#commandDialog button[type=submit]");
    assert.equal(await text(),"% Check this\n\\ref{fig:old}");
    await select("site");await menu("Insert","Link");await page.fill("#commandDialog input","https://example.org");
    await click("#commandDialog button[type=submit]");assert.equal(await text(),"\\href{https://example.org}{site}");
    await select("");await menu("Insert","Symbol");await page.fill("#commandDialog input","alpha");await page.keyboard.press("Enter");
    await hidden("#commandDialog");assert.equal(await text(),"\\ensuremath{\\alpha}");
    await select("");await menu("Insert","Citation");await visible('#commandResults button:has-text("smith2026")');
    await click('#commandResults button:has-text("smith2026")');assert.equal(await text(),"\\cite{smith2026}");
    console.log("View, small-screen navigation, math, editing, styles, links, symbols and citations passed");
    await select("");
    const png=await page.locator("#pdf canvas").first().screenshot();
    await menu("Insert","Figure","From computer");
    await page.setInputFiles("#commandDialog input",{name:"local.png",mimeType:"image/png",buffer:png});
    await click("#commandDialog button[type=submit]");await visible(".figurePreview canvas");await esc();
    await menu("Insert","Figure","From project files");await visible(".figurePreview canvas");await esc();
    await page.context().route("https://images.example.test/plot.png",route=>route.fulfill({contentType:"image/png",headers:{"Access-Control-Allow-Origin":"*"},body:png}));
    await menu("Insert","Figure","From URL");await page.fill("#commandDialog input","https://images.example.test/plot.png");
    await click("#commandDialog button[type=submit]");await visible(".figurePreview canvas");await esc();
    await select(original);await menu("File","Make a copy");
    await page.fill("#commandDialog input","Another paper");await click("#commandDialog button[type=submit]");
    await visible('#projectName:text-is("Another paper")');
    const recent=()=>page.evaluate(async()=>{
        const res=await fetch("/api/projects",{headers:{Authorization:"Bearer "+sessionStorage.getItem("session")}});
        return ((await res.json()) as {id:string;recent:number}[]).find(project=>project.id==="root")!.recent;
    });
    const opened=await recent();
    await menu("Insert","Figure","From another project");await visible('#commandResults button:has-text("local.png")');
    await click('#commandResults button:has-text("local.png")');await visible(".figurePreview canvas");
    assert.equal(await recent(),opened);
    assert(existsSync(join(cwd,"Texium Projects","Another paper","local-1.png")));await esc();
    await click("#title");await row("Rename").click();
    await page.fill("#commandDialog input","Renamed paper");await click("#commandDialog button[type=submit]");
    await visible('#projectName:text-is("Renamed paper")');await page.reload();
    await visible('#projectName:text-is("Renamed paper")');await click(".logo");await visible('.projectTitle a:text-is("Renamed paper")');
    assert.deepEqual(errors,[]);
    console.log("Figure upload, project selection, HTTPS import and project copy passed");
} catch(e) {
    if(page){
        console.log(await page.locator("#message,dialog[open] h2,[role=alert],.editorMenu").allTextContents().catch(()=>[]));
        await page.screenshot({path:resolve("../target/menu-failure.png")}).catch(()=>{});
    }
    throw e;
} finally {
    server.kill();
    await browser?.close();
    rmSync(cwd,{recursive:true,force:true});
}
