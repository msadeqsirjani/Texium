// Email on `texium server`: confirmation, password reset and invites, through a fake SMTP server.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync,rmSync} from "node:fs";
import {createServer,type AddressInfo} from "node:net";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {chromium,type Browser,type Page} from "playwright-core";

// Keep every message the server sends, by recipient.
const mails:{to:string;text:string}[]=[];
const smtp=createServer(socket=>{
    let data="",reading=false,to="";
    const say=(line:string)=>socket.write(line+"\r\n");
    say("220 fake ESMTP");
    socket.on("data",chunk=>{
        for(const line of chunk.toString().split(/(?<=\r\n)/)){
            if(reading){
                if(line===".\r\n"){reading=false;mails.push({to,text:data});data="";say("250 Queued");}
                else data+=line;
                continue;
            }
            const verb=line.slice(0,4).toUpperCase();
            if(verb==="EHLO"||verb==="HELO"){say("250-fake");say("250 SIZE 10000000");}
            else if(verb==="RCPT"){to=line.split("<")[1].split(">")[0];say("250 OK");}
            else if(verb==="DATA"){reading=true;say("354 Go ahead");}
            else if(verb==="QUIT"){say("221 Bye");socket.end();}
            else say("250 OK");
        }
    });
});
await new Promise<void>(done=>smtp.listen(0,"127.0.0.1",done));
const port=(smtp.address() as AddressInfo).port;
const mailTo=async(address:string,count=1)=>{
    for(let i=0;i<200;i++){
        const found=mails.filter(mail=>mail.to===address);
        if(found.length>=count)return found[count-1].text;
        await new Promise(done=>setTimeout(done,50));
    }
    throw Error("No email to "+address);
};
const linkIn=(text:string,page:string)=>text.match(new RegExp("http\\S+/"+page+"#\\w{64}"))![0];

const cli=resolve(process.env.TEXIUM||"../target/debug/texium");
const temp=mkdtempSync(join(tmpdir(),"Mail-"));
const server=spawn(cli,["server","start","--data",join(temp,"data"),"--listen","127.0.0.1:0",
    "--smtp","smtp://127.0.0.1:"+port,"--mail-from","Texium <tex@example.org>"],{stdio:["ignore","pipe","inherit"]});
let browser:Browser|undefined;
try{
    let output="";
    const setup=await new Promise<string>((done,fail)=>{
        server.on("exit",code=>fail(Error("server exited with "+code)));
        server.stdout.on("data",chunk=>{output+=chunk;const link=output.match(/(http\S+\/setup#\w+)[\s\S]*Server data/);if(link)done(link[1]);});
    });
    assert.match(output,/Email goes through smtp:\/\/127\.0\.0\.1/);
    const origin=new URL(setup).origin;
    browser=await chromium.launch({channel:"chrome",headless:true});
    const person=async()=>{
        const page=await (await browser!.newContext({viewport:{width:1100,height:860}})).newPage();
        page.setDefaultTimeout(10000);
        return page;
    };
    const fill=async(page:Page,values:Record<string,string>)=>{for(const [name,value] of Object.entries(values))await page.locator("input[name="+name+"]").first().fill(value);};
    const submit=(page:Page)=>page.locator("button[type=submit]").first().click();
    const at=(page:Page,path:string)=>page.waitForURL(origin+path);

    const ada=await person();
    await ada.goto(setup);await ada.reload();
    await fill(ada,{email:"ada@example.org",name:"Ada",password:"analytical engine",confirm:"analytical engine"});
    await submit(ada);await at(ada,"/");
    // The administrator adds someone. The activation link arrives by email, not on the page.
    await ada.goto(origin+"/admin");
    await fill(ada,{email:"bo@example.org",name:"Bo"});await ada.getByRole("button",{name:"Add user"}).click();
    await ada.getByText("We emailed the link to bo@example.org.").waitFor();
    assert.equal(await ada.getByLabel("Link for bo@example.org").count(),0);
    assert.match(await mailTo("bo@example.org"),/Subject: Your Texium account/);
    await ada.getByLabel("With a sign-up link").click();
    const signUp=await ada.getByRole("textbox",{name:"Sign-up link"}).inputValue();
    console.log("Activation email passed");

    // Someone who signs up confirms their address from the project list.
    const cy=await person();
    await cy.goto(signUp);await fill(cy,{email:"cy@example.org",name:"Cy",password:"cy's long password",confirm:"cy's long password"});
    await submit(cy);await at(cy,"/");
    await cy.getByText("Please confirm your email cy@example.org").waitFor();
    await mailTo("cy@example.org");
    await cy.getByRole("button",{name:"Resend confirmation email"}).click();await cy.getByText("Email sent.").waitFor();
    await cy.goto(linkIn(await mailTo("cy@example.org",2),"confirm"));
    await cy.getByText("Thank you. cy@example.org is confirmed.").waitFor();
    await cy.getByRole("link",{name:"Go to your projects"}).click();await at(cy,"/");await cy.locator("#newButton").waitFor();
    assert.equal(await cy.getByText("Please confirm your email").count(),0);
    console.log("Confirmation email passed");

    // A forgotten password resets through an emailed link.
    const guest=await person();
    await guest.goto(origin+"/login");await guest.getByRole("link",{name:"Forgot your password?"}).click();
    await at(guest,"/forgot");await fill(guest,{email:"cy@example.org"});await submit(guest);
    await guest.getByText("Check your email.").waitFor();
    await guest.goto(linkIn(await mailTo("cy@example.org",3),"reset"));await guest.reload();
    await fill(guest,{password:"cy's new password",confirm:"cy's new password"});await submit(guest);await at(guest,"/");
    console.log("Password reset email passed");

    // Invites arrive by email, so the share dialog shows no link to copy.
    await ada.goto(origin);await ada.click("#newButton");await ada.click('[data-template="blank"]');
    await ada.fill("#newProjectName","Notes");await ada.click('#newProject button[type="submit"]');
    await ada.waitForURL(/\?project=/);await ada.locator(".cm-content").waitFor();
    await ada.click("[data-action=share]");await ada.fill("#shareEmails","cy@example.org");
    await ada.getByRole("button",{name:"Invite",exact:true}).click();await ada.getByText("Invite sent.").waitFor();
    assert.equal(await ada.getByLabel("Invite link for cy@example.org").count(),0);
    assert.match(await mailTo("cy@example.org",4),/Subject: Notes - shared by Ada/);
    // The reset ended Cy's other sessions, so the browser that reset the password checks.
    await guest.reload();await guest.getByText("Ada would like you to join Notes").waitFor();
    console.log("Invite email passed");
}finally{
    await browser?.close();
    server.kill();
    smtp.close();
    rmSync(temp,{recursive:true,force:true});
}
