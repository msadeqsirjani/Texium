// Reproducible multi-project collaboration workload with real signed-in users.
// Run explicitly via npm run test:load. This measures latency, not a CI speed gate.
import assert from "node:assert/strict";
import {execFileSync,spawn} from "node:child_process";
import {mkdtempSync,readFileSync,realpathSync,rmSync} from "node:fs";
import {arch,cpus,platform,release,tmpdir,totalmem} from "node:os";
import {join,resolve} from "node:path";
import {once} from "node:events";
import {EditorState} from "@codemirror/state";
import {Connection,liveExtension,openDocument,type Api} from "../src/live/connection.ts";
import {Poller} from "../src/live/poll.ts";
import {connection} from "../src/live/status.ts";

function count(name:string,fallback:number,min:number,max:number){
    const value=Number(process.env[name]??fallback);
    assert(Number.isSafeInteger(value)&&value>=min&&value<=max,`${name} must be between ${min} and ${max}`);
    return value;
}
const projectCount=count("TEXIUM_LOAD_PROJECTS",4,2,12);
const collaboratorCount=count("TEXIUM_LOAD_USERS",4,2,10);
const rounds=count("TEXIUM_LOAD_EDITS",40,5,200);
const temp=realpathSync(mkdtempSync(join(tmpdir(),"Texium-load-")));
const data=join(temp,"data"),binary=resolve(process.env.TEXIUM||"../target/debug/texium");
const server=spawn(binary,["server","start","--data",data,"--listen","127.0.0.1:0"],{stdio:["ignore","pipe","inherit"]});
const clients:{state:EditorState;connection:Connection;poller:Poller;api:Api;offline:boolean;queued:number[];prefix:number;failure?:Error}[]=[];
const projects:{id:string;prefix:string;api:Api;clients:typeof clients}[]=[];
const latencies:number[]=[];
const refusals=new Map<string,number>();
let baselineRss:number|null=null,peakRss:number|null=null,sampler:ReturnType<typeof setInterval>|undefined;
let origin="";
const delay=(ms:number)=>new Promise<void>(done=>setTimeout(done,ms));
let seed=29;
const random=(n:number)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};

