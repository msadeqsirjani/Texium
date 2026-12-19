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
writeFileSync(join(cwd,"notes.tex"),"\\label{fig:old}\n% \\label{fig:ignored}");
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
    // These checks exercise editor tabs, which start hidden as in hosted editors.
    await page.addInitScript(()=>{if(!localStorage.getItem("texium.view.root"))localStorage.setItem("texium.view.root",JSON.stringify({tabs:true}));});
    page.setDefaultNavigationTimeout(60000);
    page.on("pageerror",e=>{errors.push(e.message);console.log(e.stack);});
    const click=(sel:string)=>page.locator(sel).click();
    const visible=(sel:string)=>page.locator(sel).waitFor({state:"visible"});
    const hidden=(sel:string)=>page.locator(sel).waitFor({state:"hidden"});
    const esc=()=>page.keyboard.press("Escape");
    // Formatting buttons move into the "more" popover when the pane is narrow.
    const tool=async(action:string,option?:string)=>{
        if(await page.locator(".tools [data-action="+action+"]").isHidden())await click("#moreTools");
        await click("[data-action="+action+"]:visible");
        if(option)await page.locator("#popup").getByText(option,{exact:true}).click();
    };
    const save=async()=>{await visible('#state:text-is("Unsaved changes")');await page.keyboard.press("ControlOrMeta+s");};
    const choice=async (label:string,name:string)=>{
        await page.getByRole("combobox",{name:label,exact:true}).click();
        await page.getByRole("option",{name,exact:true}).click();
        await hidden(".choiceList");
    };
    const menu=async (anchor:string,text:string)=>{await click(anchor);await page.locator("#popup").getByText(text,{exact:true}).click();};
    await page.goto(line.toString().split(/\s+/)[1],{waitUntil:"domcontentloaded"});
    await visible(".projectTitle a");
    assert.equal(await page.locator("#editor").count(),0);
    await click(".projectTitle a");
    await page.waitForSelector("#pdf canvas",{timeout:35000});
    await visible("#compile:enabled");
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll("[id]")].map(e=>e.id).filter((id,i,a)=>a.indexOf(id)!==i)),[]);
    await click(".logo");
    await visible(".projectTitle a");
    await page.focus("#newButton");
    await page.keyboard.press("ArrowDown");
    await visible('#projectMenu [data-template="blank"]:focus');
    await page.keyboard.press("End");
    await visible('#projectMenu [data-template="import"]:focus');
    await esc();await visible("#newButton:focus");
    await click("#newButton");await click(".libraryTitle h1");await hidden("#projectMenu");
    await click("#newButton");await click('[data-template="blank"]');
    await visible("#newProjectName:focus");
    await page.fill("#newProjectName","../invalid");
    await click("#newProject button[type=submit]");await visible("#newProject [role=alert]");
    await esc();await visible("#newButton:focus");
    for(const type of ["blank","article","report","import"]){
        for(const close of ["close","escape","cancel"]){
            await click("#newButton");
            await click('[data-template="'+type+'"]');
            await visible("#newProject");
            if(close==="escape")await esc();
            else await click(close==="close"?"#projectDialog .dialogClose":"#newProject footer button[type=button]");
            await hidden("#projectDialog");
        }
    }
    await click("#newButton");
    await click('[data-template="article"]');
    await page.fill("#newProjectName","Conference paper");
    await click('#newProject button[type="submit"]');
    await visible('#projectName:text-is("Conference paper")');
    await page.waitForSelector("#pdf canvas",{timeout:35000});
    await visible('#tree button[title="sections/introduction.tex"]');
    await click("[data-action=share]");
    const [zip]=await Promise.all([page.waitForEvent("download"),click('#details button:text-is("Download project ZIP")')]);
    assert.equal(zip.suggestedFilename(),"Conference paper.zip");
    await click("#info .dialogClose");
    await page.setViewportSize({width:375,height:800});
    await click(".logo");await click("#newButton");await click('[data-template="import"]');
    assert(await page.locator("#projects").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.setInputFiles("#zipFile",{name:"Round trip.zip",mimeType:"application/zip",buffer:readFileSync(await zip.path())});
    assert.equal(await page.inputValue("#newProjectName"),"Round trip");
    assert(await page.locator("#projectDialog").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/upload-mobile.png")});
    await click('#newProject button[type="submit"]');
    await visible('#projectName:text-is("Round trip")');
    await visible('#result:text-is("Ready to compile")');
    await click(".logo");
    await visible('.projectTitle a:text-is("Round trip")');
    for(const width of [320,375,768,841,1024,1440]){
        await page.setViewportSize({width,height:800});
        assert(await page.locator("#projects").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"dashboard overflow "+width);
    }
    const paper='tr:has(a:text-is("Conference paper")) ';
    await click(paper+'[title="Star"]');
    await visible(paper+'[title="Unstar"]');
    const newTag=async()=>{await click('.bulk [aria-haspopup]:has(.msi-label)');await click('.bulk button:has-text("New tag")');};
    await click(paper+"input[type=checkbox]");await newTag();
    await page.fill("#newProjectName","Research");
    await click("#newProject button[type=submit]");
    await hidden("#projectDialog");
    await page.reload();
    await visible(paper+'[title="Unstar"]');
    await visible(paper+'[title="Remove tag Research"]');
    if(process.env.SCREENSHOT) await page.screenshot({path:resolve("../target/projects.png")});
    for(const width of [320,375,841,1440]){
        await page.setViewportSize({width,height:800});
        const all=page.locator('th [aria-label="Select all"]');
        const before=await all.boundingBox();
        await all.click();
        assert.equal((await all.boundingBox())!.y,before!.y);
        assert(await page.locator("#projects").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await click('.bulk [title="Clear selection"]');
    }
    await click('th [aria-label="Select all"]');
    await newTag();
    await click(".tagChoices button");assert.equal(await page.inputValue("#newProjectName"),"Research");
    await esc();await hidden("#projectDialog");
    assert.equal(await page.locator("tbody input:checked").count(),3);
    await click('.bulk [title="Clear selection"]');
    await click('.tagRow button span:text-is("Research")');
    assert.equal(await page.locator("tbody tr").count(),1);
    await click('th [aria-label="Select all"]');
    await click('.bulk [title="Archive"]');
    await click("#confirmMove .dialogClose");
    await visible(paper+"a");
    await click('.bulk [title="Archive"]');
    await click("#confirmMove .danger");
    await hidden(".projectTitle a");
    await click('.views button:text-is("Archived projects")');
    await click(paper+'[title="Move to trash"]');
    await esc();await hidden("#confirmMove");
    await click(paper+'[title="Move to trash"]');
    await click("#confirmMove .danger");
    await hidden(".projectTitle a");
    await click('.views button:text-is("Trash")');
    await click(paper+'[title="Restore"]');
    await hidden(".projectTitle a");
    await click('.views button:text-is("Starred")');
    const [archive]=await Promise.all([page.waitForEvent("download"),click(paper+'[title="Download ZIP"]')]);
    assert.equal(archive.suggestedFilename(),"Conference paper.zip");
    await click('.views button:text-is("All projects")');
    await page.setViewportSize({width:375,height:800});
    await choice("Project view","Starred");
    assert.equal(await page.locator(".projectTitle a").count(),1);
    await choice("Project view","All projects");
    await click(paper+'[title="Copy project"]');
    assert.equal(await page.inputValue("#newProjectName"),"Copy of Conference paper");
    await click("#projectDialog .dialogClose");
    await click(paper+'[title="Copy project"]');
    await page.fill("#newProjectName","Conference paper");
    await click("#newProject button[type=submit]");
    await visible("#newProject [role=alert]");
    await page.fill("#newProjectName","Copy of Conference paper");
    await hidden("#newProject [role=alert]");
    await click("#newProject button[type=submit]");
    await visible('#projectName:text-is("Copy of Conference paper")');
    await visible('#result:text-is("Ready to compile")');
    await click(".logo");
    await visible('.projectTitle a:text-is("Copy of Conference paper")');
    assert.equal(await page.locator("tbody tr").count(),4);
    await page.locator(".projectTitle a").first().evaluate(el=>el.textContent="a".repeat(150));
    for(const width of [320,375,600,841,1440]){
        await page.setViewportSize({width,height:800});
        assert(await page.locator("#projects").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"long title overflow at "+width);
    }
    await page.setViewportSize({width:375,height:800});
    await page.fill('[aria-label="Filter projects"]',"Academic-");
    await click(".projectTitle a");
    await page.waitForSelector("#pdf canvas",{timeout:35000});
    assert.equal(new URL(page.url()).search,"?project=root");
    await visible("#compile:enabled");
    console.log("Template creation, ZIP download, mobile import and project switching passed");
    for (const width of [1440,1152,1024,841,768,375,320]){
        await page.setViewportSize({width,height:800});
        for(const selector of [".tools",".pdfbar","body"]){
            // The formatting toolbar reflows after the resize, so allow it a moment.
            await page.waitForFunction(name=>{const el=document.querySelector(name)!;return el.scrollWidth<=el.clientWidth+1;},selector,{timeout:3000})
                .catch(()=>assert.fail(selector+" overflow at "+width));
        }
        const compile=await page.locator("#compile").evaluate(button=>{
            const text=document.createRange();text.selectNodeContents(button);
            const box=button.getBoundingClientRect(),label=text.getBoundingClientRect();
            return Math.min(label.left-box.left,box.right-label.right);
        });
        assert(compile>=9,"compile label padding at "+width);
        for(const selector of ["#title",".style","#zoom",".group button+button"]){
            const box=await page.locator(selector).boundingBox();
            if(!box)continue;
            const icon=await page.locator(selector+" :is(svg,.caret)").last().boundingBox();
            assert(icon && Math.abs(box.y+box.height/2-icon.y-icon.height/2)<1,selector+" alignment");
        }
        await page.waitForFunction(()=>{
            const pdf=document.getElementById("pdf")!;
            return Math.abs(pdf.clientWidth-32-pdf.querySelector("canvas")!.getBoundingClientRect().width)<2;
        });
        if(width===1440 && process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/editor.png")});
        if(width===1152)assert((await page.locator(".pdfbar").boundingBox())!.height<48,"unnecessary toolbar wrapping");
        if(width===1152 && process.env.SCREENSHOT) await page.screenshot({path:process.env.SCREENSHOT,clip:{x:0,y:0,width,height:175}});
    }
    assert(await page.evaluate(()=>{
        const green=getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
        const sample=document.createElement("span");
        sample.style.backgroundColor=green;
        document.body.append(sample);
        const expected=getComputedStyle(sample).backgroundColor;
        sample.remove();
        return ["#compile","#code"].every(selector=>getComputedStyle(document.querySelector(selector)!).backgroundColor===expected);
    }));
    console.log("Responsive toolbar, PDF sizing, palette and chevrons passed");
    for(const width of [375,1440]){
        await page.setViewportSize({width,height:800});
        for(const [selector,id] of [["#title","overview"],["[data-action=settings]","writing"],["[data-action=help]","shortcuts"]]){
            if(id==="overview")await menu(selector,"Project info");
            else await click(selector);
            await visible("#"+id);
            await click("#done");
            await hidden("#preferences");
        }
        await menu("#title","Project info");
        for(const panel of ["writing","appearance","compiler","preview","shortcuts","overview"]){
            await click("[data-panel="+panel+"]");
            await visible("#"+panel);
            for(const field of await page.locator("#"+panel+" .choiceTrigger:enabled").all()){
                await field.click();
                await visible(".choiceList");
                assert(await page.locator(".choiceList").evaluate(el=>{
                    const r=el.getBoundingClientRect();
                    return r.left>=0&&r.top>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1;
                }));
                if(process.env.SCREENSHOT && width===1440 && await field.getAttribute("data-field")==="leading")
                    await page.screenshot({path:resolve("../target/dropdown.png")});
                await esc();await hidden(".choiceList");await visible("#preferences");
            }
            if(panel==="writing" && width===1440 && process.env.SCREENSHOT)await page.locator("#preferences").screenshot({path:resolve("../target/settings.png")});
            assert(await page.locator("#preferences").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        }
        await esc();await hidden("#preferences");
        if(width<840){
            for(const name of ["Version history","Export"]){
                const panel=name==="Export"?"#info":"#history";
                await menu("[data-action=mobileMenu]",name);
                await click(panel+(name==="Export"?" .dialogClose":" .historyBack"));await hidden(panel);
            }
        }
        await page.keyboard.press("ControlOrMeta+k");
        await visible("#matches button.current");
        await page.keyboard.press("ArrowDown");
        await visible("#matches button:nth-child(2).current");
        await page.fill("#query","nothing-matches-this-1234");
        await visible('#matches p:text-is("No matches")');
        await click("#jump .dialogClose");await hidden("#jump");
        await page.keyboard.press("ControlOrMeta+k");await esc();await hidden("#jump");
        await click("[data-action=projectSearch]");await click("#closeSearch");await hidden("#searchPanel");
        await click("#logsButton");await visible("#report");await click("#raw");
        await visible("#output pre");await click("#diagnostics");await click("#closeReport");await hidden("#report");
        await click("#logsButton");await esc();await hidden("#report");
    }
    console.log("Project, editor, compiler, preview, shortcuts, jump, search and report panels passed");
    for(const name of ["File","Edit","Insert","View","Format","Help"]){
        await click('#menus button:text-is("'+name+'")');await visible("#popup");await esc();await hidden("#popup");
    }
    for(const action of ["history","share"]){
        const anchor="[data-action="+action+"]";
        const panel=action==="share"?"#info":"#history";
        await click(anchor);await click(panel+" .dialogClose");await hidden(panel);
        await click(anchor);await visible(panel);await esc();await hidden(panel);
    }
    await click("[data-action=share]");
    for(const name of ["Download current source","Download PDF"]){
        const [download]=await Promise.all([page.waitForEvent("download"),click('#details button:text-is("'+name+'")')]);
        assert.equal(await download.failure(),null);
    }
    await click("#info .dialogClose");
    await click("[data-action=settings]");await click("[data-panel=appearance]");
    await click('[data-field="leading"]');await page.keyboard.press("End");await page.keyboard.press("Enter");
    await visible('[data-field="leading"]:has-text("Wide")');await visible('#prefStatus:text-is("Saved in this project")');
    await click("#resetPrefs");assert.equal(await page.inputValue("#leading"),"1.6");
    await click("[data-panel=compiler]");await click("#automatic");await visible('[data-field="delay"]:enabled');await click("#resetPrefs");
    await click("[data-panel=preview]");await choice("Page background","Parchment");await visible('#viewer[data-paper=warm]');
    await click("#resetPrefs");await click("#done");
    await click("[data-action=search]");await page.fill("#term","Hello");await visible("#results button");
    await page.fill("#replacement","Welcome");await click("#replaceOne");await click("#closeSearch");
    await click("[data-action=undo]");
    await click("[data-action=redo]");
    await save();await visible("#compile:enabled");await visible('#state:text-is("Saved")');
    assert(readFileSync(join(cwd,"main.tex"),"utf8").includes("Welcome"));
    console.log("Menus, export, settings changes, reset, replace, undo and redo passed");
    const history=()=>click("[data-action=history]");
    const versionAction=async (label:string)=>{
        await click('#history .revision[data-selected=true] [title="More actions"]');
        await click('#history .versionActions button:text-is("'+label+'")');
    };
    await history();
    await visible('#history del.removed:has-text("Hello")');
    await visible('#history ins.added:has-text("Welcome")');
    await visible('.historyDatetime:has-text("Viewing")');await visible('.historyFileInfo:has-text("main.tex")');
    await visible("#restore:disabled");
    await versionAction("Label this version");
    await page.fill(".labelEdit input","First draft");
    await click('.labelEdit button:text-is("Add label")');
    await visible('.revisionPick:has-text("First draft")');
    await click('.revisionPick:has-text("Oldest kept version")');
    await visible('#history .historyDocument:has-text("Hello")');
    const [savedSource]=await Promise.all([page.waitForEvent("download"),versionAction("Download this version")]);
    assert(readFileSync(await savedSource.path(),"utf8").includes("Hello"));
    await click('#history button:text-is("Labels")');
    await visible('.revisionPick:has-text("First draft")');
    assert.equal(await page.locator(".revisionPick").count(),1);
    await click('#history button:text-is("All history")');
    if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/history.png")});
    await click('.revisionPick:has-text("Oldest kept version")');
    await click("#restore");await hidden("#history");
    await visible('#state:text-is("Unsaved changes")');
    assert(readFileSync(join(cwd,"main.tex"),"utf8").includes("Welcome"));
    await history();await visible("#restore:disabled");await visible('#history .versionNote:has-text("Save your edits")');
    await click("#history .dialogClose");await hidden("#history");
    await click("[data-action=undo]");await visible('#state:text-is("Saved")');
    await history();await click('.revisionPick:has-text("Oldest kept version")');await click("#restore");await hidden("#history");
    await save();await visible("#compile:enabled");
    assert(readFileSync(join(cwd,"main.tex"),"utf8").includes("Hello"));
    await history();await visible('#history del.removed:has-text("Welcome")');
    assert.equal(await page.locator(".revisionPick").count(),3);
    await visible('.revisionPick:has-text("First draft")');
    await click('.revisionPick:has-text("Oldest kept version")');
    await visible('#history .versionNote:has-text("matches")');await visible("#restore:disabled");
    await click('.historyFileList button[title="notes.tex"]');
    await visible('.historyFileInfo strong:text-is("notes.tex")');
    await page.setViewportSize({width:375,height:800});
    await choice("History file","main.tex");
    await visible('.revisionPick:has-text("First draft")');
    assert(await page.locator("#history").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await click("#history .historyBack");
    await page.setViewportSize({width:1440,height:800});
    console.log("Source diff, restore, undo, dirty protection and second snapshot passed");
    await click("#toggleTree");await hidden("#tree");
    await click("#toggleTree");await visible("#tree");
    await click("#toggleOutline");await hidden("#outline");
    await click("#toggleOutline");await visible("#outline");
    await page.focus("#title");await page.keyboard.press("ArrowDown");
    await visible("#popup button:first-child:focus");
    await page.keyboard.press("End");await visible("#popup button:last-child:focus");
    await esc();await visible("#title:focus");
    const add=(name:string)=>click('#addSlot [title="'+name+'"]');
    const more=async(file:string,name:string)=>{
        // Only the selected item shows a menu button, so open the menu with a right click.
        await page.locator('#tree :is(summary,.fileRow>button)[title="'+file+'"]').click({button:"right"});
        await page.locator("#popup").getByText(name,{exact:true}).click();
    };
    const submit=async (path?:string)=>{
        if(path)await page.fill("#filePath",path);
        await click("#fileSubmit");await hidden("#fileDialog");
    };
    for(const name of ["New file","New folder","Upload file"]){
        await add(name);await click("#fileDialog .dialogClose");await hidden("#fileDialog");
        await add(name);await esc();await hidden("#fileDialog");
    }
    await add("New folder");await submit("parts");
    await more("parts","New file");await submit("parts/note.tex");
    await visible('#filename[title="parts/note.tex"]');
    const sourceEditor=page.locator("#surface .cm-editor");
    const getText=()=>sourceEditor.evaluate(async (el:HTMLElement)=>{
        const {EditorView}=await import("/api.js");
        return EditorView.findFromDOM(el)!.state.doc.toString();
    });
    async function selectText(text:string,cursor?:number){
        await sourceEditor.evaluate(async (el:HTMLElement,{text,cursor})=>{
            const {EditorView}=await import("/api.js");
            const view=EditorView.findFromDOM(el)!;
            view.dispatch({changes:{from:0,to:view.state.doc.length,insert:text},
                selection:{anchor:cursor??0,head:cursor??text.length}});
        },{text,cursor});
    }
    await selectText("\\section{Methods}\nDetails\n\\section{Results}\nMore",0);
    await click(".cm-foldGutter span:visible >> nth=0");
    await visible(".cm-foldPlaceholder");
    await click(".cm-foldPlaceholder");await hidden(".cm-foldPlaceholder");
    await click("[data-action=settings]");await click("#pairBrackets");await click("#done");
    await selectText("",0);await page.locator(".cm-content").focus();
    await page.keyboard.type("(");assert.equal(await getText(),"()");
    await click("[data-action=settings]");await click("#pairBrackets");await click("#done");
    const listStart="\\begin{enumerate}\n  \\item First";
    await selectText(listStart+"\n\\end{enumerate}",listStart.length);
    await click("#visual");await visible('.tex-marker:text-is("1.")');
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Enter");await page.keyboard.type("Second");
    await visible('.tex-marker:text-is("2.")');
    await page.keyboard.press("Enter");await page.keyboard.press("Enter");
    assert.equal(await getText(),listStart+"\n  \\item Second\n\\end{enumerate}\n");
    await click("#code");
    await selectText("\\begin{quote}\nA line\n\\end{quote}",0);
    await click(".cm-foldGutter span:visible >> nth=0");await visible(".cm-foldPlaceholder");
    await click(".cm-foldPlaceholder");await hidden(".cm-foldPlaceholder");
    console.log("CodeMirror 6 section and environment folding, bracket pairing and Visual list editing passed");
    await selectText("x+1");
    await tool("math","Inline");
    await visible("#equationForm textarea:focus");
    await click('#equationForm [title="Fraction"]');
    assert.equal(await page.inputValue("#equationForm textarea"),"\\frac{x+1}{b}");
    assert.equal(await page.locator("#equationForm textarea").evaluate((el:HTMLTextAreaElement)=>el.value.slice(el.selectionStart,el.selectionEnd)),"x+1");
    await page.fill("#equationForm textarea","\\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}");
    await click('#equationForm button:text-is("Display")');
    await visible(".mathPreview math mfrac");
    if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/equation.png")});
    await click("#equationForm button[type=submit]");await hidden("#equationDialog");
    const formula=await getText();
    assert.equal(formula,"\\[\\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}\\]");
    const article="\\section{Methods}\nFor $x^2$ and \\(y_i\\) we obtain\n"+formula+
        "\n\\[\n\\sum_{i=1}^n i\n\\]\n\\verb|$raw$| \\$5 % $comment$\n\\begin{verbatim}\n$ignored$\n\\end{verbatim}";
    await selectText(article,0);await click("#visual");
    await visible(".tex-equation math mfrac");
    assert.equal(await page.locator(".tex-equation math").count(),4);
    assert.equal(await getText(),article);
    if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/visual-math.png")});
    await page.locator(".tex-equation").first().click();
    await visible("#equationForm textarea");
    assert.equal(await page.inputValue("#equationForm textarea"),"x^2");
    await page.fill("#equationForm textarea","z^3");await click("#equationForm button[type=submit]");
    await hidden("#equationDialog");assert.equal(await getText(),article.replace("$x^2$","$z^3$"));
    await click("[data-action=undo]");assert.equal(await getText(),article);
    await page.locator(".tex-equation").last().click();await visible("#equationForm textarea");
    await esc();await hidden("#equationDialog");assert.equal(await getText(),article);
    await selectText("\\ensuremath{\\unknownmacro{x}}",0);
    await visible(".tex-equation.unrendered");
    await click(".tex-equation");await visible("#equationForm [role=status]");
    await page.setViewportSize({width:375,height:800});
    assert(await page.locator("#equationDialog").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await click("#equationDialog .dialogClose");await hidden("#equationDialog");
    await page.setViewportSize({width:1440,height:800});await click("#code");
    console.log("Math previews, source preservation, edit, undo and unsupported formulas passed");
    await selectText("First line\nSecond line");
    await tool("listMenu","Bulleted list");
    assert.equal(await getText(),"\\begin{itemize}\n  \\item First line\n  \\item Second line\n\\end{itemize}");
    await tool("listMenu","Numbered list");
    assert((await getText()).startsWith("\\begin{enumerate}"));
    await tool("listMenu","Numbered list");
    assert.equal(await getText(),"First line\nSecond line");
    await selectText("Bold");
    await click('[data-action=bold]');
    assert.equal(await getText(),"\\textbf{Bold}");
    await click('[data-action=bold]');
    assert.equal(await getText(),"Bold");
    const nested="\\section{A \\textbf{bold \\emph{word}}} % \\textbf{comment}";
    await selectText(nested);
    await click("#visual");await visible('#visual[aria-pressed="true"]');
    await visible(".cm-content .tex-h1 .tex-strong .tex-italic, .cm-content .tex-italic.tex-strong.tex-h1");
    assert.equal(await getText(),nested);
    await click("#code");await visible('#code[aria-pressed="true"]');assert.equal(await getText(),nested);
    await click('#tabs [aria-label="Close parts/note.tex"]');
    await visible("#message.error");await visible('#filename[title="parts/note.tex"]');
    await click("#closeMessage");
    await selectText("");
    await tool("figureMenu","From project files");
    await visible("#insertForm button[type=submit]:disabled");
    await click("#insertDialog .dialogClose");
    await tool("table");
    await page.getByLabel("Rows",{exact:true}).fill("2");
    await page.getByLabel("Columns",{exact:true}).fill("2");
    await page.getByLabel("Row 1, column 1").fill("Method");
    await page.getByLabel("Row 1, column 2").fill("Accuracy");
    await page.getByLabel("Row 2, column 1").fill("A & B");
    await page.getByLabel("Row 2, column 2").fill("90%");
    await page.getByLabel("Caption (optional)").fill("A & B");
    if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/insert-table.png")});
    await click("#insertForm button[type=submit]");await hidden("#insertDialog");
    assert((await getText()).includes("\\begin{tabular}{|c|c|}"));
    assert((await getText()).includes("\\caption{A \\& B}"));
    const originalTable=await getText();
    assert(originalTable.includes("A \\& B & 90\\%"));
    await click("#visual");await visible(".tex-table");
    assert.equal(await page.locator(".tex-table>span>span").last().textContent(),"90%");
    if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/visual-table.png")});
    await click(".tex-table");
    await page.getByLabel("Row 2, column 2").fill("95%");
    await click("#insertForm .gridCheck input");
    await click("#insertForm button[type=submit]");await hidden("#insertDialog");
    const tableText=await getText();
    assert(tableText.includes("95\\%")&&tableText.includes("\\begin{tabular}{cc}"));
    await click("[data-action=undo]");assert.equal(await getText(),originalTable);
    await click(".tex-table");await visible("#insertForm");
    await page.setViewportSize({width:375,height:800});
    await page.getByLabel("Columns",{exact:true}).fill("10");
    assert(await page.locator("#insertDialog").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await esc();await hidden("#insertDialog");assert.equal(await getText(),originalTable);
    await page.setViewportSize({width:1440,height:800});await click("#code");
    await click("[data-action=redo]");assert.equal(await getText(),tableText);
    await selectText("\\documentclass{article}\n\\begin{document}\n"+tableText+"\n\\end{document}");
    await click('#tabs button[title="main.tex"]');
    const originalMain=await getText();
    await selectText("\\documentclass{article}\n\\begin{document}\n"+formula+"\n"+tableText+"\n\\end{document}");
    await click("#compile");await visible('#result:text-is("PDF up to date")');
    const [figurePDF]=await Promise.all([page.waitForEvent("download"),click("#download")]);
    await add("Upload file");
    await page.setInputFiles("#fileUpload",{name:"plot.pdf",mimeType:"application/pdf",buffer:readFileSync(await figurePDF.path())});
    await submit();
    const png=await page.locator("#pdf canvas").first().screenshot();
    await add("Upload file");
    await page.setInputFiles("#fileUpload",{name:"sample.png",mimeType:"image/png",buffer:png});
    await submit();
    await selectText("");
    await tool("figureMenu","From project files");
    await visible(".figurePreview canvas");
    await choice("Width","50% of line width");
    await page.getByLabel("Caption (optional)").fill("Table preview");
    await click("#insertForm button[type=submit]");await hidden("#insertDialog");
    const figure=await getText();
    assert(figure.includes("\\includegraphics[width=0.5\\linewidth]{plot.pdf}"));
    await click("#visual");await visible(".tex-figure canvas");
    assert.equal(await getText(),figure);
    await click(".tex-figure");await visible(".figurePreview canvas");
    assert.equal(await page.getByLabel("Caption (optional)").inputValue(),"Table preview");
    await choice("Image file","sample.png");await visible(".figurePreview canvas");
    await choice("Width","80% of line width");
    await page.getByLabel("Caption (optional)").fill("A & B");
    if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/edit-figure.png")});
    await click("#insertForm button[type=submit]");await hidden("#insertDialog");
    await visible(".tex-figure canvas");
    assert((await getText()).includes("width=0.8\\linewidth]{sample.png}"));
    assert((await getText()).includes("\\caption{A \\& B}"));
    if(process.env.SCREENSHOT)await page.screenshot({path:resolve("../target/visual-figure.png")});
    await click("[data-action=undo]");assert.equal(await getText(),figure);
    await click("#code");
    await selectText("\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n"+figure+"\n\\end{document}");
    await click("#compile");await visible('#result:text-is("PDF up to date")');
    await more("plot.pdf","Delete");await submit();
    await click("#visual");await visible('.tex-figure:has-text("Preview unavailable")');
    await click(".tex-figure");await visible("#insertForm button[type=submit]:disabled");
    await page.setViewportSize({width:375,height:800});
    assert(await page.locator("#insertDialog").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await click("#insertDialog .dialogClose");await hidden("#insertDialog");
    await page.setViewportSize({width:1440,height:800});await click("#code");
    await more("sample.png","Delete");await submit();
    console.log("PDF and PNG figure previews, editing, undo and missing file handling passed");
    await selectText(originalMain);await save();await visible('#state:text-is("Saved")');
    await click('#tabs button[title="parts/note.tex"]');
    await click('#tabs [aria-label="Close parts/note.tex"]');
    await hidden('#tabs button[title="parts/note.tex"]');
    await click('#tree button[title="parts/note.tex"]');
    assert((await getText()).includes("\\begin{tabular}"));
    await click('[data-action=undo]');
    assert.equal(await getText(),tableText);
    const custom=originalTable.replace("90\\%","\\textbf{90\\%}");
    await selectText(custom,0);await click("#visual");await hidden(".tex-table");
    assert.equal(await getText(),custom);await click("#code");
    console.log("Table editing, escaping, undo, narrow layout and custom LaTeX preservation passed");
    console.log("Formatting, visual nesting, table and figure compilation and tab safety passed");
    await selectText("Test heading",4);
    await menu(".style","Section");
    assert.equal(await getText(),"\\section{Test heading}");
    await menu(".style","Normal text");
    await more("parts/note.tex","Delete");await click("#fileSubmit");await visible("#fileError:not(:empty)");await click("#fileCancel");
    await more("parts/note.tex","Rename or move");await submit("renamed.tex");
    await save();await visible("#compile:enabled");await visible('#state:text-is("Saved")');
    assert.equal(readFileSync(join(cwd,"renamed.tex"),"utf8"),"Test heading");
    await add("Upload file");
    await page.setInputFiles("#fileUpload",{name:"references.bib",mimeType:"text/plain",buffer:Buffer.from("% reference")});
    await submit();assert.equal(readFileSync(join(cwd,"references.bib"),"utf8"),"% reference");
    for(const item of ["references.bib","renamed.tex","parts"]){
        await more(item,"Delete");await submit();assert(!existsSync(join(cwd,item)));
    }
    await click("#compile");await visible("#viewer.building");await visible("#viewer:not(.building)");
    const compare=()=>menu("[data-action=compiler]","Compare with previous PDF");
    await compare();await visible("#review");await click("[data-version=before]");await click("[data-version=after]");
    await click("#closeReview");await hidden("#review");
    await compare();await esc();await hidden("#review");
    const valid=await getText();
    await selectText("\\undefinedcommand");
    await click("#compile");await visible("#report");await visible("#issues");
    await hidden("#message");await page.locator('.logEntry.error .logFile:has-text("main.tex")').first().waitFor();
    await click("#closeReport");await hidden("#report");
    await selectText(valid);
    await click("#compile");await visible('#result:text-is("PDF up to date")');
    console.log("Error dismissal and successful retry passed");
    const input=async (text:string)=>{
        await selectText("",0);await page.locator(".cm-content").focus();
        await page.keyboard.type(text);
    };
    const value=getText;
    const hint=async (name:string)=>{
        await visible('.cm-tooltip-autocomplete li[aria-selected=true] .cm-completionLabel:text-is("'+name+'")');
    };
    await input("\\sec");
    await visible(".cm-tooltip-autocomplete li[aria-selected=true]");
    await page.keyboard.press("Tab");
    assert.equal(await value(),"\\section{}");
    await page.keyboard.type("Hello");
    assert.equal(await value(),"\\section{Hello}");
    await input("\\begin{equa");
    await hint("equation");await page.keyboard.press("Enter");
    assert.equal(await value(),"\\begin{equation}");
    await input("\\cite{brown2025, sm");
    await hint("smith2026");await click(".cm-tooltip-autocomplete li[aria-selected=true]");
    assert.equal(await value(),"\\cite{brown2025, smith2026}");
    await input("\\input{no");await hint("notes.tex");await page.keyboard.press("Tab");
    assert.equal(await value(),"\\input{notes.tex}");
    await input("\\ref{fig:");
    await hint("fig:old");assert.equal(await page.locator(".cm-tooltip-autocomplete li").count(),1);
    await esc();await hidden(".cm-tooltip-autocomplete");
    await page.keyboard.press("Control+Space");await hint("fig:old");await esc();
    await click('#tree button[title="notes.tex"]');
    await visible('#filename:text-is("notes.tex")');
    await selectText("\\label{fig:unsaved}");
    await click('#tree button[title="main.tex"]');
    await input("\\ref{fig:");await hint("fig:unsaved");
    assert.equal(await page.locator(".cm-tooltip-autocomplete li").count(),1);
    await page.keyboard.press("Enter");
    assert.equal(await value(),"\\ref{fig:unsaved}");
    await input("% \\sec");await hidden(".cm-tooltip-autocomplete");
    await click("[data-action=settings]");await click("#autoSuggest");await click("#done");
    await input("\\sec");await hidden(".cm-tooltip-autocomplete");
    await menu('#menus button:text-is("Edit")',"Show suggestions");await visible(".cm-tooltip-autocomplete");
    await esc();await click("[data-action=settings]");await click("#autoSuggest");await click("#done");
    await page.keyboard.press("ControlOrMeta+k");await page.fill("#query","fig:unsaved");await visible("#matches button");
    await page.keyboard.press("Enter");await visible('#filename:text-is("notes.tex")');
    console.log("Command, environment, source, citation and cross-tab reference suggestions passed");
    const empty=mkdtempSync(join(tmpdir(),"texium-empty-"));
    const fresh=spawn(cli,["serve"],{cwd:empty,stdio:["ignore","pipe","ignore"]});
    try {
        const [url]=await once(fresh.stdout,"data");
        const home=await browser.newPage({viewport:{width:380,height:760}});
        home.setDefaultTimeout(15000);
        home.on("pageerror",e=>errors.push(e.message));
        await home.goto(url.toString().split(/\s+/)[1]);
        await home.click("#newButton");
        await home.click('[data-template="report"]');
        await home.fill("#newProjectName","First report");
        await home.click('#newProject button[type="submit"]');
        await home.waitForSelector("#pdf canvas",{timeout:35000});
        assert(existsSync(join(empty,"Texium Projects","First report","main.tex")));
        await home.close();
        console.log("Empty-folder dashboard and report compilation passed");
    } finally {
        fresh.kill();
        rmSync(empty,{recursive:true,force:true});
    }
    assert.deepEqual(errors,[]);
    console.log("File dialogs, dirty move, heading conversion, upload, deletion and revision preview passed");
} catch(e) {
    if(page) console.log(await page.locator("#message,#fileError,dialog[open] h2,.cm-tooltip-autocomplete li[aria-selected=true]").allTextContents().catch(()=>[]));
    throw e;
} finally {
    server.kill();
    await browser?.close();
    rmSync(cwd,{recursive:true,force:true});
}
