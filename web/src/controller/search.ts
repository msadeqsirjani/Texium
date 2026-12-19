import type {SourceEditor} from "../editor/source";
import {$, main} from "./dom";
import type {Files, Project, Request} from "./types";

type Match = {index: number; line: number; text: string; ch: number; size: number; node: HTMLElement};
type Options = {
    editor: SourceEditor; project: Project; files: Files; request: Request; active: () => number;
    openFile: (index: number) => Promise<true | undefined>; report: (error: unknown) => void;
};

export function search({editor, project, files, request, active, openFile, report}: Options) {
    const panel = $("searchPanel");
    let all = false, selection = -1, serial = 0, timer: number | undefined;
    let matches: Match[] = [];
    const pressed = (id: string) => $(id).getAttribute("aria-pressed") === "true";
    function expression() {
        const term = $("term").value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const boundary = "[\\p{L}\\p{N}_]";
        const pattern = pressed("whole") ? "(?<!"+boundary+")"+term+"(?!"+boundary+")" : term;
        return new RegExp(pattern, pressed("sensitive") ? "gu" : "giu");
    }
    function controls() {
        const empty = !matches.length;
        $("back").disabled = $("forward").disabled = $("replaceOne").disabled = empty;
        $("replaceAll").disabled = empty || all;
        $("replaceAll").hidden = all;
    }
    function close() {
        serial++;
        clearTimeout(timer);
        panel.hidden = true;
        main.classList.remove("searching");
        if (innerWidth <= 840) main.classList.add("closed");
        editor.focus();
    }
    async function select(index: number, focus = false) {
        const turn = serial;
        selection = (index + matches.length) % matches.length;
        const hit = matches[selection];
        if (!hit) return;
        if (active() !== hit.index && !await openFile(hit.index)) return;
        if (turn !== serial) return;
        if (editor.getLine(hit.line) !== hit.text) return refresh();
        const start = {line:hit.line, ch:hit.ch};
        editor.setSelection(start, {...start,ch:hit.ch+hit.size});
        editor.scrollIntoView(start,90);
        $("results").querySelector(".current")?.classList.remove("current");
        hit.node.classList.add("current");
        hit.node.scrollIntoView({block:"nearest"});
        if (focus) editor.focus();
    }
    function add(index: number, line: number, text: string, match: RegExpExecArray) {
        const ch = match.index, size = match[0].length;
        const n = matches.length;
        const node = document.createElement("button");
        node.title = project.files[index]+" · "+(line+1);
        const number = document.createElement("small");
        number.textContent = String(line+1);
        const context = document.createElement("span");
        const mark = document.createElement("mark");
        mark.textContent = match[0];
        context.append(text.slice(Math.max(0,ch-12),ch),mark,text.slice(ch+size,ch+size+45));
        node.append(number,context);
        node.onclick = () => select(n,true).catch(report);
        $("results").append(node);
        matches.push({index,line,text,ch,size,node});
    }
    async function scan(turn: number, selectFirst: boolean) {
        const regex = expression();
        const indices = all ? project.files.keys() : [active()];
        let skipped = 0;
        for (const index of indices) {
            let text: string;
            try {
                text = files.get(index)?.doc.getValue() ?? await (await request("source","GET",undefined,index)).text();
            } catch { skipped++; continue; }
            if (turn !== serial) return;
            const before = matches.length;
            for (const [line,row] of text.split(/\r?\n/).entries()) {
                for (const match of row.matchAll(regex)) {
                    if (before === matches.length && all) {
                        const title = document.createElement("strong");
                        title.textContent = project.files[index];
                        $("results").append(title);
                    }
                    add(index,line,row,match);
                    if (matches.length === 500) break;
                }
                if (matches.length === 500) break;
            }
            if (matches.length === 500) break;
        }
        if (turn !== serial) return;
        $("hits").textContent = matches.length + (matches.length === 500 ? "+" : "") +
            (matches.length === 1 ? " match" : " matches") + (skipped ? " · "+skipped+" skipped" : "");
        controls();
        if (selectFirst && !all && matches.length) await select(0);
    }
    function refresh(selectFirst = true) {
        if (panel.hidden) return;
        const turn = ++serial;
        clearTimeout(timer);
        matches = [];
        selection = -1;
        controls();
        $("results").replaceChildren();
        $("hits").textContent = $("term").value ? "Searching…" : "Enter a search term";
        if ($("term").value) timer = window.setTimeout(()=>scan(turn,selectFirst).catch(report),130);
    }
    function show(projectScope: boolean) {
        all = projectScope;
        main.classList.remove("closed");
        main.classList.add("searching");
        panel.hidden = false;
        $("inFile").classList.toggle("active",!all);
        $("inProject").classList.toggle("active",all);
        $("term").focus();
        $("term").select();
        refresh();
    }
    $("closeSearch").onclick = close;
    $("term").oninput = () => refresh();
    $("inFile").onclick = () => show(false);
    $("inProject").onclick = () => show(true);
    for (const id of ["sensitive","whole"]) $(id).onclick = () => {
        $(id).setAttribute("aria-pressed",String(!pressed(id)));
        refresh();
    };
    $("forward").onclick = () => select(selection+1).catch(report);
    $("back").onclick = () => select(selection<0 ? -1 : selection-1).catch(report);
    panel.onkeydown = event => {
        if (event.key === "Escape") close();
        if (event.key === "Enter" && !event.defaultPrevented && !event.isComposing &&
            (event.target === $("term") || event.target === $("replacement"))) {
            event.preventDefault();
            if (event.target === $("replacement")) $("replaceOne").click();
            else $(event.shiftKey?"back":"forward").click();
        }
    };
    $("replaceOne").onclick = async () => {
        const turn = serial;
        const hit = matches[Math.max(selection,0)];
        if (!hit) return;
        try {
            await select(Math.max(selection,0));
            if (turn !== serial || active() !== hit.index || editor.getLine(hit.line) !== hit.text) return;
            editor.replaceRange($("replacement").value, {line:hit.line,ch:hit.ch}, {line:hit.line,ch:hit.ch+hit.size});
        } catch (error) {report(error);}
    };
    $("replaceAll").onclick = () => {
        if (all || !$("term").value) return;
        const replacement = $("replacement").value;
        const updated = editor.getValue().replace(expression(), () => replacement);
        editor.replaceRange(updated, {line:0,ch:0}, {line:editor.lastLine(),ch:Infinity});
    };
    // A background rescan must leave the user's cursor and selection intact.
    editor.on("changes", () => refresh(false));
    return {show, close, switched:()=>{ if (!all) refresh(); }};
}
