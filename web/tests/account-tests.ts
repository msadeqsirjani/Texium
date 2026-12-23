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
    await ada.click("#newButton");await ada.click('[data-template="git"]');
    await ada.locator("#gitRemote").fill("https://example.org/paper.git");
    const tokenField=ada.getByLabel("GitHub fine-grained access token (optional)");
    assert.equal(await tokenField.getAttribute("type"),"password");
    await tokenField.fill("github_pat_testfixture");
    await ada.locator('#newProject button[type="submit"]').click();
    await ada.getByRole("alert").filter({hasText:"https://github.com/OWNER/REPOSITORY.git"}).waitFor();
    await ada.getByRole("button",{name:"Cancel",exact:true}).click();
    await ada.click("#newButton");await ada.click('[data-template="article"]');
    await ada.fill("#newProjectName","Thesis");await ada.click('#newProject button[type="submit"]');
    await ada.waitForURL(/\/\?project=\w+$/);
    const project=new URL(ada.url()).search;
    await ada.locator(".cm-content",{hasText:"Research notes"}).waitFor();
    await ada.locator(".cm-line",{hasText:"Describe your findings"}).click();await ada.keyboard.press("End");
    await ada.keyboard.type(" Kept on the server.");
    await ada.locator('#state:text-is("Saved")').waitFor();
    await ada.locator('#compile:text-is("Recompile")').waitFor();
    await ada.click("#compile");await ada.locator('#result:text-is("PDF up to date")').waitFor();
    await ada.locator("#pdf canvas").first().waitFor({state:"visible"});
    const successfulPdf=await ada.locator("#download").getAttribute("href");
    assert(successfulPdf?.startsWith("blob:"));
    await ada.locator(".cm-line",{hasText:"Kept on the server."}).click();await ada.keyboard.press("End");
    await ada.keyboard.insertText(" \\undefinedcommand");
    await ada.locator('#state:text-is("Saved")').waitFor();
    await ada.click("#compile");await ada.locator('#result:text-is("Build failed")').waitFor();
    await ada.locator("#previewNotice").waitFor({state:"visible"});
    await ada.locator("#pdf canvas").first().waitFor({state:"visible"});
    assert.equal(await ada.locator("#download").getAttribute("href"),successfulPdf);
    await ada.locator("#output button.logFile",{hasText:"main.tex"}).first().click();
    await ada.locator(".cm-activeLine",{hasText:"\\undefinedcommand"}).waitFor();
    await ada.keyboard.press("ControlOrMeta+z");
    await ada.locator(".cm-content",{hasText:"Kept on the server."}).waitFor();
    await ada.locator(".cm-content",{hasText:"\\undefinedcommand"}).waitFor({state:"hidden"});
    await ada.locator('#state:text-is("Saved")').waitFor();
    await ada.click("#compile");await ada.locator('#result:text-is("PDF up to date")').waitFor();
    await ada.locator("#previewNotice").waitFor({state:"hidden"});
    assert.notEqual(await ada.locator("#download").getAttribute("href"),successfulPdf);
    console.log("Server PDF failure preserves the previous preview and links diagnostics to source");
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
    await bo.getByText(/Your projects use 0 bytes of 1 GB/).waitFor();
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
    // Administrators cannot suspend, demote or delete themselves.
    assert.deepEqual(await ada.locator("tr[data-email='ada@example.org'] button").allTextContents(),["Storage limit"]);
    await ada.locator("tr[data-email='bo@example.org']").getByRole("button",{name:"Suspend"}).click();
    await ada.locator("tr[data-email='bo@example.org']",{hasText:"Suspended"}).waitFor();
    await ada.locator("tr[data-email='bo@example.org']").getByRole("button",{name:"Restore"}).click();
    await ada.locator("tr[data-email='bo@example.org']",{hasText:"Active"}).waitFor();
    // Storage: a default for everyone and one person's own limit.
    await ada.getByLabel("Storage per person (GB)").fill("2");
    await ada.getByRole("button",{name:"Save",exact:true}).first().click();await ada.getByText("Limits saved.").waitFor();
    await ada.locator("tr[data-email='bo@example.org']",{hasText:"of 2 GB"}).waitFor();
    await ada.locator("tr[data-email='bo@example.org']").getByRole("button",{name:"Storage limit"}).click();
    await ada.getByLabel("Storage for bo@example.org (GB)").fill("0.5");
    await ada.locator(".storageEditor").getByRole("button",{name:"Save"}).click();
    await ada.locator("tr[data-email='bo@example.org']",{hasText:"of 512 MB"}).getByText("Own limit").waitFor();
    await ada.locator("tr[data-email='bo@example.org']").getByRole("button",{name:"Storage limit"}).click();
    await ada.locator(".storageEditor").getByRole("button",{name:"Use default"}).click();
    await ada.locator("tr[data-email='bo@example.org']",{hasText:"of 2 GB"}).waitFor();
    assert.equal(await ada.locator("tr[data-email='bo@example.org']").getByText("Own limit").count(),0);
    // Sign-up: closed, then with a link, then open to everyone.
    const hal=await person();
    await hal.goto(origin+"/login");await hal.locator("input[name=email]").waitFor();
    assert.equal(await hal.getByText("Don’t have an account?").count(),0);
    const signUpMode=async(mode:string,label:string)=>{await ada.getByLabel(label).click();await ada.locator(`input[value=${mode}]:checked`).waitFor();};
    await signUpMode("link","With a sign-up link");
    const signUp=await ada.getByRole("textbox",{name:"Sign-up link"}).inputValue();
    assert.match(signUp,/\/register#\w{64}$/);
    await hal.goto(signUp);await heading(hal,"Register");
    await fill(hal,{email:"hal@example.org",name:"Hal",password:"hal's long password",confirm:"hal's long password"});
    await submit(hal);await at(hal,"/");await dashboard(hal);
    await ada.reload();await ada.locator("tr[data-email='hal@example.org']").getByText("Signed up").waitFor();
    await signUpMode("open","Open to everyone");
    const guest=await person();
    await guest.goto(origin+"/login");await guest.getByRole("link",{name:"Register"}).click();
    await heading(guest,"Register");
    await signUpMode("closed","Closed");
    await shot(ada,"admin");
    console.log("Sign-up settings and registration passed");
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

    // Sharing: Ada invites Bo as Viewer, makes him Editor, then removes him.
    await bo.setViewportSize({width:1100,height:860});await bo.emulateMedia({colorScheme:"light"});
    const choose=async(page:Page,label:string,option:string)=>{
        await page.getByRole("combobox",{name:label}).click();await page.getByRole("option",{name:option,exact:true}).click();};
    const endOfLine=async(page:Page,phrase:string)=>{
        await page.locator(".cm-line",{hasText:phrase}).click();
        // A wrapped source line can have several visual Ends. Place the cursor
        // at its logical end so the test remains stable at narrow widths.
        await page.locator(".cm-editor").evaluate(async (element,phrase)=>{
            const view=(await import("/api.js")).EditorView.findFromDOM(element as HTMLElement)!;
            const position=view.state.doc.toString().indexOf(phrase);
            if(position<0)throw Error("Missing source phrase");
            view.dispatch({selection:{anchor:view.state.doc.lineAt(position).to},scrollIntoView:true});
            view.focus();
        },phrase);
    };
    const share=async()=>{await ada.click("[data-action=share]");await ada.locator("#shareProject .projectMember").first().waitFor();};
    await ada.goto(origin+"/"+project);await ada.locator(".cm-content",{hasText:"Research notes"}).waitFor();
    await share();
    await ada.locator("#shareProject .projectMember",{hasText:"ada@example.org"}).getByText("Owner").waitFor();
    await ada.getByText("Link sharing is off").waitFor();
    await ada.fill("#shareEmails","bo@example.org");await choose(ada,"Role of invited people","Viewer");
    await ada.getByRole("button",{name:"Invite",exact:true}).click();
    await ada.getByText("Invite sent.").waitFor();
    const invite=await ada.getByLabel("Invite link for bo@example.org").inputValue();
    assert.match(invite,/\/invite#\w{64}$/);
    await ada.locator(".projectInvite",{hasText:"bo@example.org"}).getByText("Viewer").waitFor();
    await shot(ada,"share");
    await bo.goto(invite);await heading(bo,"Join Project");
    await bo.getByText("Ada Lovelace would like you to join Thesis").waitFor();
    await bo.getByRole("button",{name:"Join Project"}).click();
    await bo.waitForURL(origin+"/"+project);
    // A Viewer reads the project but cannot change it.
    await bo.locator(".cm-content",{hasText:"Kept on the server."}).waitFor();
    assert.equal(await bo.locator(".cm-content").getAttribute("contenteditable"),"false");
    await bo.locator(".reviewModeToggle:disabled",{hasText:"Viewing"}).waitFor();
    assert.equal(await bo.locator("#editor .tools .toolGroup:visible").count(),0);
    assert.equal(await bo.locator("#addSlot button").count(),0);
    await bo.click("[data-action=share]");await bo.getByText("To add more collaborators or turn on link sharing, please ask the project owner").waitFor();
    assert.equal(await bo.locator("#shareProject [role=combobox]").count(),0);
    await bo.keyboard.press("Escape");
    await ada.keyboard.press("Escape");await share();
    await ada.locator(".projectMember",{hasText:"bo@example.org"}).waitFor();
    await choose(ada,"Role of bo@example.org","Reviewer");await ada.getByText("Access updated.").waitFor();
    await bo.locator('html[data-role="reviewer"]').waitFor();await bo.locator(".cm-content[contenteditable=true]").waitFor();
    await bo.locator(".reviewModeToggle:disabled",{hasText:"Reviewing"}).waitFor();
    assert.equal(await bo.locator("#addSlot button").count(),0);
    await ada.keyboard.press("Escape");
    await endOfLine(bo,"Kept on the server.");
    await ada.locator(".cm-content").click();await ada.keyboard.press("ControlOrMeta+Home");
    await Promise.all([bo.keyboard.type(" Reviewer proposal.",{delay:25}),ada.keyboard.type("% Reviewing together\n")]);
    await bo.locator(".cm-content",{hasText:"% Reviewing together"}).waitFor();
    await ada.locator(".cm-trackInsert",{hasText:"Reviewer proposal."}).waitFor();
    await bo.locator('#state:text-is("Saved")').waitFor();
    await bo.click(".rail [data-action=comments]");
    await bo.locator(".reviewChange",{hasText:"Reviewer proposal."}).waitFor();
    assert.equal(await bo.getByTitle("Accept change").count(),0);
    await ada.click(".rail [data-action=comments]");
    const proposal=ada.locator(".reviewChange",{hasText:"Reviewer proposal."});
    await proposal.getByText("Ellas",{exact:true}).waitFor();
    await proposal.getByTitle("Reject change").click();
    await bo.locator(".cm-trackInsert").waitFor({state:"hidden"});
    assert(!(await bo.locator(".cm-content").innerText()).includes("Reviewer proposal."));
    await bo.getByTitle("Close review panel").click();await ada.getByTitle("Close review panel").click();
    await share();
    await choose(ada,"Role of bo@example.org","Editor");await ada.getByText("Access updated.").waitFor();
    console.log("Reviewer suggestions are shared and can only be resolved by an Editor or Owner");
    // Ada and Bo edit the same file at once and see each other's text.
    await bo.locator('html[data-role="editor"]').waitFor();await bo.locator(".cm-content[contenteditable=true]").waitFor();
    await bo.locator(".reviewModeToggle:enabled").waitFor();
    await ada.keyboard.press("Escape");
    await endOfLine(ada,"Kept on the server.");
    await ada.keyboard.type(" Ada was here.");
    await bo.locator(".cm-content",{hasText:"Ada was here."}).waitFor({timeout:5000});
    await endOfLine(bo,"Ada was here.");
    await bo.keyboard.type(" Bo too.");
    await ada.locator(".cm-content",{hasText:"Ada was here. Bo too."}).waitFor({timeout:5000});
    await ada.locator('#state:text-is("Saved")').waitFor();await bo.locator('#state:text-is("Saved")').waitFor();
    // Each sees the other's name on the cursor and in the header, and can go there.
    await ada.locator(".remoteCursor").waitFor();
    const cursor=(await ada.locator(".remoteCursor").boundingBox())!;
    await ada.mouse.move(cursor.x+1,cursor.y+cursor.height/2,{steps:3});
    await ada.locator(".cursorLabel",{hasText:"Ellas"}).waitFor();await shot(ada,"presence");
    assert.equal(await ada.locator("#onlineUsers button").count(),1);
    const circle=(await ada.locator("#onlineUsers .onlineCircle").boundingBox())!;
    assert.deepEqual([circle.width,circle.height],[24,24]);
    await ada.click('#tree button[title="sections/introduction.tex"]');await ada.locator('#filename[title="sections/introduction.tex"]').waitFor();
    await bo.locator('#onlineUsers button[aria-label="Ada Lovelace, in sections/introduction.tex"]').waitFor();
    await bo.locator(".remoteCursor").waitFor({state:"detached"});
    await ada.click('#onlineUsers button[aria-label="Ellas, in main.tex"]');
    await ada.locator('#filename[title="main.tex"]').waitFor();
    await ada.locator(".cm-activeLine",{hasText:"Bo too."}).waitFor();
    await bo.click("[data-action=history]");
    await bo.locator(".revision").first().locator(".revisionUser",{hasText:"Ada Lovelace"}).waitFor();
    await bo.locator(".revision").first().locator(".revisionUser",{hasText:"You"}).waitFor();
    await shot(bo,"history-authors");
    await bo.keyboard.press("Escape");
    await share();
    // Link sharing shows a link for each role.
    await ada.getByRole("button",{name:"Turn on link sharing"}).click();await ada.getByText("Link sharing is on").waitFor();
    assert.match(await ada.locator(".accessToken code").first().textContent()??"",/\/join#\w{64}$/);
    await ada.getByRole("button",{name:"Turn off link sharing"}).click();await ada.getByText("Link sharing is off").waitFor();
    await choose(ada,"Role of bo@example.org","Remove access");
    await ada.locator(".confirmChange").getByRole("button",{name:"Confirm"}).click();await ada.getByText("Access removed.").waitFor();
    assert.equal(await ada.locator(".projectMember",{hasText:"bo@example.org"}).count(),0);
    // Bo's open editor leaves the project by itself.
    await at(bo,"/");await dashboard(bo);
    console.log("Invite, Viewer and Editor roles, link sharing and removal passed");

    // An invite waits on the project list. Leaving works from the trash.
    await ada.fill("#shareEmails","bo@example.org");await ada.getByRole("button",{name:"Invite",exact:true}).click();await ada.getByText("Invite sent.").waitFor();
    await bo.reload();await bo.getByText("Ada Lovelace would like you to join Thesis").waitFor();
    await bo.getByRole("button",{name:"Join Project"}).click();await bo.getByText("You’ve joined Thesis").waitFor();
    await bo.locator(".projectTitle a",{hasText:"Thesis"}).waitFor();
    await bo.click('.views button:text-is("Shared with you")');
    const row=bo.locator("tbody tr",{hasText:"Thesis"});
    await row.locator("[title='Move to trash']").click();await bo.locator("#confirmMove .danger").click();
    await bo.locator("#confirmMove").waitFor({state:"hidden"});
    await bo.click('.views button:text-is("Trash")');
    assert.equal(await bo.locator("tbody tr",{hasText:"Thesis"}).locator("[title='Delete permanently']").count(),0);
    await bo.locator("tbody tr",{hasText:"Thesis"}).locator("[title=Leave]").click();
    await bo.getByText("You are about to leave the following projects:").waitFor();
    await bo.locator("#confirmMove .danger").click();await bo.locator("#confirmMove").waitFor({state:"hidden"});
    assert.equal(await bo.locator("tbody tr",{hasText:"Thesis"}).count(),0);
    await ada.keyboard.press("Escape");await share();
    assert.equal(await ada.locator(".projectMember",{hasText:"bo@example.org"}).count(),0);
    console.log("Invite notice, joining from the project list and leaving passed");

    // Only an owner can permanently delete a project in their Trash. A
    // cancellation leaves it recoverable and the final confirmation deletes it.
    await ada.goto(origin);await dashboard(ada);
    const owned=ada.locator("tbody tr",{hasText:"Thesis"});
    await owned.locator("[title='Move to trash']").click();await ada.locator("#confirmMove .danger").click();
    await ada.locator("#confirmMove").waitFor({state:"hidden"});
    await ada.click('.views button:text-is("Trash")');
    await owned.locator("[title='Delete permanently']").click();
    await ada.getByRole("heading",{name:"Permanently delete projects"}).waitFor();
    await ada.locator("#confirmMove").getByRole("button",{name:"Cancel"}).click();
    await owned.waitFor();
    await owned.locator("[title='Delete permanently']").click();
    await ada.locator("#confirmMove").getByRole("button",{name:"Delete permanently"}).click();
    await ada.locator("#confirmMove").waitFor({state:"hidden"});
    await ada.getByText("No trashed projects").waitFor();
    await ada.reload();await dashboard(ada);
    assert.equal(await ada.locator("tbody tr",{hasText:"Thesis"}).count(),0);
    console.log("Permanent deletion from the owner's Trash passed");
    assert.deepEqual(errors,[]);
} finally {
    await browser?.close();
    server.kill();
    rmSync(temp,{recursive:true,force:true});
}
