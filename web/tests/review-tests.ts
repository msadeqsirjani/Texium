// End-to-end checks with a disposable project and the real local compiler.
import assert from "node:assert/strict";
import {spawn,execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,existsSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {once} from "node:events";
import {chromium,type Browser,type Page} from "playwright-core";

// The test replaces the system share sheet and records the file it would receive.
declare global { interface Window { reviewFile?:string } }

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
    const hint="#iconHint:popover-open";
    async function hover(selector:string,text:string){
        await page.hover(selector);await visible(hint);
        const shown=(await page.textContent(hint))!;
        assert(shown.includes(text),shown);
        assert(await page.locator(hint).evaluate(node=>{
            const r=node.getBoundingClientRect();return r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;
        }));
    }
    await hover('.themes [title="Help"]',"Help");
    await esc();await hidden(hint);
    await click('[title="dark theme"]');
    await click(".projectTitle a");
    await page.waitForSelector("#pdf canvas",{timeout:35000});
    const dark=async()=>assert.equal(await page.getAttribute("html","data-dark"),"true");
    await dark();
    for(const selector of ["header",".cm-editor","#tabs","aside"]){
        assert.equal(await page.locator(selector).first().evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(27, 34, 44)",selector);
    }
    const shot=async (name:string)=>{if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/"+name+".png")});};
    await shot("editor-dark");
    await hover("[data-action=comments]","Review panel");await shot("editor-tooltip");
    await hover("[data-action=bold]","Bold");await visible("#iconHint kbd");
    await hover(".rail [data-action=settings]","Settings");
    await page.mouse.move(250,250);await hidden(hint);
    await page.keyboard.press("Tab");await page.focus("[data-action=history]");
    await visible(hint);assert.equal(await page.textContent(hint),"History");
    await esc();await hidden(hint);
    await click("[data-action=settings]");
    await hover("#done","Close settings");await esc();await hidden(hint);await visible("#preferences");
    await click("[data-panel=appearance]");await click('[title="system theme"]');
    await page.emulateMedia({colorScheme:"light"});await visible("html[data-dark=false]");
    await page.emulateMedia({colorScheme:"dark"});await visible("html[data-dark=true]");
    await click('[title="dark theme"]');await click("#done");
    const view=page.locator(".cm-editor").first();
    await view.evaluate(async (el:HTMLElement)=>{
        const v=(await import("/api.js")).EditorView.findFromDOM(el)!;
        v.focus();v.dispatch({selection:{anchor:0,head:10}});
    });
    const original=readFileSync(join(cwd,"main.tex"),"utf8");
    const comments="[data-action=comments]";
    const quoted=()=>page.evaluate(()=>[...document.querySelectorAll("#surface .reviewQuote")].map(e=>e.textContent).join(""));
    await page.locator("#surface .cm-content").dispatchEvent("pointerup");
    await click(".reviewTooltipButton");await visible(".reviewDraft textarea");
    assert.equal(await quoted(),original.slice(0,10));
    await page.fill(".reviewDraft textarea","Check this reference");await click(".reviewSubmit");
    await visible('.reviewEntry .reviewBody:text-is("Check this reference")');
    await page.fill(".reviewReply","Checked");await page.press(".reviewReply","Enter");
    await visible('.reviewMessage.reply .reviewBody:text-is("Checked")');await shot("editor-comments");
    await visible(".reviewQuote");await visible('#commentCount:text-is("1")');
    await click('.reviewEntry [title="Resolve comment"]');await hidden(".reviewEntry");await hidden(".reviewQuote");await hidden("#commentCount");
    await visible(".reviewEmpty");await click(comments);await hidden(".reviewPanel");
    assert.equal(readFileSync(join(cwd,".texium","theme"),"utf8"),"dark");
    await page.evaluate(()=>localStorage.removeItem("texium.theme"));
    await page.emulateMedia({colorScheme:"light"});
    await page.reload();await visible("#filename");await dark();
    await click(comments);await click('[title="Resolved comments"]');await visible(".reviewResolvedComment");
    await click('.reviewResolvedComment [title="Reopen"]');await visible(".reviewEntry");await visible('#commentCount:text-is("1")');
    await click('.reviewFooter button:has-text("Overview")');await click(".reviewQuoteLink");
    await click('.reviewFooter button:has-text("Current file")');
    assert.equal(await view.evaluate(async (el:HTMLElement)=>(await import("/api.js")).EditorView.findFromDOM(el)!.state.selection.main.to),10);
    assert.equal(readFileSync(join(cwd,"main.tex"),"utf8"),original);
    await page.waitForSelector("#pdf canvas",{timeout:35000});
    await visible("#viewer:not(.building)");await click("[data-action=share]");await shot("editor-share");
    const download=async (selector:string)=>{
        const [file]=await Promise.all([page.waitForEvent("download"),click(selector)]);
        return readFileSync(await file.path());
    };
    const clean=await download('#details button:text-is("Download project ZIP")');
    assert(!clean.includes("texium-comments.json"));
    if(await page.locator(".shareActions button").count()===2){
        await page.evaluate(()=>{navigator.share=async data=>{window.reviewFile=data?.files?.[0].name;};});
        await click('.shareActions button:text-is("Share via device")');
        await page.waitForFunction(()=>window.reviewFile?.endsWith("review.zip"));
    }
    const review=await download(".shareCopy button:first-of-type");
    assert(review.includes("texium-comments.json"));
    await esc();await click(".logo");await click("#newButton");await click('[data-template="import"]');
    await page.setInputFiles("#zipFile",{name:"Review.zip",mimeType:"application/zip",buffer:review});
    await click('#newProject button[type="submit"]');await visible('#projectName:text-is("Review")');
    await click(comments);await visible('.reviewBody:text-is("Checked")');
    await page.setViewportSize({width:320,height:560});await shot("comments-mobile");
    assert(await page.locator(".reviewPanel").evaluate(e=>e.getBoundingClientRect().right<=innerWidth+1));
    await page.locator('.reviewEntry [title="More options"]').first().click();await click('.reviewMenu button:text-is("Delete")');
    await click(".reviewDelete .danger");await hidden(".reviewEntry");await click('[title="Close review panel"]');await hidden(".reviewPanel");
    assert.deepEqual(errors,[]);
    console.log("Icon tooltips, editor themes, comments, source selection, replies, resolution and review ZIP round trip passed");
} catch(e) {
    if(page){
        console.log(await page.locator("#message,dialog[open] h2,[role=alert],.editorMenu").allTextContents().catch(()=>[]));
        await page.screenshot({path:resolve("../target/review-failure.png")}).catch(()=>{});
    }
    throw e;
} finally {
    server.kill();
    await browser?.close();
    rmSync(cwd,{recursive:true,force:true});
}
