// Data shared by the controller modules, matching the JSON of the local server.
import type {Text} from "@codemirror/state";
import type {EditorOptions, SourceBuffer} from "../editor/source";

export type Project = {
    name: string; files: string[]; folders: string[]; assets: string[]; generation: number;
    version: string; engine: string | null; main: string; runtime: boolean; locked: boolean; git?:boolean;
    preferences: Record<string, string | boolean> | null;
    /** The role of the visitor. Local projects have no role, which means Owner. */
    role?: import("../share/api").Role;
    /** The signed-in person on a server. */
    user?: {id: number; name: string};
};
export type Tree = Pick<Project, "files" | "folders" | "assets" | "generation">;
export type OpenFile = {doc: SourceBuffer; revision: string | null; generation: Text; closed?: boolean;
    /** When the oldest unsaved edit was made. */
    unsavedSince?: number;
    /** The server refused this file, so automatic saving waits for the user. */
    blocked?: boolean;
    /** The connection that shares this file's edits with the server. */
    live?: import("../live/connection").Connection};
export type Files = Map<number, OpenFile>;
export type BuildData = {log: string; engine: string; ms: number; truncated: boolean; sourcePaths?: import("./diagnostics").SourcePaths};
export type ProjectEntry = {
    id: string; name: string;
    meta: {status?: string; tags?: string[]; starred?: boolean; sharedBy?: string; displayName?: string};
};

// Every control in the Settings dialog, read by its id.
export type Settings = EditorOptions & {
    size: string; leading: string; autoSuggest: boolean;
    mainFile: string; engine: string; onOpen: boolean; automatic: boolean; delay: string;
    compileMode: string; stopOnError: boolean; showErrors: boolean;
    sizing: string; paper: string; gap: string;
};

export type Request = (route: string, method?: string, body?: BodyInit, index?: number, buildId?: string, revision?: string | null) => Promise<Response>;

// A request the server refused, with its response for status and header checks.
export class RequestError extends Error {
    constructor(message: string, readonly response: Response) { super(message); }
}
export const responseOf = (error: unknown) => error instanceof RequestError ? error.response : undefined;
export const textOf = (error: unknown) => error instanceof Error ? error.message : String(error);
