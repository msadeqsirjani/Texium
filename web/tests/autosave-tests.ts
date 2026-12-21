// Automatic saving, history grouping, recovery from failures and outside changes.
import assert from "node:assert/strict";
import {spawn,execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {once} from "node:events";
import {chromium,type Browser} from "playwright-core";

const cli=resolve(process.env.TEXIUM || "../target/debug/texium");
const cwd=mkdtempSync(join(tmpdir(),"Autosave-"));
execFileSync(cli,["init"],{cwd});
writeFileSync(join(cwd,"notes.tex"),"Notes\n");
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
    const visible=(sel:string,timeout?:number)=>page.locator(sel).waitFor({state:"visible",timeout});
    const hidden=(sel:string)=>page.locator(sel).waitFor({state:"hidden"});
    const saved=()=>visible('#state:text-is("Saved")');
    const unsaved=()=>visible('#state:text-is("Unsaved changes")');
    const disk=()=>readFileSync(join(cwd,"notes.tex"),"utf8");
    // "Saved" means the server has every edit. It writes the file within two seconds.
    const written=async(expected:string)=>{
        for(let i=0;i<40&&disk()!==expected;i++)await page.waitForTimeout(100);
        assert.equal(disk(),expected);
    };
    await page.goto(line.toString().split(/\s+/)[1],{waitUntil:"domcontentloaded"});
    await page.locator(".projectTitle a").first().click();
    await visible("#pdf canvas",35000);
    await page.click('#tree button[title="notes.tex"]');await visible('#filename[title="notes.tex"]');
    await page.click("#surface .cm-content");await page.keyboard.press("ControlOrMeta+Home");

    await page.keyboard.type("One ");await unsaved();assert.equal(disk(),"Notes\n");
    await saved();await written("One Notes\n");
    // Continuous typing is saved too: the timer starts at the first unsaved edit.
    const typing=page.keyboard.type("a long stretch of typing without a pause ",{delay:150});
    await page.waitForTimeout(4500);assert.notEqual(disk(),"One Notes\n");
    await typing;await saved();
    const text="One a long stretch of typing without a pause Notes\n";
    await written(text);
    await page.click("[data-action=history]");await visible("#history");
    await page.locator(".revisionPick").first().waitFor();
    assert.equal(await page.locator(".revisionPick").count(),2,"one version and the original");
    await page.click("#history .dialogClose");await hidden("#history");
    console.log("Automatic saves and history grouping passed");

    // Opening the project list saves first instead of refusing.
    await page.click("#surface .cm-content");await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("Two ");await page.click(".logo");await visible(".projectTitle a");
    assert.equal(disk(),"Two "+text);
    await page.locator(".projectTitle a").first().click();await visible("#pdf canvas",35000);
    await page.click('#tree button[title="notes.tex"]');await visible('#filename[title="notes.tex"]');

    // Without a server, edits stay in the editor and a warning appears after 15 seconds.
    await page.route("**/api/live/push",route=>route.abort());
    await page.click("#surface .cm-content");await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("Three ");
    await visible('#globalAlerts .notification-type-warning:has-text("Saving notes.tex...")',20000);
    await hidden("#message");assert.equal(disk(),"Two "+text);
    if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/unsaved.png")});
    await page.unroute("**/api/live/push");
    await saved();await hidden("#globalAlerts .notification");await written("Three Two "+text);
    console.log("Unsaved warning and recovery passed");

    // Never overwrite a change made by another program: the editor loads it instead.
    writeFileSync(join(cwd,"notes.tex"),"Changed outside\n");
    await page.keyboard.type("Four ");
    await visible('#connectionAlerts :text("changed on disk")');
    await page.locator("#surface .cm-content",{hasText:"Changed outside"}).waitFor();
    await page.waitForTimeout(2500);assert.equal(disk(),"Changed outside\n");
    // The replaced text, with the edit that never reached the disk, comes back on request.
    await page.click('button:text-is("Restore my text")');await hidden('#connectionAlerts .notification');
    await saved();await written("Three Four Two "+text);
    console.log("Outside change protection passed");

    // Cmd/Ctrl+S compiles, as in Overleaf.
    page.on("dialog",dialog=>dialog.accept());
    await page.reload({waitUntil:"domcontentloaded"});await visible("#pdf canvas",35000);
    await visible('#result:text-is("PDF up to date")');
    await page.click("#surface .cm-content");
    const build=page.waitForRequest(request=>request.url().endsWith("/api/build"));
    await page.keyboard.press("ControlOrMeta+s");await build;
    await visible('#result:text-is("PDF up to date")',35000);
    console.log("Save shortcut compiles");
    assert.deepEqual(errors,[]);
} finally {
    await browser?.close();
    server.kill();
    rmSync(cwd,{recursive:true,force:true});
}
