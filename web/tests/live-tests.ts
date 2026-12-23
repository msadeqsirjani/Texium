// Live editing: headless clients with random concurrent edits converge on the
// server's text and the file on disk, then two browser tabs type at once.
import assert from "node:assert/strict";
import {spawn,type ChildProcess} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {createServer,type AddressInfo} from "node:net";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {once} from "node:events";
import {EditorState} from "@codemirror/state";
import {chromium,type Browser} from "playwright-core";
import {Connection,liveExtension,openDocument,type Api} from "../src/live/connection.ts";
import {Poller} from "../src/live/poll.ts";

const cwd=mkdtempSync(join(tmpdir(),"Live-"));
const sample="\\documentclass{article}\n\\begin{document}\nShared 😀 text.\n\\end{document}\n";
writeFileSync(join(cwd,"main.tex"),sample);
writeFileSync(join(cwd,"shared.tex"),"First line\nSecond line\n");
const many=["a","b","c","d","e","f","g","h"];
for(const name of many)writeFileSync(join(cwd,name+".tex"),name+"\n");
const server=spawn(resolve(process.env.TEXIUM||"../target/debug/texium"),["serve"],{cwd,stdio:["ignore","pipe","inherit"]});
const sleep=(ms:number)=>new Promise(done=>setTimeout(done,ms));
let browser:Browser|undefined;
let accounts:ChildProcess|undefined;
try{
    const [line]=await once(server.stdout,"data");
    server.stdout.resume();
    const url=new URL(line.toString().split(/\s+/)[1]);
    const headers={Authorization:"Bearer "+url.hash.slice(1),"X-Texium-Project":"root"};
    const api:Api={
        get:route=>fetch(url.origin+"/api/"+route,{headers}),
        post:(route,body,signal)=>fetch(url.origin+"/api/"+route,{method:"POST",headers:{...headers,"Content-Type":"application/json"},body,signal})
    };

    // A remote update can arrive before an in-flight push is refused as stale.
    // Its rebase must schedule another push even when the user stops typing.
    {
        let state=EditorState.create({doc:"a",extensions:liveExtension({epoch:1,version:0,text:"a"})});
        let firstReply!:(response:Response)=>void;
        const first=new Promise<Response>(done=>firstReply=done);
        const sent:{version:number;updates:{clientID:string;changes:unknown}[]}[]=[];
        let notify!:()=>void;
        const next=new Promise<void>(done=>notify=done);
        const fake:Api={get:async()=>{throw Error("Unexpected request");},post:async(_route,body)=>{
            sent.push(JSON.parse(body));
            if(sent.length===1)return first;
            notify();return Response.json({ok:true,version:2});
        }};
        const fakePoller={add(){},remove(){},nudge(){},refresh(){}} as unknown as Poller;
        const connection=new Connection(fake,fakePoller,"main.tex",1,{state:()=>state,apply:tr=>{state=tr.state;},
            reload:()=>{throw Error("Unexpected reload");},synced:()=>{}});
        try{
            state=state.update({changes:{from:1,insert:"b"}}).state;
            const flushed=connection.flush(5000);void flushed.catch(()=>{});
            assert.equal(sent[0].version,0);
            await connection.receive({updates:[{clientID:"remote",changes:[[0,"x"],1]}]});
            firstReply(Response.json({ok:false}));
            await Promise.race([next,sleep(2000).then(()=>{throw Error("Rebased edits were never sent");})]);
            assert.equal(sent[1].version,1);
            await connection.receive({updates:sent[1].updates});
            await flushed;assert.equal(state.doc.toString(),"xab");assert(!connection.pending);
        }finally{connection.stop();}
        console.log("Rebased pending edits retry after a stale in-flight push");
    }

    // Three clients edit at random, each pushing as it goes.
    const opened=await openDocument(api,"main.tex");
    const pollers:Poller[]=[];
    const clients=[0,1,2].map(()=>{
        const client={state:EditorState.create({doc:opened.text,extensions:liveExtension(opened)}),connection:undefined as unknown as Connection};
        const poller=new Poller(api);
        pollers.push(poller);
        client.connection=new Connection(api,poller,"main.tex",opened.epoch,{
            state:()=>client.state,
            apply:transaction=>{client.state=transaction.state;},
            reload:()=>{throw Error("unexpected reload");},
            synced:()=>{}
        });
        return client;
    });
    let seed=7;
    const random=(n:number)=>{seed=(seed*1103515245+12345)%2147483648;return seed%n;};
    for(let round=0;round<300;round++){
        const client=clients[random(3)];
        const length=client.state.doc.length;
        const from=random(length+1),to=Math.min(length,from+random(4));
        // Never split the emoji, which is two UTF-16 units.
        const text=client.state.doc.toString();
        const safe=(at:number)=>at>0&&at<text.length&&text.charCodeAt(at-1)>=0xd800&&text.charCodeAt(at-1)<0xdc00?at+1:at;
        const insert=["a","é","\n","😀",""][random(5)];
        client.state=client.state.update({changes:{from:safe(from),to:Math.max(safe(from),safe(to)),insert}}).state;
        client.connection.changed();
        if(random(4)===0)await sleep(random(30));
    }
    for(const client of clients)await client.connection.flush(20000);
    const serverText=async()=>(await openDocument(api,"main.tex")).text;
    for(let i=0;i<100;i++){
        const expected=await serverText();
        if(clients.every(client=>client.state.doc.toString()===expected))break;
        await sleep(100);
    }
    const shared=await serverText();
    for(const client of clients)assert.equal(client.state.doc.toString(),shared,"a client did not converge");
    for(const poller of pollers)poller.stop();
    // The text reaches the disk two seconds after the first unsaved edit.
    await sleep(2600);
    assert.equal(readFileSync(join(cwd,"main.tex"),"utf8"),shared);
    console.log("Three clients with random concurrent edits converged on the server and the disk");

    // Browsers allow six connections per site. Opening many files must not use them up.
    browser=await chromium.launch({channel:"chrome",headless:true});
    const busy=await browser.newPage();busy.setDefaultTimeout(8000);
    await busy.goto(url.origin+"/?project=root"+url.hash);await busy.locator(".cm-content").waitFor();
    for(const name of many){
        await busy.click(`#tree button[title="${name}.tex"]`);await busy.locator(`#filename[title="${name}.tex"]`).waitFor({timeout:5000});
    }
    await busy.close();
    console.log("Many open files share one request");

    // Two tabs type into one file at the same time.
    const tab=async()=>{
        const page=await browser!.newPage({viewport:{width:1300,height:800}});
        page.setDefaultTimeout(15000);
        await page.addInitScript(()=>localStorage.setItem("texium.view.root",JSON.stringify({tabs:true})));
        await page.goto(url.origin+"/?project=root"+url.hash);
        await page.locator(".cm-content").waitFor();
        await page.click('#tree button[title="shared.tex"]');await page.locator('#filename[title="shared.tex"]').waitFor();
        return page;
    };
    const [left,right]=[await tab(),await tab()];
    const type=async(page:typeof left,text:string)=>{
        await page.locator(".cm-line",{hasText:"First line"}).click();await page.keyboard.press("End");
        await page.keyboard.type(text,{delay:15});
    };
    await Promise.all([type(left," left side"),type(right," right side")]);
    const both=async()=>{
        const [a,b]=await Promise.all([left,right].map(page=>page.locator(".cm-content").innerText()));
        return a===b&&a.includes("left side")&&a.includes("right side");
    };
    for(let i=0;i<50&&!await both();i++)await sleep(100);
    assert(await both(),"the tabs show different text");
    await left.locator('#state:text-is("Saved")').waitFor();await right.locator('#state:text-is("Saved")').waitFor();
    await sleep(2600);
    const disk=readFileSync(join(cwd,"shared.tex"),"utf8");
    assert(disk.includes("left side")&&disk.includes("right side"),disk);
    console.log("Two tabs typing at once share one text");

    // Each tab shows where the other's cursor is, also while text above it changes.
    const top=async()=>(await left.locator(".remoteCursor").boundingBox())!.y;
    await right.locator(".cm-line",{hasText:"Second line"}).click();
    await left.locator(".remoteCursor").waitFor();await sleep(600);
    const second=await top();
    const row=(await left.locator(".cm-line",{hasText:"Second line"}).boundingBox())!;
    assert(Math.abs(second-row.y)<row.height,"the cursor is on another line");
    await left.locator(".cm-line",{hasText:"First line"}).click();await left.keyboard.press("Home");await left.keyboard.press("Enter");
    await sleep(600);assert(Math.abs(await top()-second-row.height)<3,"the cursor did not move with its line");
    await left.keyboard.press("Backspace");
    await right.locator(".cm-line",{hasText:"First line"}).click();await sleep(600);
    assert(await top()<second-row.height/2,"the cursor did not follow a click");
    const passing=await browser.newPage();
    await passing.goto(url.origin+"/?project=root"+url.hash);await passing.click('#tree button[title="shared.tex"]');
    await left.waitForFunction(()=>document.querySelectorAll(".remoteCursor").length===2);
    await passing.close({runBeforeUnload:true});
    await left.waitForFunction(()=>document.querySelectorAll(".remoteCursor").length===1,undefined,{timeout:5000});
    console.log("Cursors of other tabs follow edits and disappear with the tab");

    // Review threads follow edits from both tabs, and remain accessible in the
    // overview after their entire selection is deleted.
    await left.locator(".cm-line",{hasText:"Second line"}).click();
    await left.keyboard.press("End");await left.keyboard.press("Enter");
    await left.keyboard.type("Anchor phrase");
    await left.keyboard.press("Home");await left.keyboard.press("Shift+End");
    await left.keyboard.press("ControlOrMeta+Alt+KeyM");
    await left.fill(".reviewDraft textarea","Discuss this passage");
    await left.click(".reviewSubmit");
    await left.locator('.reviewBody:text-is("Discuss this passage")').waitFor();
    await right.locator(".reviewIndicator").click();
    await right.locator('.reviewBody:text-is("Discuss this passage")').waitFor();
    await right.locator(".cm-line",{hasText:"Second line"}).click();
    await right.keyboard.press("Home");await right.keyboard.press("Enter");
    await left.waitForFunction(()=>document.querySelector(".reviewQuote")?.textContent==="Anchor phrase");
    await right.locator(".cm-line",{hasText:"Anchor phrase"}).click();
    await right.keyboard.press("Home");await right.keyboard.press("Shift+End");await right.keyboard.press("Backspace");
    await left.locator(".reviewQuote").waitFor({state:"hidden"});
    await left.getByRole("tab",{name:"Overview"}).click();
    await left.getByText("Quoted text removed").waitFor();
    await left.locator('.reviewBody:text-is("Discuss this passage")').waitFor();
    await left.getByTitle("Close review panel").click();await right.getByTitle("Close review panel").click();
    console.log("Review threads follow live edits and survive a removed selection");

    // A file made elsewhere appears in the open tabs at once.
    const project=await (await api.get("project")).json();
    const created=await fetch(url.origin+"/api/files/later.tex",{method:"PUT",
        headers:{...headers,"X-Texium-Tree":String(project.generation)},body:"Made elsewhere\n"});
    assert.equal(created.status,200,await created.text());
    await left.locator('#tree button[title="later.tex"]').waitFor({timeout:5000});
    await right.locator('#tree button[title="later.tex"]').waitFor({timeout:5000});
    // So do the settings that the project shares.
    const preferences={...(await (await api.get("project")).json()).preferences,compileMode:"draft"};
    const saved=await fetch(url.origin+"/api/preferences",{method:"PUT",headers,body:JSON.stringify(preferences)});
    assert.equal(saved.status,204);
    for(let i=0;i<50&&await left.inputValue("#compileMode")!=="draft";i++)await sleep(100);
    assert.equal(await left.inputValue("#compileMode"),"draft");
    console.log("New files and shared settings reach open tabs");

    // Without a connection, edits wait. "Try Now" sends them once it is back.
    await right.route("**/api/live/**",route=>route.abort());
    await right.locator(".cm-line",{hasText:"Second line"}).click();await right.keyboard.press("End");
    await right.keyboard.type(" offline");
    await right.getByText("Lost Connection").waitFor({timeout:15000});
    // Waits grow. During a long one, only the button explains a quick return.
    await right.getByText(/Reconnecting in (?:[89]|10) secs\./).waitFor({timeout:40000});
    await right.unroute("**/api/live/**");
    await right.getByRole("button",{name:"Try Now"}).dispatchEvent("click");
    await right.getByText("Lost Connection").waitFor({state:"hidden",timeout:3000});
    await left.locator(".cm-content",{hasText:"Second line offline"}).waitFor({timeout:15000});
    console.log("Lost connection notice and reconnecting passed");

    // A server that stops writes the last edits first. Edits made while it is down
    // stay in the editor and go on after the restart.
    const data=join(cwd,"data"),port=await new Promise<number>(done=>{
        const probe=createServer().listen(0,"127.0.0.1",()=>{const {port}=probe.address() as AddressInfo;probe.close(()=>done(port));});
    });
    const start=async()=>{
        accounts=spawn(resolve(process.env.TEXIUM||"../target/debug/texium"),["server","start","--data",data,"--listen","127.0.0.1:"+port],{stdio:["ignore","pipe","inherit"]});
        let output="";
        await new Promise<void>((done,fail)=>{
            accounts!.on("exit",code=>fail(Error("server exited with "+code)));
            accounts!.stdout!.on("data",chunk=>{output+=chunk;if(output.includes("Server data"))done();});
        });
        accounts.removeAllListeners("exit");
        return output;
    };
    const stop=async()=>{const ended=once(accounts!,"exit");accounts!.kill("SIGTERM");assert.equal((await ended)[0],0);};
    const setup=(await start()).match(/http\S+\/setup#\w+/)![0];
    const page=await browser.newPage();page.setDefaultTimeout(15000);
    await page.goto(setup);
    for(const [name,value] of Object.entries({email:"ada@example.org",name:"Ada",password:"analytical engine",confirm:"analytical engine"}))
        await page.locator("input[name="+name+"]").fill(value);
    await page.locator("button[type=submit]").click();
    await page.click("#newButton");await page.click('[data-template="blank"]');
    await page.fill("#newProjectName","Paper");await page.click('#newProject button[type="submit"]');
    await page.waitForURL(/project=/);await page.locator(".cm-content").waitFor();
    const paper=join(data,"projects",new URL(page.url()).searchParams.get("project")!,"main.tex");
    await page.click(".cm-content");await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("% before ");await page.locator('#state:text-is("Saved")').waitFor();
    await stop();
    assert(readFileSync(paper,"utf8").startsWith("% before "),"the server stopped without writing");
    await page.keyboard.type("while down ");await page.getByText("Lost Connection").waitFor();
    await start();
    await page.locator('#state:text-is("Saved")').waitFor();
    for(let i=0;i<40&&!readFileSync(paper,"utf8").startsWith("% before while down ");i++)await sleep(100);
    assert(readFileSync(paper,"utf8").startsWith("% before while down "),readFileSync(paper,"utf8").slice(0,60));
    assert.equal(await page.getByText("changed on disk").count(),0);
    await page.keyboard.type("and after");await page.locator(".cm-content",{hasText:"% before while down and after"}).waitFor();
    console.log("A server restart loses no edits");

    // Review metadata is persisted before the delayed source write. Killing
    // the process in that interval must restore ranges for the saved source,
    // discard suggestions tied to lost text, and keep new discussions.
    await page.locator('#state:text-is("Saved")').waitFor();
    const address=new URL(page.url());
    const reviewHeaders={Origin:address.origin,"X-Texium-Project":address.searchParams.get("project")!};
    const route=(path:string)=>address.origin+"/api/"+path;
    const flushed=await page.request.post(route("live/write"),{headers:reviewHeaders,data:{}});
    assert.equal(flushed.status(),200);
    const openedReview=await (await page.request.get(route("live/document?path=main.tex"),{headers:reviewHeaders})).json();
    const savedSource=readFileSync(paper,"utf8");
    assert.equal(openedReview.text,savedSource);
    const beforeComments=await page.request.get(route("comments"),{headers:reviewHeaders});
    const note={path:"main.tex",line:1,column:0,quote:"% before",resolved:false,messages:[{author:"Ada",text:"Saved anchor",time:1}]};
    const commentsUrl=(version:number)=>route(`comments?path=main.tex&epoch=${openedReview.epoch}&version=${version}`);
    const initialComment=await page.request.put(commentsUrl(openedReview.version),{headers:{...reviewHeaders,"If-Match":beforeComments.headers().etag},data:[note]});
    assert.equal(initialComment.status(),200);
    const proposed=await page.request.post(route("live/push"),{headers:reviewHeaders,data:{path:"main.tex",epoch:openedReview.epoch,version:openedReview.version,
        updates:[{clientID:"forced-stop",reviewing:true,changes:[[0,"Proposed",""],openedReview.text.length]}]}});
    assert.equal(proposed.status(),200);
    const shifted=await page.request.get(route("comments"),{headers:reviewHeaders});
    const moved=await shifted.json();assert.equal(moved[0].line,2);
    const newNote={...note,quote:"Proposed",messages:[{author:"Ada",text:"Unsaved anchor",time:2}]};
    const savedNote=await page.request.put(commentsUrl(openedReview.version+1),{headers:{...reviewHeaders,"If-Match":shifted.headers().etag},data:[...moved,newNote]});
    assert.equal(savedNote.status(),200);
    const crashed=once(accounts!,"exit");accounts!.kill("SIGKILL");await crashed;
    assert.equal(readFileSync(paper,"utf8"),savedSource,"fixture reached the delayed source write before interruption");
    await start();
    const recovered=await (await page.request.get(route("live/document?path=main.tex"),{headers:reviewHeaders})).json();
    assert.equal(recovered.text,savedSource);assert.deepEqual(recovered.suggestions,[]);
    const recoveredComments=await (await page.request.get(route("comments"),{headers:reviewHeaders})).json();
    assert.equal(recoveredComments[0].line,1);assert.equal(recoveredComments[0].detached,undefined);
    assert.equal(recoveredComments[1].detached,true);assert.equal(recoveredComments[1].messages[0].text,"Unsaved anchor");
    console.log("Forced termination restores the saved review ranges and retains discussions");
}finally{
    await browser?.close();
    server.kill();
    accounts?.kill();
    rmSync(cwd,{recursive:true,force:true});
}
