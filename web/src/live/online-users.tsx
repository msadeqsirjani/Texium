// Who else has the project open. Adapted from Overleaf (online-users-widget.tsx).
// Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import {isDark} from "../ui/user-color";

export type OnlineUser={id:number;name:string;path:string;color:string;go:()=>void};

// Keep in step with the z-index rules of .onlineUser in editor.css.
const MAX_CIRCLES=5;

function firstCharacter(text:string){
    for(const {segment} of new Intl.Segmenter(undefined,{granularity:"grapheme"}).segment(text))return segment;
    return "";
}

function Circle({user}:{user:OnlineUser}){
    return <span className={"onlineCircle"+(isDark(user.color)?" light":"")} style={{backgroundColor:user.color}}>{firstCharacter(user.name)}</span>;
}

export function OnlineUsers({users,more}:{users:OnlineUser[];more:(anchor:HTMLElement,users:OnlineUser[])=>void}){
    // Never "+1": that place fits the person just as well.
    const shown=users.length>MAX_CIRCLES?users.slice(0,MAX_CIRCLES-1):users,rest=users.slice(shown.length);
    return <>{shown.map(user=><button key={user.id} type="button" className="onlineUser" title={user.name+" · "+user.path}
            aria-label={user.name+", in "+user.path} onClick={user.go}><Circle user={user}/></button>)}
        {rest.length>0&&<button type="button" className="onlineUser" title={rest.length+" more"} aria-haspopup="menu"
            onClick={event=>more(event.currentTarget,rest)}><span className="onlineCircle">+{rest.length}</span></button>}</>;
}
