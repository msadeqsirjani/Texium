"use strict";
const byId = id => document.getElementById(id);
const source = byId("source"), save = byId("save"), compile = byId("compile");
const key = location.hash.slice(1) || sessionStorage.getItem("session");
if (key) sessionStorage.setItem("session", key);
history.replaceState(null, "", "/");
let revision, saved, preview, busy = false;

function message(text, error = false) {
    byId("message").textContent = text;
    byId("message").classList.toggle("error", error);
}

async function request(path, method = "GET", body) {
    const headers = { Authorization: "Bearer " + key };
    if (revision) headers["If-Match"] = revision;
    const response = await fetch("/api/" + path, { method, headers, body });
    if (response.status === 403 && method === "GET")
        throw Error("Open the private URL printed by texium serve.");
    if (response.status === 413) throw Error("Source exceeds the 2 MiB editor limit.");
    if (!response.ok) throw Error(await response.text() || response.statusText);
    return response;
}

function position() {
    const prefix = source.value.slice(0, source.selectionStart);
    byId("position").textContent = "Ln " + prefix.split("\n").length +
        "   Col " + (prefix.length - prefix.lastIndexOf("\n"));
}

function refresh() {
    const dirty = saved !== source.value;
    save.disabled = busy || !dirty;
    compile.disabled = busy;
    byId("engine").disabled = busy;
    byId("state").textContent = dirty ? "Unsaved changes" : "Saved";
    position();
    const count = source.value.split("\n").length;
    const first = Math.floor(source.scrollTop / 25);
    const visible = Math.min(count - first, Math.ceil(source.clientHeight / 25) + 1);
    byId("numbers").textContent = Array.from({length: visible}, (_, i) => first + i + 1).join("\n");
    byId("numbers").style.top = -(source.scrollTop % 25) + "px";
}

async function run(build) {
    if (busy || !revision) return;
    busy = true;
    refresh();
    const snapshot = source.value;
    try {
        if (snapshot !== saved) {
            message("Saving…");
            revision = (await request("source", "PUT", snapshot)).headers.get("etag");
            saved = snapshot;
            message("Saved main.tex");
        }
        if (build) {
            message("Compiling main.tex…");
            const response = await request("build", "POST", byId("engine").value);
            const previous = preview;
            preview = URL.createObjectURL(await response.blob());
            byId("pdf").src = preview + "#toolbar=0&navpanes=0&view=FitH";
            byId("download").href = preview;
            byId("pdf").hidden = byId("download").hidden = false;
            byId("empty").hidden = true;
            if (previous) URL.revokeObjectURL(previous);
            message("PDF ready");
        }
    } catch (error) {
        message(error.message, true);
    } finally {
        busy = false;
        refresh();
    }
}

save.onclick = () => run(false);
compile.onclick = () => run(true);
source.oninput = source.onscroll = window.onresize = () => { if (revision) refresh(); };
source.onselectionchange = position;
window.addEventListener("beforeunload", event => {
    if (revision && saved !== source.value) {
        event.preventDefault();
        event.returnValue = true;
    }
});
window.onkeydown = event => {
    if ((event.metaKey || event.ctrlKey) && ["s", "Enter"].includes(event.key)) {
        event.preventDefault();
        run(event.key === "Enter");
    }
};

request("source").then(async response => {
    source.value = await response.text();
    saved = source.value;
    revision = response.headers.get("etag");
    source.disabled = false;
    refresh();
    message("Ctrl / ⌘ S to save · Ctrl / ⌘ Enter to compile");
}).catch(error => {
    byId("state").textContent = "Unavailable";
    message(error.message, true);
});
