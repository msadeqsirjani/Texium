// The brand and the top bar of the account and administration pages.
import {useEffect,type ReactNode} from "react";
import {request,type User} from "./api";

export function Brand(){
    return <div className="accountBrand"><svg viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="M2 5h28l-4 6H6zM9 13h14l-7 15z"/></svg>Texium</div>;
}

export function Card({title,children}:{title:string;children:ReactNode}){
    useEffect(()=>{document.title=title+" · Texium";},[title]);
    return <main className="accountPage"><Brand/><section className="accountCard"><h1>{title}</h1>{children}</section></main>;
}

export function AccountHeader({user,page,failed}:{user:User;page:"account"|"admin";failed:(message:string)=>void}){
    const logOut=()=>{request("session","DELETE").then(()=>location.replace("/login"),(e:Error)=>failed(e.message));};
    return <header className="accountHeader"><a href="/" className="accountHome"><Brand/></a>
        <a href="/">Projects</a>
        {page==="admin"?<a href="/account">Account settings</a>:user.admin&&<a href="/admin">Manage users</a>}
        <span>{user.name}</span>
        <button className="accountSecondary" onClick={logOut}>Log out</button></header>;
}
