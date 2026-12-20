// Accounts of `texium server`: setup, login, activation, reset and settings in separate browsers.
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
    const shot=async(page:Page,name:string)=>{if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/account-"+name+".png")});};

    const ada=await person();
    await ada.goto(origin);await at(ada,"/setup");await problem(ada,"This link is incomplete");
    await ada.goto(setup);await ada.reload();await ada.locator("input[name=email]").waitFor();
    await fill(ada,{email:"ada@example.org",name:"Ada Lovelace",password:"analytical engine",confirm:"different engine"});
    await submit(ada);await problem(ada,"Passwords do not match.");
    await fill(ada,{password:"ada@example.org",confirm:"ada@example.org"});
    await submit(ada);await problem(ada,"Password cannot contain parts of email address.");await shot(ada,"setup");
    await fill(ada,{password:"analytical engine",confirm:"analytical engine"});await submit(ada);
    await at(ada,"/account");await heading(ada,"Account settings");
    await ada.getByText("Administrator of this server").waitFor();await ada.getByText("No other sessions are active.").waitFor();
    assert.equal(await ada.evaluate(()=>document.cookie+JSON.stringify({...sessionStorage})),"{}","scripts must not see the session");
    await shot(ada,"settings");
    const late=await person();
    await late.goto(setup);await problem(late,"This link has expired or was already used");
    console.log("First-run setup passed");

    const second=await person();
    await second.goto(origin+"/account");await at(second,"/login");
    await fill(second,{email:"ada@example.org",password:"wrong"});await submit(second);
    await problem(second,"Your email or password is incorrect. Please try again.");
    await fill(second,{password:"analytical engine"});await second.keyboard.press("Enter");
    await at(second,"/account");await second.goto(origin+"/login");await at(second,"/account");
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
    await at(bo,"/account");await bo.locator(".accountHeader",{hasText:"Bo Diddley"}).waitFor();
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
    console.log("Activation and account settings passed");

    const reset=command("reset-password","bo@example.org");
    await bo.goto(reset);await heading(bo,"Reset your password");
    await bo.setViewportSize({width:340,height:720});
    assert(await bo.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await fill(bo,{password:"bring it to jerome",confirm:"bring it to jerome"});await submit(bo);await at(bo,"/account");
    await bo.locator(".accountHeader",{hasText:"Ellas"}).waitFor();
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
