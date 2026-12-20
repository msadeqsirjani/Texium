// Who the page acts for. `texium serve` puts a session key in the URL, which
// stays in this tab. `texium server` uses a cookie that scripts cannot read.
export const serverMode=document.documentElement.dataset.mode==="server";
export const accountPage=/^\/(?:login|setup|activate|reset|account|admin|invite|join|register|forgot|confirm)$/.test(location.pathname);

// Account links keep their own one-time token in the same place.
const opened=accountPage||serverMode?"":location.hash.slice(1);
if(opened){
    sessionStorage.setItem("session",opened);
    history.replaceState(null,"",location.pathname+location.search);
}

export function authorization():Record<string,string>{
    const key=serverMode?null:sessionStorage.getItem("session");
    return key?{Authorization:"Bearer "+key}:{};
}

// Explain a refused request. On a server, an ended session leads to the login
// page, which returns to this page afterwards.
export function refused(status:number){
    if(serverMode&&status===401){
        location.assign("/login"+location.search);
        return "Your session has ended. Log in again to continue.";
    }
    if(!serverMode&&status===403)return "Open the private URL printed by texium serve.";
    return undefined;
}
