// Who the page acts for. `texium serve` puts a session key in the URL, which
// stays in this tab. `texium server` uses a cookie that scripts cannot read.
export const accountPage=/^\/(?:login|setup|activate|reset|account)$/.test(location.pathname);

// Account links keep their own one-time token in the same place.
const opened=accountPage?"":location.hash.slice(1);
if(opened){
    sessionStorage.setItem("session",opened);
    history.replaceState(null,"",location.pathname+location.search);
}

export function authorization():Record<string,string>{
    const key=sessionStorage.getItem("session");
    return key?{Authorization:"Bearer "+key}:{};
}
