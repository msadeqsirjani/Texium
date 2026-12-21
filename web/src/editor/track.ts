import {Annotation, Facet, StateEffect, StateField, Transaction, type EditorState, type Extension, type Text} from "@codemirror/state";
import {Decoration, EditorView, WidgetType, type DecorationSet} from "@codemirror/view";

// An insertion covers from..to in the document. A deletion sits at one position
// and keeps the removed text, which the editor shows struck through.
export type Tracked = {id: string; kind: "insert" | "delete"; from: number; to: number; text: string; author: string; time: number};
export type Stored = {id: string; path: string; kind: "insert" | "delete"; at: number; text: string; author: string; time: number; context?: string};
type Tracking = {enabled: boolean; author: string};

export const tracking = Facet.define<Tracking, Tracking>({
    combine: values => values.at(-1) ?? {enabled: false, author: "Local author"}
});
export const untracked = Annotation.define<boolean>();
export const setTracked = StateEffect.define<Tracked[]>();
export const resolveTracked = StateEffect.define<string>();

let counter = 0;
const id = () => Date.now().toString(36) + "-" + (counter++).toString(36);

function outsideInserts(from: number, to: number, inserts: Tracked[]) {
    const parts: Array<[number, number]> = [];
    let start = from;
    for (const range of inserts.filter(c => c.to > from && c.from < to).sort((a, b) => a.from - b.from)) {
        if (range.from > start) parts.push([start, range.from]);
        start = Math.max(start, range.to);
    }
    if (start < to) parts.push([start, to]);
    return parts;
}

function merge(list: Tracked[]) {
    const inserts = list.filter(c => c.kind === "insert").sort((a, b) => a.from - b.from);
    const merged: Tracked[] = [];
    for (const range of inserts) {
        const last = merged.at(-1);
        if (last && last.author === range.author && range.from <= last.to) last.to = Math.max(last.to, range.to);
        else merged.push({...range});
    }
    return [...merged, ...list.filter(c => c.kind === "delete")];
}

export const trackedField = StateField.define<Tracked[]>({
    create: () => [],
    update(value, tr) {
        let list = value;
        for (const effect of tr.effects) {
            if (effect.is(setTracked)) list = effect.value;
            if (effect.is(resolveTracked)) list = list.filter(c => c.id !== effect.value);
        }
        if (!tr.docChanged) return list;
        const old = list;
        list = list.map(c => c.kind === "insert"
            ? {...c, from: tr.changes.mapPos(c.from, 1), to: tr.changes.mapPos(c.to, -1)}
            : {...c, from: tr.changes.mapPos(c.from, -1), to: tr.changes.mapPos(c.from, -1)})
            .filter(c => c.kind === "delete" || c.to > c.from);
        const {enabled, author} = tr.startState.facet(tracking);
        // Edits from other people arrive as remote transactions and are not ours to track.
        if (!enabled || tr.annotation(untracked) || tr.annotation(Transaction.remote)) return list;
        const inserts = old.filter(c => c.kind === "insert");
        const time = Date.now();
        tr.changes.iterChanges((fromA, toA, fromB, toB) => {
            if (toA > fromA) {
                const text = outsideInserts(fromA, toA, inserts).map(([a, b]) => tr.startState.doc.sliceString(a, b)).join("");
                if (text) {
                    // Extend a neighbouring deletion by the same author, as repeated Backspace or Delete does.
                    const before = old.find(c => c.kind === "delete" && c.author === author && c.from === toA);
                    const after = old.find(c => c.kind === "delete" && c.author === author && c.from === fromA);
                    const joined = before ?? after;
                    if (joined) {
                        list = list.map(c => c.id === joined.id ? {...c, from: fromB, to: fromB,
                            text: before ? text + c.text : c.text + text, time} : c);
                    } else list.push({id: id(), kind: "delete", from: fromB, to: fromB, text, author, time});
                }
            }
            if (toB > fromB) list.push({id: id(), kind: "insert", from: fromB, to: toB, text: "", author, time});
        });
        return merge(list);
    },
    provide: field => EditorView.decorations.from(field, list => decorations(list))
});

class Deleted extends WidgetType {
    constructor(readonly text: string) { super(); }
    eq(other: Deleted) { return other.text === this.text; }
    toDOM() {
        const node = document.createElement("del");
        node.className = "cm-trackDelete";
        node.textContent = this.text;
        return node;
    }
    ignoreEvent() { return false; }
}

function decorations(list: Tracked[]): DecorationSet {
    const ranges = list.map(c => c.kind === "insert"
        ? Decoration.mark({class: "cm-trackInsert"}).range(c.from, c.to)
        : Decoration.widget({widget: new Deleted(c.text), side: -1}).range(c.from));
    return Decoration.set(ranges, true);
}

export const trackChanges: Extension = [trackedField];

export function trackedChanges(state: EditorState) {
    const list = state.field(trackedField, false) ?? [];
    return list.map(c => c.kind === "insert" ? {...c, text: state.sliceDoc(c.from, c.to)} : c);
}

export function accept(view: EditorView, change: Tracked) {
    view.dispatch({effects: resolveTracked.of(change.id)});
}

export function reject(view: EditorView, change: Tracked) {
    view.dispatch({
        changes: change.kind === "insert" ? {from: change.from, to: change.to} : {from: change.from, insert: change.text},
        effects: resolveTracked.of(change.id),
        annotations: [untracked.of(true)]
    });
}

// Store offsets with the inserted text and the text before a deletion, so a
// later load can find them again if the file changed outside the editor.
export function store(state: EditorState, path: string): Stored[] {
    return trackedChanges(state).map(c => ({
        id: c.id, path, kind: c.kind, at: c.from, text: c.text, author: c.author, time: c.time,
        ...(c.kind === "delete" ? {context: state.sliceDoc(Math.max(0, c.from - 40), c.from)} : {})
    })).filter(c => c.text);
}

export function restore(doc: Text, stored: Stored[]): Tracked[] {
    const source = doc.toString();
    const found: Tracked[] = [];
    for (const item of stored) {
        let at = Math.min(item.at, doc.length);
        if (item.kind === "insert" && source.slice(at, at + item.text.length) !== item.text) {
            const next = source.indexOf(item.text, Math.max(0, at - 2000));
            if (next < 0) continue;
            at = next;
        } else if (item.kind === "delete" && item.context && !source.slice(0, at).endsWith(item.context)) {
            const next = source.indexOf(item.context);
            if (next < 0) continue;
            at = next + item.context.length;
        }
        found.push({id: item.id, kind: item.kind, from: at, to: item.kind === "insert" ? at + item.text.length : at,
            text: item.kind === "insert" ? "" : item.text, author: item.author, time: item.time});
    }
    return found;
}
