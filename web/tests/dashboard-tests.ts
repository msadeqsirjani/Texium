import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,utimesSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {once} from "node:events";
import {chromium,type Browser,type Page} from "playwright-core";

const cwd=mkdtempSync(join(tmpdir(),"Texium-dashboard-"));
const tags=["IN PROGRESS","PUBLISHED","UNDER REVIEW"].map((name,i)=>({name,color:["#e88a32","#34c967","#e6c73d"][i]}));
mkdirSync(join(cwd,".texium"));
writeFileSync(join(cwd,".texium","library.json"),JSON.stringify({name:"Alex Morgan",tags}));
const titles=[
    "Enabling deadline-aware scheduling in intermittently powered devices with adaptive task decomposition",
    "Deformable networks for medical image segmentation",
    "Frequency-aware training for image restoration","A sparse approach to real-time signal processing",
    "Deep learning for energy harvesting sensors at the edge","Poster appendix",
    "A lightweight architecture for low-power inference","Approximate computing with constrained memory",
    "Curriculum vitae","Research statement","Exploring compression in large language models",
    "Learning on streaming data","A survey of distributed systems","Conference abstracts","Sensor calibration","Workshop draft"
];
const checked=[0,2,3,4,5,10,14];
for(const [i,title] of titles.entries()){
    const dir=join(cwd,"Texium Projects","Paper "+i);
    mkdirSync(join(dir,".texium"),{recursive:true});
    const meta:{status:string;starred:boolean;displayName:string;tags:string[];sharedBy?:string}={status:"active",starred:false,displayName:title,tags:checked.includes(i)?[tags[2].name]:[8,13].includes(i)?[tags[1].name]:[]};
    if(i<4)meta.sharedBy="R. Silva";
    writeFileSync(join(dir,".texium","dashboard.json"),JSON.stringify(meta));
    const source=join(dir,"main.tex");
    writeFileSync(source,"\\documentclass{article}\n\\begin{document}\nHello!\n\\end{document}");
    const time=new Date(Date.now()-(i+1)*864000000);
    utimesSync(source,time,time);
    if(i===9){const bib=join(dir,"refs.bib");writeFileSync(bib,"@book{sample, title={Book}}");utimesSync(bib,time,time);}
}
const server=spawn(resolve(process.env.TEXIUM||"../target/debug/texium"),["serve"],{cwd,stdio:["ignore","pipe","ignore"]});
let browser:Browser|undefined;
try{
    const [line]=await once(server.stdout,"data");
    server.stdout.resume();
    browser=await chromium.launch({channel:"chrome",headless:true});
    const page=await browser.newPage({viewport:{width:1728,height:1071}});
    const errors:string[]=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.setDefaultTimeout(6500);
    const click=(s:string)=>page.locator(s).click();
    const visible=(s:string)=>page.locator(s).waitFor();
    const hidden=(s:string)=>page.locator(s).waitFor({state:"hidden"});
    const shot=async (name:string)=>{if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/dashboard-"+name+".png")});};
    await page.goto(line.toString().split(/\s+/)[1]);
    await visible("tbody tr:nth-child(16)");
    for(const i of checked)await click("tbody tr:nth-child("+(i+1)+") input");
    await page.mouse.move(600,40);
    await shot("selection");
    assert(await page.locator("th input").evaluate((e:HTMLInputElement)=>e.indeterminate));
    for(const width of [320,375,590,768,841,1024,1440]){
        await page.setViewportSize({width,height:800});
        if(width===320)await shot("mobile");
        const overflow=await page.evaluate(()=>[...document.querySelectorAll("#projects, .libraryBody,.libraryHeader,.libraryLayout,.libraryTools,.projectTable,.libraryTitle")].filter(el=>el.scrollWidth>el.clientWidth+1||el.getBoundingClientRect().right>innerWidth+1).map(el=>[el.className,el.scrollWidth,el.clientWidth,el.getBoundingClientRect().right]));
        assert.deepEqual(overflow,[],"Overflow at "+width+" "+JSON.stringify(overflow));
    }
    await click('.bulk [title="Clear selection"]');
    for(const name of ["Templates","Help","Account"]){
        await click('[aria-label="'+name+'"]');await visible(".libraryDropdown");
        await page.keyboard.press("Escape");await hidden(".libraryDropdown");
    }
    await click('[aria-label="Templates"]');await click('[data-template="article"]');
    await visible("#projectDialog");await page.keyboard.press("Escape");await hidden("#projectDialog");
    await click('[aria-label="Help"]');await click('.libraryDropdown span:text-is("Dashboard help")');await visible("#dashboardInfo");
    assert(await page.locator("#dashboardInfo").evaluate(el=>el.scrollWidth<=el.clientWidth&&el.scrollHeight<=el.clientHeight),"help dialog overflows");
    await click("#dashboardInfo .dialogClose");await hidden("#dashboardInfo");
    await click('.themes [title="Help"]');await visible("#dashboardInfo");await page.keyboard.press("Escape");await hidden("#dashboardInfo");
    await click('[aria-label="Account"]');await click('.libraryDropdown span:text-is("Edit profile")');
    await page.fill("#newProjectName","Alex Lee");await click("#newProject button[type=submit]");
    await hidden("#projectDialog");await visible('.account span:text-is("Alex Lee")');
    await click("tbody tr:first-child .tagPill button:first-child");
    assert.equal(await page.locator("tbody tr").count(),7);
    await click('.views button:text-is("Uncategorized")');assert.equal(await page.locator("tbody tr").count(),7);
    await click('.views button:text-is("All projects")');
    await click('[title="New tag"]');await page.fill("#newProjectName","Methods");
    await click('[aria-label="Color 4"]');await click("#newProject button[type=submit]");await hidden("#projectDialog");
    await visible('.tagRow button span:text-is("Methods")');
    await click("tbody tr:first-child input");
    await page.locator("tbody tr:nth-child(3) input").click({modifiers:["Shift"]});
    assert.equal(await page.locator("tr.chosen").count(),3);
    const [archive]=await Promise.all([page.waitForEvent("download"),click('[title="Download selected"]')]);
    assert.equal(archive.suggestedFilename(),"Texium projects.zip");
    await click('[aria-label="Tag selected projects"]');
    const mixed='#projectTags [aria-label="UNDER REVIEW"]';
    await visible(mixed);
    assert(await page.locator(mixed).evaluate((input:HTMLInputElement)=>input.indeterminate));
    await click(mixed);assert(await page.isChecked(mixed));
    await click(mixed);assert(!await page.isChecked(mixed));
    await click(mixed);assert(await page.locator(mixed).evaluate((input:HTMLInputElement)=>input.indeterminate));
    await click('#projectTags [aria-label="PUBLISHED"]');
    await page.keyboard.press("Escape");await hidden("#projectTags");
    assert.equal(await page.locator("tr.chosen .tagPill").count(),2);
    await page.setViewportSize({width:320,height:560});
    await page.locator(".libraryBody").evaluate(el=>el.scrollTop=el.scrollHeight);
    const menu=page.locator('[aria-label="Tag selected projects"]');
    assert((await menu.boundingBox())!.y>=0);
    await menu.click();await visible(mixed);
    assert(await page.locator("#projectTags").evaluate(el=>{
        const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;
    }));
    await shot("tags-mobile");
    const distances=await page.locator(".tagList").evaluate(list=>Array.from(list.querySelectorAll("label")).map(row=>{
        const dot=row.querySelector("i")!.getBoundingClientRect(),text=row.querySelector("span")!.getBoundingClientRect();
        return [text.left-dot.right,Math.abs((text.top+text.bottom-dot.top-dot.bottom)/2)];
    }));
    assert(distances.every(([gap,offset])=>gap<=10&&offset<2),JSON.stringify(distances));
    await click('#projectTags [aria-label="Close tag menu"]');
    await page.setViewportSize({width:1440,height:800});
    await page.locator(".libraryBody").evaluate(el=>el.scrollTop=0);
    await menu.click();await visible(mixed);
    await shot("tags");
    await page.fill('#projectTags [aria-label="Search tags"]',"meth");
    await page.keyboard.press("ArrowDown");await page.keyboard.press("Space");
    await page.fill('#projectTags [aria-label="Search tags"]',"progress");
    await page.keyboard.press("Enter");
    await click('#projectTags button:text-is("Apply")');await hidden(".bulk");
    assert.equal(await page.locator('.tagPill button:text-is("IN PROGRESS")').count(),3);
    assert.equal(await page.locator('.tagPill button:text-is("UNDER REVIEW")').count(),7);
    await click('[title="Edit tag Methods"]');await page.fill("#newProjectName","Analysis");
    await click("#newProject button[type=submit]");await hidden("#projectDialog");
    await page.reload();await visible('.tagRow button span:text-is("Analysis")');
    await click('.tagRow button span:text-is("Analysis")');assert.equal(await page.locator("tbody tr").count(),3);
    await click('[title="Edit tag Analysis"]');await click(".deleteTag");await click("#newProject button[type=submit]");await hidden("#projectDialog");
    await hidden('.tagRow button span:text-is("Analysis")');
    await click('.views button:text-is("Shared with you")');assert.equal(await page.locator("tbody tr").count(),4);
    await click('.views button:text-is("Your projects")');assert.equal(await page.locator("tbody tr").count(),12);
    await click("tbody tr:first-child input[type=checkbox]");
    await click('.bulk [aria-label="More"][aria-haspopup]');await click('.bulk [role=menuitem]:has-text("Rename")');await page.fill("#newProjectName","New title");
    await click("#newProject button[type=submit]");await visible('.projectTitle a:text-is("New title")');
    const [pdf]=await Promise.all([page.waitForEvent("download",{timeout:30000}),click('tbody tr:first-child [title="Compile and download PDF"]')]);
    assert.equal(readFileSync(await pdf.path()).subarray(0,4).toString(),"%PDF");
    await click('[title="dark theme"]');await shot("dark");await click('[title="light theme"]');
    await click(".views button:has-text('Library')");await click(".bibLink");await visible('#filename:text-is("refs.bib")');
    assert.deepEqual(errors,[]);
    console.log("Dashboard selection, tags, ownership, bulk ZIP, rename, PDF, theme and bibliography checks passed");
}finally{
    server.kill();
    await browser?.close();
    rmSync(cwd,{recursive:true,force:true});
}
