// The project timeline. Each saved snapshot holds a file from before a save, so
// a version shows the file after that save: the next newer snapshot of the same
// file, or the saved file itself (read as id 0).
export type Author = {id:number;name:string};
// On a server each entry names who saved the text that its version shows.
export type Entry = {id:number;file:number;path:string;authors?:Author[];oldestAuthors?:Author[]};
export type Version = {key:string;file:number;path:string;time?:number;id?:number;after:number;before?:number;authors?:Author[]};

export function versions(timeline:Entry[]):Version[] {
    const list:Version[] = [];
    const newer = new Map<number,number>();
    for (const entry of timeline) {
        list.push({key:entry.file+":"+entry.id, file:entry.file, path:entry.path, time:entry.id, id:entry.id,
            after:newer.get(entry.file) ?? 0, before:entry.id, authors:entry.authors});
        newer.set(entry.file, entry.id);
    }
    // The oldest snapshot of each file is the earliest state the project kept.
    for (const [file, id] of newer) {
        const oldest = timeline.find(entry => entry.file === file && entry.id === id)!;
        list.push({key:file+":oldest", file, path:oldest.path, after:id, authors:oldest.oldestAuthors});
    }
    return list;
}

// Another file at the moment of a version: the first snapshot saved after it.
export function stateAt(timeline:Entry[], file:number, time:number) {
    const later = timeline.filter(entry => entry.file === file && entry.id > time).map(entry => entry.id);
    return later.length ? Math.min(...later) : 0;
}

// Comparing a range of versions, adapted from Overleaf (compare-items.tsx,
// compare-version-dropdown-content.tsx). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
// Positions count from the newest version, so `to` is never greater than `from`.
export type Range = {from:number;to:number;comparing:boolean};
export type SelectionState = "selected"|"upperSelected"|"lowerSelected"|"withinSelected"|"aboveSelected"|"belowSelected";
export function selectionState({from,to}:Range, index:number):SelectionState {
    if (index === from && index === to) return "selected";
    if (index === to) return "upperSelected";
    if (index === from) return "lowerSelected";
    return index < to ? "aboveSelected" : index > from ? "belowSelected" : "withinSelected";
}

// The snapshots of one file on both sides of a range of versions.
export function viewRange(timeline:Entry[], list:Version[], {from,to,comparing}:Range, file:number) {
    const newer = list[to], older = list[from];
    const after = newer.file === file ? newer.after : stateAt(timeline, file, newer.time ?? -1);
    if (!comparing) return {file, after, before:newer.file === file ? newer.before : undefined};
    const before = older.time !== undefined && older.file === file ? older.before! : stateAt(timeline, file, older.time ?? -1);
    return {file, after, before};
}
