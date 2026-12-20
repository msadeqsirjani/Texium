import {createRef} from "react";
import type {JumpOptions} from "./jump";
import type {InsertOptions} from "../editor/insert";
import type {Exports} from "./dialog";
import type {Role} from "../share/api";

export type Panel="writing"|"appearance"|"compiler"|"preview"|"overview"|"shortcuts";
export type Overview={name:string;stats:Record<string,string|number>;facts:Record<string,string>};
// Imperative handles that the editor controller uses to open React dialogs.
export const dialogs=createRef<{
    jump:(options:JumpOptions)=>void;
    insert:(options:InsertOptions)=>void;
    export:(actions:Exports)=>void;
    share:(options:{project:string;name:string;role:Role})=>void;
    settings:(panel:Panel,describe:()=>Overview)=>void;
}>();
