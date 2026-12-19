import {SourceEditor} from "../editor/source";
import {commandDialog} from "../ui/commands";

export const $ = id => document.getElementById(id);
export const main = document.querySelector("main");

export const mobile = matchMedia("(max-width: 840px)");
let desktopClosed = false;
mobile.onchange = event => {
    if (event.matches) desktopClosed = main.classList.contains("closed");
    main.classList.toggle("closed", event.matches || desktopClosed);
};
export const key = location.hash.slice(1) || sessionStorage.getItem("session");
if (key) sessionStorage.setItem("session", key);
export const projectId = new URLSearchParams(location.search).get("project") || "root";
history.replaceState(null, "", location.pathname+location.search);

export function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#icon-" + name);
    svg.append(use);
    return svg;
}
// Rail tabs carry both variants: the open tab shows the filled icon, others the outline.
document.querySelectorAll("[data-icon]").forEach(node => {
    if (!node.closest(".rail")) return node.prepend(icon(node.dataset.icon));
    const filled = icon(node.dataset.icon), outline = icon(node.dataset.icon + "-outline");
    filled.classList.add("fillIcon");
    outline.classList.add("lineIcon");
    node.prepend(filled, outline);
});

export const editor = new SourceEditor($("surface"));
export const files = new Map();
export const state = {
    project: undefined, panels: undefined, finder: undefined, suggestions: undefined,
    active: 0, busy: false, preview: undefined, running: undefined,
    live: false, delay: 1200, editNumber: 0, liveTimer: undefined,
    pdf: undefined, previous: undefined, zoom: 0, fitPage: false,
    comparing: false, reviewId: 0, syncId: undefined, syncEdit: undefined
};

export async function request(route, method = "GET", body, index = 0, buildId, revision) {
    const headers = { Authorization: "Bearer " + key, "X-Texium-Project":projectId, "X-Texium-File": index };
    if (state.project) headers["X-Texium-Tree"] = state.project.generation;
    if (buildId) headers["X-Texium-Build"] = buildId;
    if (method !== "GET" && route !== "preferences" && !route.startsWith("projects/")) headers["If-Match"] = revision ?? files.get(index).revision;
    const response = await fetch("/api/" + route, {method, headers, body});
    if (response.status === 403 && method === "GET") throw Error("Open the private URL printed by texium serve.");
    if (!response.ok) {
        const error = Error(await response.text() || response.statusText);
        error.response = response;
        throw error;
    }
    return response;
}
export function dirty() {
    return [...files.values()].some(file => !file.doc.isClean(file.generation));
}
export function dialog(options) {
    return commandDialog.current(options);
}
