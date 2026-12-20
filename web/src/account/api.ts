// Requests of the account pages. The session cookie goes along by itself.
export type User={email:string;name:string;admin:boolean};
export type Link={purpose:"setup"|"activate"|"reset";user:User|null};
export type Visit={created:number;seen:number};

export async function request<T>(path:string,method="GET",data?:unknown):Promise<T>{
    let response:Response;
    try{
        response=await fetch("/api/"+path,{method,headers:method==="GET"?{}:{"Content-Type":"application/json"},
            body:data===undefined?undefined:JSON.stringify(data)});
    }catch{throw Error("Could not reach the server. Check your connection and try again.");}
    // The session ended in the meantime, for example after a password change elsewhere.
    if(response.status===401&&location.pathname==="/account")location.replace("/login");
    if(!response.ok)throw Error(await response.text()||"Something went wrong. Please try again.");
    return response.json() as Promise<T>;
}
