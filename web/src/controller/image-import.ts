// This worker receives only the user-supplied public address, never a project token.
const types=["image/png","image/jpeg","application/pdf"] as const;
export type ImageType=typeof types[number];
export type ImportResult=Blob|{error:string};

self.onmessage=async ({data}:MessageEvent<string>)=>{
    try{
        const url=new URL(data);
        if(url.protocol!=="https:"||url.username||url.password)throw Error("Use a public HTTPS address.");
        const response=await fetch(url,{credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(15000)});
        const type=types.find(name=>name===response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase());
        if(!response.ok||!response.body||!type)throw Error("Choose a direct link to a PNG, JPEG or PDF.");
        const chunks:BlobPart[]=[];
        let size=0;
        const reader=response.body.getReader();
        for(;;){
            const {done,value}=await reader.read();
            if(done)break;
            size+=value.byteLength;
            if(size>2097152)throw Error("Choose a file up to 2 MiB.");
            chunks.push(value);
        }
        self.postMessage(new Blob(chunks,{type}));
    }catch(error){
        self.postMessage({error:error instanceof TypeError?"The site did not allow this download. Try uploading the file from your computer.":error instanceof Error?error.message:String(error)});
    }
};
