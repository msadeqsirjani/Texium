// Adapted from Overleaf (notification.tsx). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import type {ReactNode} from "react";
import {ErrorIcon,Info,SuccessIcon,WarningIcon} from "./icons";

const icons={info:Info,success:SuccessIcon,warning:WarningIcon,error:ErrorIcon};
export function Notification({type="info",content}:{type?:keyof typeof icons;content:ReactNode}){
    const Icon=icons[type];
    return <div className={"notification notification-type-"+type} aria-live="off" role="alert">
        <div className="notification-icon"><Icon/></div>
        <div className="notification-content">{content}</div>
    </div>;
}
