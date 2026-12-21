import type {SourceEditor} from "../editor/source";
import type {dialogs as panels, Panel} from "../ui/panels";
import {$, all, icon, main} from "./dom";
import type {BuildData, Files, Project, Request, Settings} from "./types";

type Control = HTMLInputElement | HTMLSelectElement;
type Level = "error" | "warning" | "info";
type Build = Partial<BuildData> & {log: string; issues: string[]; pages: number; bytes: number; title: string};
type Options = {
    dialogs: typeof panels; editor: SourceEditor; request: Request; project: Project; files: Files;
    goTo: (index: number, line: number) => Promise<void>;
    apply: (settings: Settings, id: string) => void;
    report: (error: unknown) => void;
    clearCache: () => Promise<void>;
    outputFiles: () => Promise<void>;
};

function element<K extends keyof HTMLElementTagNameMap>(parent: Element, tag: K, text: string, style?: string) {
    const node = document.createElement(tag);
    node.textContent = text;
    if (style) node.className = style;
    parent.append(node);
    return node;
}

export function workspace({dialogs,editor, request, project, files, goTo, apply, report, clearCache, outputFiles}: Options) {
    const prefs = $("preferences");
    // Offer top-level sources as main documents. Keep a saved choice even if it disappeared.
    function mainChoices() {
        const select = $("mainFile");
        const current = select.value || project.main || "main.tex";
        const names = project.files.filter(file => !file.includes("/") && file.endsWith(".tex"));
        if (!names.includes(current)) names.push(current);
        select.replaceChildren(...names.map(name => new Option(name, name)));
        select.value = current;
        select.dispatchEvent(new Event("refresh"));
    }
    mainChoices();
    const controls = (pane: Element) => [...pane.querySelectorAll<Control>("input,select")];
    const inputs = controls(prefs);
    const checkbox = (node: Control): node is HTMLInputElement => node.type === "checkbox";
    const value = (node: Control) => checkbox(node) ? node.checked : node.value;
    const defaults = Object.fromEntries(inputs.map(node => [node.id, value(node)]));
    function load(node: Control, setting: string | boolean) {
        if (checkbox(node)) node.checked = setting === true;
        else {
            node.value = String(setting);
            if (!node.value) node.value = String(defaults[node.id]);
            if (node.tagName==="SELECT") node.dispatchEvent(new Event("refresh"));
        }
    }
    for (const node of inputs) load(node, project.preferences?.[node.id] ?? defaults[node.id]);
    $("engine").options[0].textContent = "Default · " + (project.engine || "Unknown");
    function update(id: string) {
        const settings = Object.fromEntries(inputs.map(node => [node.id, value(node)])) as unknown as Settings;
        const spacing = Number(settings.leading);
        $("delay").disabled = !settings.automatic;
        for (const node of [$("sample"), editor.view.dom]) {
            node.style.fontSize = settings.size + "px";
            node.style.lineHeight = String(spacing);
        }
        editor.configure(settings);
        editor.refresh();
        $("viewer").dataset.paper = settings.paper;
        $("pdf").style.setProperty("--gap", settings.gap + "px");
        apply(settings, id);
        return settings;
    }
    update("initial");
    let saving: Promise<unknown> = Promise.resolve();
    let sequence = 0;
    function changed(id: string) {
        const body = JSON.stringify(update(id));
        const turn = ++sequence;
        $("prefStatus").textContent = "Saving…";
        saving = saving.then(() => request("preferences", "PUT", body)).then(() => {
            if (turn === sequence) $("prefStatus").textContent = "Saved in this project";
        }).catch(error => {
            $("prefStatus").textContent = "Save failed";
            report(error);
        });
    }
    for (const input of inputs) input.onchange = () => changed(input.id);
    const control = (id: string) => inputs.find(node => node.id === id)!;
    const setting = (id: string) => value(control(id));
    function set(id: string, next: string | boolean) {
        if (setting(id) === next) return;
        load(control(id), next);
        changed(id);
    }
    // Someone else changed the settings that the project shares. Show them without saving again.
    function receive(values: Record<string, string | boolean>) {
        for (const id of ["mainFile", "engine", "compileMode", "stopOnError"]) {
            if (id in values && setting(id) !== values[id]) {
                load(control(id), values[id]);
                update(id);
            }
        }
    }
    $("resetPrefs").onclick = () => {
        const panel = prefs.querySelector(".pane:not([hidden])")!;
        for (const input of controls(panel)) load(input, defaults[input.id]);
        changed(panel.id);
    };
    const builds: Build[] = [];
    function overview() {
        const counts: Record<string, number> = {};
        for (const file of project.files) {
            const key = file.split(".").pop()!;
            counts[key] = (counts[key] || 0) + 1;
        }
        const stats = {
            "Source files":project.files.length,"Open tabs":[...files.values()].filter(file=>!file.closed).length,
            "PDF pages":builds.find(b => b.pages)?.pages ?? "—"
        };
        const facts = {
            "Main document":$("mainFile").value || "main.tex",
            "Files":Object.entries(counts).map(([ext,n])=> n+" ."+ext).join(" · "),
            "Engine":$("engine").value || project.engine || "Unknown",
            "Runtime":project.runtime ? "Pinned TeX Live" : "System TeX",
            "Package lock":project.locked ? "Present" : "Absent",
            "Texium":project.version
        };
        return {name:project.name,stats,facts};
    }
    const show = (id: Panel) => {
        mainChoices();
        dialogs.current!.settings(id,overview);
    };

    let level = "all";
    const tabs = all("[data-level]", $("report"));
    // Group log lines the way hosted LaTeX editors do: errors, warnings and typesetting notes.
    const kind = (line: string): Level => /^(?:! |.*\.(?:tex|sty|cls|bib):\d+:)/.test(line) ? "error"
        : /^(?:Over|Under)full /.test(line) ? "info" : "warning";
    function locate(line: string): {path?: string; line: number; title: string} {
        const located = line.match(/^(.+?\.(?:tex|sty|cls|bib)):(\d+):\s*(.*)$/);
        if (located) return {path: located[1].replace(/^\.\//, "").replaceAll("\\", "/"), line: Number(located[2]), title: located[3] || line};
        const input = line.match(/(?:input line |lines? )(\d+)/);
        return {line: input ? Number(input[1]) : 0, title: line.replace(/^! /, "")};
    }
    function display() {
        const entry = builds[0];
        const output = $("output");
        output.replaceChildren();
        $("saveLog").disabled = !entry;
        if (!entry) {
            element(output, "p", "Compile to see the logs.", "logEmpty");
            return;
        }
        const raw = level === "raw";
        for (const tab of tabs) {
            tab.classList.toggle("active", tab.dataset.level === level);
            tab.setAttribute("aria-selected", String(tab.dataset.level === level));
            const count = tab.querySelector(".logCount");
            if (count) {
                const n = entry.issues.filter(line => tab.dataset.level === "all" || kind(line) === tab.dataset.level).length;
                count.textContent = n ? String(n) : "";
            }
        }
        if (raw) {
            const log = entry.log;
            element(output,"pre",log || "No matching log lines");
            return;
        }
        for (const line of entry.issues.filter(line => level === "all" || kind(line) === level)) {
            const severity = kind(line);
            const {path, line: number, title} = locate(line);
            const card = element(output, "article", "", "issue logEntry " + severity);
            const head = element(card, "div", "", "logHead");
            element(head, "strong", title, "logTitle");
            const index = path ? project.files.findIndex(f => path === f || path.endsWith("/"+f.replaceAll("\\","/"))) : -1;
            if (index >= 0) {
                const link = element(head, "button", project.files[index] + ", " + number, "logFile");
                // Hosted editors show a "go to code location" target beside the source position.
                link.prepend(icon("my-location"));
                link.title = "Open " + project.files[index] + " · " + number;
                link.onclick = () => goTo(index, number-1).catch(report);
            } else if (number) {
                element(head, "span", "Line " + number, "logFile");
                card.title = "Reported by TeX without a source path";
            }
            if (title !== line) element(card, "pre", line, "logBody");
        }
        if (!output.childElementCount) element(output, "p", entry.issues.length ? "No matching log entries." : "No errors or warnings. The document compiled cleanly.", "logEmpty");
    }
    let opened = false;
    function logs(open = $("report").hidden) {
        opened = false;
        main.classList.remove("solo","focusMode");
        $("report").hidden = !open;
        if (open) display();
    }
    for (const tab of tabs) tab.onclick = () => { level = tab.dataset.level!; display(); };
    $("closeReport").onclick = () => logs(false);
    $("clearCache").onclick = () => clearCache().catch(report);
    $("outputFiles").onclick = () => outputFiles().catch(report);
    $("saveLog").onclick = () => {
        const a = document.createElement("a");
        a.download = "main.log";
        a.href = URL.createObjectURL(new Blob([builds[0].log]));
        a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    };
    function record(data: BuildData | null, pages: number, bytes: number, failure?: string) {
        const log = data?.log || failure || "";
        const issues = log.split(/\r?\n/).filter(line =>
            /^(?:! |.*\.(?:tex|sty|cls):\d+:|(?:LaTeX|Package|Class|pdfTeX).*Warning|(?:Over|Under)full )/.test(line));
        // A failure without TeX output, such as a missing toolchain, is still an error entry.
        if (failure && !issues.length) issues.push("! " + failure.trim().replace(/\s*\n\s*/g, " — "));
        const time = new Date().toLocaleTimeString();
        builds.unshift({...data, log, issues, pages, bytes, title:time+" · "+(failure?"Failed":"Built")});
        builds.length = Math.min(10,builds.length);
        $("issues").hidden = !issues.length;
        const errors = issues.filter(line => kind(line) === "error").length;
        $("issues").textContent = String(errors || issues.length);
        $("issues").dataset.level = errors ? "error" : "warning";
        $("logsButton").title = issues.length + " log entr" + (issues.length === 1 ? "y" : "ies") + " · Logs and output files";
        if (failure && $("showErrors").checked) {
            level = issues.some(line => kind(line) === "error") ? "error" : "all";
            logs(true);
            opened = true;
        } else if (!failure) {
            // Return to the PDF only when a failed build opened the logs, not when the user did.
            if (opened) $("report").hidden = true;
            opened = false;
            if (!$("report").hidden) display();
        } else if (!$("report").hidden) display();
    }
    // Follow a renamed main document, or fall back to main.tex after deletion.
    function moveMain(item: string, target: string) {
        const select = $("mainFile");
        if (select.value !== item) return;
        project.main = target && !target.includes("/") && target.endsWith(".tex") ? target : "main.tex";
        select.value = "";
        mainChoices();
        changed("mainFile");
    }
    return {show, logs, record, moveMain, setting, set, receive};
}
