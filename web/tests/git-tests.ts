// Exercise local Git integration against a disposable bare remote. No network
// service or real credentials are needed.
import assert from "node:assert/strict";
import {execFileSync,spawn} from "node:child_process";
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {once} from "node:events";
import {chromium,type Browser,type Page} from "playwright-core";

const temp=realpathSync(mkdtempSync(join(tmpdir(),"Texium-git-")));
const seed=join(temp,"seed"),remote=join(temp,"remote.git"),upstream=join(temp,"upstream"),workspace=join(temp,"workspace");
const git=(cwd:string,...args:string[])=>execFileSync("git",args,{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
const identity=(cwd:string)=>{
    git(cwd,"config","user.name","Texium test");git(cwd,"config","user.email","texium@example.test");
    git(cwd,"config","commit.gpgsign","false");git(cwd,"config","core.autocrlf","false");
};
mkdirSync(seed);mkdirSync(workspace);
git(seed,"init","-q","-b","main");identity(seed);
const initial="\\documentclass{article}\n\\begin{document}\nInitial paragraph.\n\\end{document}\n";
writeFileSync(join(seed,"main.tex"),initial);git(seed,"add","main.tex");git(seed,"commit","-qm","Initial paper");
git(temp,"clone","--bare",seed,remote);git(temp,"clone",remote,upstream);identity(upstream);
const server=spawn(resolve(process.env.TEXIUM||"../target/debug/texium"),["serve"],{cwd:workspace,stdio:["ignore","pipe","inherit"]});
let browser:Browser|undefined;
try{
    const [line]=await once(server.stdout,"data");server.stdout.resume();
    const url=new URL(line.toString().split(/\s+/)[1]);
    const headers={Authorization:"Bearer "+url.hash.slice(1)};
    const api=async(path:string,method="GET",body?:unknown,project?:string)=>fetch(url.origin+"/api/"+path,{method,
        headers:{...headers,...(project?{"X-Texium-Project":project}:{}),"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
    // Invalid imports neither publish a project nor expose a secret-bearing URL.
    const invalid=await api("projects/git/Refused","POST",{remote:"https://user:secret@example.org/paper.git"});
    assert.equal(invalid.status,400);assert(!(await invalid.text()).includes("secret"));
    assert(!existsSync(join(workspace,"Texium Projects","Refused")));
    const unsafe=join(temp,"unsafe");git(temp,"clone",remote,unsafe);identity(unsafe);
    mkdirSync(join(unsafe,".texium"));writeFileSync(join(unsafe,".texium","private.json"),"{}");
    git(unsafe,"add","-f",".texium/private.json");git(unsafe,"commit","-qm","Private metadata fixture");
    const refused=await api("projects/git/Unsafe","POST",{remote:unsafe});assert.equal(refused.status,400);
    assert(!existsSync(join(workspace,"Texium Projects","Unsafe")));

    browser=await chromium.launch({channel:"chrome",headless:true});
    const page=await browser.newPage({viewport:{width:1450,height:900}});
    page.setDefaultTimeout(15000);
    await page.goto(url.toString());
    await page.locator("#newButton").click();await page.locator('[data-template="git"]').click();
    await page.fill("#gitRemote",remote);await page.fill("#newProjectName","Git research");
    await page.getByRole("button",{name:"Import project"}).click();
    await page.waitForURL(/project=/);await page.locator(".cm-content",{hasText:"Initial paragraph."}).waitFor();
    const root=join(workspace,"Texium Projects","Git research");identity(root);
    const project=new URL(page.url()).searchParams.get("project")!;
    const actual=()=>readFileSync(join(root,"main.tex"),"utf8");
    const menu=async(label:string)=>{
        await page.locator('#menus button:text-is("File")').click();
        await page.locator('#popup > button[data-label="Git"]').click();
        await page.locator('#popup1 > button[data-label="'+label+'"]').click();
    };
    const edit=async(target:Page,text:string)=>target.locator("#surface .cm-editor").evaluate(async(el:HTMLElement,text)=>{
        const view=(await import("/api.js")).EditorView.findFromDOM(el)!;
        view.dispatch({changes:{from:0,to:view.state.doc.length,insert:text}});
    },text);
    const choose=async(label:string,option:string)=>{await menu(label);await page.getByRole("option",{name:option}).click();};
    const finish=()=>page.locator("#commandDialog").waitFor({state:"hidden"});
    const commit=async(message:string)=>{
        await menu("Commit changes");await page.getByLabel("Commit message").fill(message);
        await page.getByRole("button",{name:"Commit changes",exact:true}).click();await finish();
    };
    await menu("Git status");await page.locator("#commandDialog dd:text-is('Clean')").waitFor();
    await page.keyboard.press("Escape");await finish();
    assert.equal(git(root,"rev-parse","--abbrev-ref","HEAD"),"main");
    console.log("Git import and clean status passed");

    const local=initial.replace("Initial paragraph.","Local committed paragraph.");
    await edit(page,local);
    await choose("Pull from remote","Pull now");
    await page.getByRole("alert").filter({hasText:"Commit or resolve your local changes"}).waitFor();
    assert.equal(actual(),local);await page.keyboard.press("Escape");await finish();
    await commit("Local browser edit");
    assert.equal(git(root,"show","HEAD:main.tex"),local.trim());
    assert(!git(root,"ls-files").includes(".texium"));
    await choose("Push commits","Push now");await finish();
    assert.equal(git(remote,"show","main:main.tex"),local.trim());
    console.log("Pending edits are saved, dirty pulls refused, and commits pushed without private metadata");

    const second=await browser.newPage({viewport:{width:1450,height:900}});second.setDefaultTimeout(15000);
    await second.goto(url.origin+"/?project="+project+url.hash);await second.locator(".cm-content",{hasText:"Local committed paragraph."}).waitFor();
    git(upstream,"pull","--ff-only");
    const incoming=local.replace("Local committed paragraph.","Upstream updated paragraph.");
    writeFileSync(join(upstream,"main.tex"),incoming);writeFileSync(join(upstream,"new.tex"),"From upstream\n");
    git(upstream,"add",".");git(upstream,"commit","-qm","Upstream update");git(upstream,"push");
    await choose("Pull from remote","Pull now");await finish();
    for(const tab of [page,second]){
        await tab.locator(".cm-content",{hasText:"Upstream updated paragraph."}).waitFor();
        await tab.locator('#tree button[title="new.tex"]').waitFor();
        // Dismiss notices about files that were deliberately pulled.
        for(const button of await tab.getByRole("button",{name:"Keep the file on disk"}).all())await button.click();
    }
    assert.equal(actual(),incoming);
    console.log("Pull refreshes project files and both live editor tabs");

    // The second tab has an unsent edit in a file the upstream deletes.
    await second.locator('#tree button[title="new.tex"]').click();
    await second.locator(".cm-content",{hasText:"From upstream"}).waitFor();
    await second.route("**/api/live/push",route=>route.abort());
    await edit(second,"Unsaved local notes\n");
    git(upstream,"rm","new.tex");git(upstream,"commit","-qm","Remove old notes");git(upstream,"push");
    await choose("Pull from remote","Pull now");await finish();
    await second.getByText("was removed while you had unsaved edits.").waitFor();
    const [download]=await Promise.all([second.waitForEvent("download"),second.getByRole("button",{name:"Download my text"}).click()]);
    assert.equal(download.suggestedFilename(),"new.tex");assert.equal(readFileSync(await download.path(),"utf8"),"Unsaved local notes\n");
    await second.unroute("**/api/live/push");
    assert(!existsSync(join(root,"new.tex")));
    console.log("A removed source retains another tab's unsent edits for download");

    const mine=incoming.replace("Upstream updated paragraph.","My conflicting paragraph.");
    await edit(page,mine);await commit("Local conflicting edit");
    const theirs=incoming.replace("Upstream updated paragraph.","Their conflicting paragraph.");
    writeFileSync(join(upstream,"main.tex"),theirs);git(upstream,"add","main.tex");git(upstream,"commit","-qm","Upstream conflicting edit");git(upstream,"push");
    await choose("Pull from remote","Pull now");await finish();
    await page.locator("#messageBody",{hasText:"Conflicting files: main.tex"}).waitFor();
    await page.locator(".cm-content",{hasText:"<<<<<<<"}).waitFor();
    assert(actual().includes("My conflicting paragraph.")&&actual().includes("Their conflicting paragraph."));
    await menu("Git status");await page.locator("#commandDialog dd:text-is('Conflict')").waitFor();await page.keyboard.press("Escape");await finish();
    const resolved=incoming.replace("Upstream updated paragraph.","Merged paragraph." );
    await edit(page,resolved);await page.locator('#state:text-is("Saved")').waitFor();
    // The integration asks explicitly for conflicts to be staged via Git.
    const gitHeaders={...headers,"X-Texium-Project":project};
    const saved=await fetch(url.origin+"/api/live/write",{method:"POST",headers:gitHeaders,body:"{}"});assert.equal(saved.status,200);
    git(root,"add","main.tex");await commit("Resolve merge");await choose("Push commits","Push now");await finish();
    assert.equal(git(root,"rev-list","--parents","-n","1","HEAD").split(" ").length,3);
    assert.equal(git(remote,"show","main:main.tex"),resolved.trim());
    console.log("Conflicting pulls preserve both sides, expose conflict status, and allow a resolved merge to be pushed");
}finally{
    await browser?.close();const stopped=once(server,"exit");server.kill();await stopped;rmSync(temp,{recursive:true,force:true});
}
