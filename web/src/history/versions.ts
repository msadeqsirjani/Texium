// The project timeline. Each saved snapshot holds a file from before a save, so
// a version shows the file after that save: the next newer snapshot of the same
// file, or the saved file itself (read as id 0).
export type Entry = {id:number;file:number;path:string};
export type Version = {key:string;file:number;path:string;time?:number;id?:number;after:number;before?:number};

export function versions(timeline:Entry[]):Version[] {
    const list:Version[] = [];
    const newer = new Map<number,number>();
    for (const entry of timeline) {
        list.push({key:entry.file+":"+entry.id, file:entry.file, path:entry.path, time:entry.id, id:entry.id,
            after:newer.get(entry.file) ?? 0, before:entry.id});
        newer.set(entry.file, entry.id);
    }
    // The oldest snapshot of each file is the earliest state the project kept.
    for (const [file, id] of newer) {
        const path = timeline.find(entry => entry.file === file)!.path;
        list.push({key:file+":oldest", file, path, after:id});
    }
    return list;
}

// Another file at the moment of a version: the first snapshot saved after it.
export function stateAt(timeline:Entry[], file:number, time:number) {
    const later = timeline.filter(entry => entry.file === file && entry.id > time).map(entry => entry.id);
    return later.length ? Math.min(...later) : 0;
}
