const $ = id => document.getElementById(id);
function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#icon-" + name);
    svg.append(use);
    return svg;
}
function element(parent, tag, text, style) {
    const node = document.createElement(tag);
    node.textContent = text;
    if (style) node.className = style;
    parent.append(node);
    return node;
}

export function workspace({dialogs,editor, request, project, files, goTo, apply, report, clearCache, outputFiles}) {
    const main = document.querySelector("main");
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
    const inputs = [...prefs.querySelectorAll("input,select")];
    const value = node => node.type === "checkbox" ? node.checked : node.value;
    const defaults = Object.fromEntries(inputs.map(node => [node.id, value(node)]));
    function load(node, setting) {
        if (node.type === "checkbox") node.checked = setting === true;
        else {
            node.value = setting;
            if (!node.value) node.value = defaults[node.id];
            if (node.tagName==="SELECT") node.dispatchEvent(new Event("refresh"));
        }
    }
    for (const node of inputs) load(node, project.preferences?.[node.id] ?? defaults[node.id]);
    $("engine").options[0].textContent = "Default · " + (project.engine || "Unknown");
    function update(id) {
        const settings = Object.fromEntries(inputs.map(node => [node.id, value(node)]));
        const spacing = Number(settings.leading);
        $("delay").disabled = !settings.automatic;
        for (const node of [$("sample"), editor.view.dom]) {
            node.style.fontSize = settings.size + "px";
            node.style.lineHeight = spacing;
        }
        editor.configure(settings);
        editor.refresh();
        $("viewer").dataset.paper = settings.paper;
        $("pdf").style.setProperty("--gap", settings.gap + "px");
        apply(settings, id);
        return settings;
    }
    update("initial");
    let saving = Promise.resolve();
    let sequence = 0;
    function changed(id) {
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
    $("live").onclick = () => {
        $("automatic").checked = !$("automatic").checked;
        changed("automatic");
    };
    $("resetPrefs").onclick = () => {
        const panel = prefs.querySelector(".pane:not([hidden])").id;
        for (const input of $(panel).querySelectorAll("input,select")) load(input, defaults[input.id]);
        changed(panel);
    };
    const builds = [];
    function overview() {
        const counts = {};
        for (const file of project.files) {
            const key = file.split(".").pop();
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
    const show = id => {
        mainChoices();
        dialogs.current.settings(id,overview);
    };

    let level = "all";
    // Group log lines the way hosted LaTeX editors do: errors, warnings and typesetting notes.
    const kind = line => /^(?:! |.*\.(?:tex|sty|cls|bib):\d+:)/.test(line) ? "error"
        : /^(?:Over|Under)full /.test(line) ? "info" : "warning";
    function locate(line) {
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
        for (const tab of $("report").querySelectorAll("[data-level]")) {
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
    for (const tab of $("report").querySelectorAll("[data-level]")) tab.onclick = () => { level = tab.dataset.level; display(); };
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
    function record(data, pages, bytes, failure) {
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
    function moveMain(item, target) {
        const select = $("mainFile");
        if (select.value !== item) return;
        project.main = target && !target.includes("/") && target.endsWith(".tex") ? target : "main.tex";
        select.value = "";
        mainChoices();
        changed("mainFile");
    }
    return {show, logs, record, moveMain};
}