class Account{
    private cookie="";
    readonly name:string;
    readonly email:string;
    constructor(index:number){this.name="Collaborator "+index;this.email=`load${index}@example.test`;}
    async request(route:string,method="GET",body?:string,project?:string,tab?:string,signal?:AbortSignal){
        const headers:Record<string,string>={Origin:origin,"Content-Type":"application/json"};
        if(this.cookie)headers.Cookie=this.cookie;
        if(project)headers["X-Texium-Project"]=project;
        if(tab)headers["X-Texium-Client"]=tab;
        const response=await fetch(origin+"/api/"+route,{method,headers,body,signal});
        for(const value of response.headers.getSetCookie())if(/^texium=/.test(value))this.cookie=value.split(";",1)[0];
        return response;
    }
    async call(route:string,method="GET",value?:unknown,project?:string){
        const response=await this.request(route,method,value===undefined?undefined:typeof value==="string"?value:JSON.stringify(value),project);
        assert(response.ok,`${method} ${route}: ${response.status} ${await response.clone().text()}`);
        return response.json();
    }
    api(project:string,tab:string,offline=()=>false):Api{
        const check=()=>{if(offline())throw Error("Simulated connection outage");};
        return {get:async route=>{check();return this.request(route,"GET",undefined,project,tab);},
            post:async(route,body,signal)=>{
                check();const response=await this.request(route,"POST",body,project,tab,signal);
                if(!response.ok){const key=`${route} ${response.status} ${await response.clone().text()}`;refusals.set(key,(refusals.get(key)??0)+1);}
                return response;
            }};
    }
}
function rss(){
    try{const value=Number(execFileSync("ps",["-o","rss=","-p",String(server.pid)],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim());
        return Number.isFinite(value)&&value>0?value*1024:null;}
    catch{return null;}
}
function sample(){const value=rss();if(value!==null)peakRss=Math.max(peakRss??0,value);}
function percentile(values:number[],fraction:number){return +values[Math.min(values.length-1,Math.ceil(values.length*fraction)-1)].toFixed(1);}

function edit(client:typeof clients[number]){
    const doc=client.state.doc;
    const text=doc.toString();
    // Keep a unique project marker intact, and avoid splitting surrogate pairs.
    const safe=(at:number)=>at>0&&at<text.length&&text.charCodeAt(at-1)>=0xd800&&text.charCodeAt(at-1)<=0xdbff?at+1:at;
    const from=safe(client.prefix+random(doc.length-client.prefix+1));
    const to=safe(Math.min(doc.length,from+random(4)));
    let insert=["a","xy","é","😀","\n",""][random(6)];
    if(from===to&&!insert)insert="x";
    client.queued.push(performance.now());
    client.state=client.state.update({changes:{from,to,insert}}).state;
    client.connection.changed();
}
async function converge(){
    for(let attempt=0;attempt<100;attempt++){
        for(const client of clients)if(client.failure)throw client.failure;
        const texts=await Promise.all(projects.map(project=>openDocument(project.api,"main.tex")));
        if(projects.every((project,index)=>project.clients.every(client=>!client.connection.pending&&client.state.doc.toString()===texts[index].text)))return texts.map(t=>t.text);
        await delay(100);
    }
    throw Error("Clients did not converge on their own projects");
}

try{
    let output="";
    await new Promise<void>((done,fail)=>{
        server.on("exit",code=>fail(Error("Test server stopped with "+code)));
        server.stdout.on("data",chunk=>{output+=chunk;if(output.includes("Server data"))done();});
    });
    const setup=new URL(output.match(/http:\/\/127\.0\.0\.1:\d+\/setup#\w+/)![0]);
    origin=setup.origin;
    const accounts=Array.from({length:collaboratorCount},(_,i)=>new Account(i));
    const admin=accounts[0],password="analytical engine for testing";
    await admin.call("setup","POST",{token:setup.hash.slice(1),email:admin.email,name:admin.name,password});
    for(const account of accounts.slice(1)){
        const added=await admin.call("admin/users","POST",{email:account.email,name:account.name});
        const token=new URL(added.link).hash.slice(1);
        await account.call("password","POST",{token,name:account.name,password});
    }
    // All projects have different owners (round-robin) and the other signed-in
    // users are Editors. A real server policy check runs on every request.
    for(let i=0;i<projectCount;i++){
        const owner=accounts[i%accounts.length];
        const {id}=await owner.call(`projects/blank/Load%20paper%20${i}`,"POST","");
        for(const account of accounts.filter(account=>account!==owner)){
            const invite=await owner.call("sharing/invites","POST",{email:account.email,role:"editor"},id);
            await account.call("invite","POST",{token:new URL(invite.link).hash.slice(1),accept:true});
        }
        const api=owner.api(id,`seed-${i}`);
        const opened=await openDocument(api,"main.tex");
        const prefix=`% load project ${i}\n`;
        const seeded=await api.post("live/push",JSON.stringify({path:"main.tex",epoch:opened.epoch,version:opened.version,
            updates:[{clientID:`seed-${i}`,changes:[[0,`% load project ${i}`,""],opened.text.length]}]}));
        assert(seeded.ok);assert((await seeded.json()).ok);
        projects.push({id,prefix,api,clients:[]});
        for(const [j,account] of accounts.entries()){
            const client={state:undefined as unknown as EditorState,connection:undefined as unknown as Connection,poller:undefined as unknown as Poller,
                api:undefined as unknown as Api,offline:false,queued:[] as number[],prefix:prefix.length,failure:undefined as Error|undefined};
            client.api=account.api(id,`project-${i}-tab-${j}`,()=>client.offline);
            const opened=await openDocument(client.api,"main.tex");
            client.state=EditorState.create({doc:opened.text,extensions:liveExtension(opened)});
            client.poller=new Poller(client.api);
            client.connection=new Connection(client.api,client.poller,"main.tex",opened.epoch,{
                state:()=>client.state,
                apply:transaction=>{client.state=transaction.state;},
                reload:()=>{client.failure=Error("Unexpected live document reload during load test");},
                synced:()=>{const now=performance.now();for(const at of client.queued.splice(0))latencies.push(now-at);}
            });
            projects[i].clients.push(client);clients.push(client);
        }
    }
    baselineRss=rss();peakRss=baselineRss;sampler=setInterval(sample,200);
    console.log(`Opened ${clients.length} authenticated editing connections across ${projects.length} projects`);
    const started=performance.now();
    for(let round=0;round<rounds;round++){
        for(const client of clients)edit(client);
        // Bursts overlap on the server instead of only pushing at the end.
        if(round%5===4)await delay(140);
    }
    await Promise.all(clients.map(client=>client.connection.flush(30000)));
    await converge();
    const elapsed=performance.now()-started;
    const steadyLatencies=[...latencies].sort((a,b)=>a-b);
    assert.equal(steadyLatencies.length,projectCount*collaboratorCount*rounds);
    console.log("Steady workload converged; exercising reconnects");

    // One collaborator loses their connection while all the other tabs keep
    // editing. Reconnect and check convergence and persistence again.
    const disconnected=clients[0];disconnected.offline=true;disconnected.poller.refresh();
    for(let i=0;i<10;i++){for(const client of clients)edit(client);await delay(30);}
    await delay(1200);assert(disconnected.connection.pending);
    const reconnectStarted=performance.now();disconnected.offline=false;connection.tryNow();
    await Promise.all(clients.map(client=>client.connection.flush(30000)));
    const texts=await converge(),reconnectMs=performance.now()-reconnectStarted;
    for(const [i,project] of projects.entries()){
        const saved=await project.api.post("live/write","{}");assert(saved.ok);
        assert.equal(readFileSync(join(data,"projects",project.id,"main.tex"),"utf8"),texts[i]);
        assert(texts[i].startsWith(project.prefix),"Project marker changed or leaked across projects");
    }
    sample();
    console.log(JSON.stringify({machine:{platform:platform(),release:release(),arch:arch(),cpu:cpus()[0]?.model,logicalCpus:cpus().length,memoryMiB:Math.round(totalmem()/1048576),node:process.version},
        projectCount,collaboratorsPerProject:collaboratorCount,connections:clients.length,steadyEdits:steadyLatencies.length,elapsedSeconds:+(elapsed/1000).toFixed(2),editsPerSecond:+(steadyLatencies.length/(elapsed/1000)).toFixed(1),
        confirmationLatencyMs:{p50:percentile(steadyLatencies,0.5),p95:percentile(steadyLatencies,0.95),max:+steadyLatencies.at(-1)!.toFixed(1)},
        simulatedOutageEditsPerTab:10,reconnectAndConvergenceMs:+reconnectMs.toFixed(1),serverRssMiB:{baseline:baselineRss===null?null:+(baselineRss/1048576).toFixed(1),peak:peakRss===null?null:+(peakRss/1048576).toFixed(1)},
        verified:"All clients converged on their own server document, including offline edits; every project matched its source on disk."},null,2));
}catch(error){
    console.error("Outstanding edits:",clients.map((client,index)=>({index,queued:client.queued.length,pending:client.connection.pending,failure:client.failure?.message})).filter(client=>client.pending||client.failure));
    console.error("Server refusals:",Object.fromEntries(refusals));
    throw error;
}finally{
    if(sampler)clearInterval(sampler);
    for(const client of clients){client.connection.stop();client.poller.stop();}
    connection.tryNow();
    if(server.exitCode===null){const exited=once(server,"exit");server.kill("SIGTERM");await exited;}
    rmSync(temp,{recursive:true,force:true});
}
