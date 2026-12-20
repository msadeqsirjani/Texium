// `texium server` in separate browsers: setup, login, projects, administration, activation and reset.
import assert from "node:assert/strict";
import {spawn,execFileSync} from "node:child_process";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {chromium,type Browser,type Page} from "playwright-core";

const cli=resolve(process.env.TEXIUM || "../target/debug/texium");
const temp=mkdtempSync(join(tmpdir(),"Accounts-"));
const data=join(temp,"data");
const server=spawn(cli,["server","start","--data",data,"--listen","127.0.0.1:0"],{stdio:["ignore","pipe","inherit"]});
const command=(...args:string[])=>execFileSync(cli,["server",...args,"--data",data],{encoding:"utf8"}).match(/http\S+/)![0];
let browser:Browser|undefined;
const errors:string[]=[];
try {
    let output="";
    const setup=await new Promise<string>((done,fail)=>{
        server.on("exit",code=>fail(Error("server exited with "+code)));
        server.stdout.on("data",chunk=>{output+=chunk;const link=output.match(/(http\S+\/setup#\w+)[\s\S]*Server data/);if(link)done(link[1]);});
    });
    const origin=new URL(setup).origin;
    browser=await chromium.launch({channel:"chrome",headless:true});
    // Each person uses a separate browser, with its own cookies.
    const person=async()=>{
        const page=await (await browser!.newContext({viewport:{width:1100,height:860}})).newPage();
        page.setDefaultTimeout(10000);
        page.on("pageerror",e=>errors.push(e.message));
        page.on("console",m=>{if(/Content Security Policy/.test(m.text()))errors.push(m.text());});
        return page;
    };
    const at=(page:Page,path:string)=>page.waitForURL(origin+path);
    const heading=(page:Page,text:string)=>page.locator("h1",{hasText:text}).waitFor();
    const fill=async(page:Page,values:Record<string,string>)=>{for(const [name,value] of Object.entries(values))await page.locator("input[name="+name+"]").first().fill(value);};
    const submit=(page:Page)=>page.locator("button[type=submit]").first().click();
    const problem=(page:Page,text:string)=>page.locator(".notification-type-error",{hasText:text}).first().waitFor();
    const dashboard=(page:Page)=>page.locator("#newButton").waitFor();
    const settings=async(page:Page)=>{await page.goto(origin+"/account");await heading(page,"Account settings");};
    const shot=async(page:Page,name:string)=>{if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/account-"+name+".png")});};

    const ada=await person();
    await ada.goto(origin);await at(ada,"/setup");await problem(ada,"This link is incomplete");
    await ada.goto(setup);await ada.reload();await ada.locator("input[name=email]").waitFor();
    await fill(ada,{email:"ada@example.org",name:"Ada Lovelace",password:"analytical engine",confirm:"different engine"});
    await submit(ada);await problem(ada,"Passwords do not match.");
    await fill(ada,{password:"ada@example.org",confirm:"ada@example.org"});
    await submit(ada);await problem(ada,"Password cannot contain parts of email address.");await shot(ada,"setup");
    await fill(ada,{password:"analytical engine",confirm:"analytical engine"});await submit(ada);
    await at(ada,"/");await dashboard(ada);
    await ada.getByText("No projects yet").waitFor();
    await settings(ada);
    await ada.getByText("Administrator of this server").waitFor();await ada.getByText("No other sessions are active.").waitFor();
    assert.equal(await ada.evaluate(()=>document.cookie+JSON.stringify({...sessionStorage})),"{}","scripts must not see the session");
    await shot(ada,"settings");
    const late=await person();
    await late.goto(setup);await problem(late,"This link has expired or was already used");
    console.log("First-run setup passed");

    // Projects live on the server. The editor opens them by id.
    await ada.goto(origin);await dashboard(ada);
    await ada.click("#newButton");await ada.click('[data-template="article"]');
    await ada.fill("#newProjectName","Thesis");await ada.click('#newProject button[type="submit"]');
    await ada.waitForURL(/\/\?project=\w+$/);
    const project=new URL(ada.url()).search;
    await ada.locator(".cm-content",{hasText:"Research notes"}).waitFor();
    await ada.locator(".cm-line",{hasText:"Describe your findings"}).click();await ada.keyboard.press("End");
    await ada.keyboard.type(" Kept on the server.");
    await ada.locator('#state:text-is("Saved")').waitFor();
    await ada.click(".logo");await ada.locator(".projectTitle a",{hasText:"Thesis"}).waitFor();
    await ada.getByRole("button",{name:"Account"}).click();await ada.getByText("Account settings",{exact:true}).click();
    await at(ada,"/account");
    console.log("Server projects and editor passed");

    const second=await person();
    // A link to a project survives the login page.
    await second.goto(origin+"/"+project);await at(second,"/login"+project);
    await fill(second,{email:"ada@example.org",password:"wrong"});await submit(second);
    await problem(second,"Your email or password is incorrect. Please try again.");
    await fill(second,{password:"analytical engine"});await second.keyboard.press("Enter");
    await at(second,"/"+project);await second.locator(".cm-content",{hasText:"Kept on the server."}).waitFor();
    await second.goto(origin+"/login");await at(second,"/");
    await ada.reload();await ada.locator("tbody tr").waitFor();assert.equal(await ada.locator("tbody tr").count(),1);
    await ada.getByRole("button",{name:"Clear sessions"}).click();await ada.getByText("Sessions cleared").waitFor();
    // The signed-out browser returns to the login page at its next request.
    await second.reload();await at(second,"/login");
    console.log("Login from a second browser and clearing sessions passed");

    const bo=await person();
    const activate=command("add-user","bo@example.org","--name","Bo");
    await bo.goto(activate);await heading(bo,"Activate your account");
    assert.equal(await bo.inputValue("input[name=email]"),"bo@example.org");
    await fill(bo,{name:"Bo Diddley",password:"who do you love",confirm:"who do you love"});await submit(bo);
    await at(bo,"/");await dashboard(bo);await bo.getByText("No projects yet").waitFor();
    await bo.goto(origin+"/"+project);await at(bo,"/");await dashboard(bo);
    await bo.goto(origin+"/admin");await at(bo,"/");
    await settings(bo);await bo.locator(".accountHeader",{hasText:"Bo Diddley"}).waitFor();
    assert.equal(await bo.getByText("Administrator of this server").count(),0);
    await bo.locator("input[name=name]").fill("Ellas");await submit(bo);
    await bo.getByText("Your name was updated.").waitFor();await bo.locator(".accountHeader",{hasText:"Ellas"}).waitFor();
    const change=bo.locator("form").nth(1);
    await change.locator("[name=current]").fill("guess");await change.locator("[name=password]").fill("road runner 1960");
    await change.locator("[name=confirm]").fill("road runner 1960");await change.locator("button").click();
    await problem(bo,"Your old password is wrong.");
    await change.locator("[name=current]").fill("who do you love");await change.locator("button").click();
    await bo.getByText("Password changed.").waitFor();assert.equal(await change.locator("[name=password]").inputValue(),"");
    await bo.getByRole("button",{name:"Log out"}).click();await at(bo,"/login");
    console.log("Activation, privacy and account settings passed");

    await ada.goto(origin+"/admin");await heading(ada,"Manage users");
    await ada.locator("tr[data-email='bo@example.org']",{hasText:"Active"}).waitFor();
    await fill(ada,{email:"cy@example.org",name:"Cy"});await submit(ada);
    await ada.locator("tr[data-email='cy@example.org']",{hasText:"Not activated"}).waitFor();
    assert.match(await ada.getByLabel("Link for cy@example.org").inputValue(),/\/activate#\w{64}$/);
    assert.equal(await ada.locator("tr[data-email='ada@example.org'] button").count(),0);
    await ada.locator("tr[data-email='bo@example.org']").getByRole("button",{name:"Suspend"}).click();
    await ada.locator("tr[data-email='bo@example.org']",{hasText:"Suspended"}).waitFor();
    await ada.locator("tr[data-email='bo@example.org']").getByRole("button",{name:"Restore"}).click();
    await ada.locator("tr[data-email='bo@example.org']",{hasText:"Active"}).waitFor();
    await shot(ada,"admin");
    console.log("User administration passed");

    const reset=command("reset-password","bo@example.org");
    await bo.goto(reset);await heading(bo,"Reset your password");
    await bo.setViewportSize({width:340,height:720});
    assert(await bo.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await fill(bo,{password:"bring it to jerome",confirm:"bring it to jerome"});await submit(bo);await at(bo,"/");
    await dashboard(bo);await settings(bo);await bo.locator(".accountHeader",{hasText:"Ellas"}).waitFor();
    assert(await bo.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await bo.emulateMedia({colorScheme:"dark"});await shot(bo,"narrow-dark");
    await bo.goto(reset);await bo.reload();await problem(bo,"This link has expired or was already used");
    console.log("Password reset and narrow layout passed");
    assert.deepEqual(errors,[]);
} finally {
    await browser?.close();
    server.kill();
    rmSync(temp,{recursive:true,force:true});
}
