import {GlobalWorkerOptions} from "../../vendor/pdf.min.mjs";
import {changes, highlight} from "./compare.js";
import {$, editor, main, request, state} from "./context.js";
import {goTo} from "./documents.js";
import {layout} from "./layout.js";
import {message, report, status} from "./notify.js";
import {popup} from "./popup.js";
import pdfWorker from "../../vendor/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = pdfWorker;

let fitHeight=false, rendering = 0;
let versionView = "diff";
function selectVersion(view) {
    versionView = view;
    $("review").classList.toggle("single", view !== "diff");
    for (const node of $("versions").children) {
        node.classList.toggle("active", node.dataset.version === view);
    }
}
for (const node of $("versions").children) {
    node.onclick = () => {
        selectVersion(node.dataset.version);
        render().catch(report);
    };
}
function pageCount() {
    return state.comparing ? Math.max(state.previous.numPages, state.pdf.numPages) : state.pdf.numPages;
}
$("closeReview").onclick = () => $("compare").click();
$("compare").onclick = async () => {
    if (!state.previous || (state.busy && !state.comparing)) return;
    const id = ++state.reviewId;
    state.comparing = !state.comparing;
    status();
    selectVersion("diff");
    $("compare").setAttribute("aria-pressed", String(state.comparing));
    $("review").hidden = !state.comparing;
    $("changes").disabled = true;
    $("changes").textContent = "Checking pages…";
    render().catch(report);
    if (!state.comparing) return;
    try {
        const numbers = await changes(state.previous, state.pdf, () => state.reviewId === id);
        if (state.reviewId !== id) return;
        $("changes").disabled = !numbers.length;
        if (!numbers.length) {
            $("changes").textContent = "No visible changes";
            return;
        }
        let index = 0;
        const show = () => {
            $("page").value = numbers[index];
            jump(0);
            $("changes").textContent = "Changed pages · " + (index + 1) + "/" + numbers.length + " →";
            index = (index + 1) % numbers.length;
        };
        $("changes").onclick = show;
        show();
    } catch (error) {
        if (state.reviewId === id) report(error);
    }
};

export const viewer = $("pdf");
let clearSpot;
function checkPreview() {
    if (state.busy) throw Error("Wait for the build or save to finish.");
    if (state.comparing) throw Error("Close Compare to navigate the current PDF.");
    if (!state.pdf || !state.syncId || state.syncEdit !== state.editNumber) throw Error("Compile to update source locations.");
}
async function syncLocation(route) {
    checkPreview();
    const id = state.syncId;
    const target = await (await request("sync/"+id+"/"+route, "GET", undefined, state.active)).json();
    checkPreview();
    if (id !== state.syncId) throw Error("The preview changed. Try again.");
    message("");
    return target;
}
export async function showPDF() {
    const hit = await syncLocation("view/"+(editor.getCursor().line+1));
    if (main.classList.contains("solo") || main.classList.contains("focusMode") || !$("report").hidden) {
        state.panels.logs(false);
        await render();
    }
    const canvas = viewer.children[hit.page-1];
    if (!canvas?.geometry) throw Error("Page unavailable. Try again after rendering.");
    const {page, viewport} = canvas.geometry;
    const [x,y] = viewport.convertToViewportPoint(page.view[0]+hit.x, page.view[3]-hit.y);
    const left = canvas.offsetLeft+x, top = canvas.offsetTop+y;
    viewer.scrollTo(left-viewer.clientWidth/2, top-viewer.clientHeight/2);
    viewer.style.setProperty("--spot-x",left+"px");
    viewer.style.setProperty("--spot-y",top+"px");
    viewer.classList.add("located");
    clearTimeout(clearSpot);
    clearSpot = setTimeout(()=>viewer.classList.remove("located"),2200);
}
async function showSource(event) {
    const canvas = event.target;
    if (!canvas.geometry) return;
    const {page,viewport} = canvas.geometry;
    const bounds = canvas.getBoundingClientRect();
    const [x,y] = viewport.convertToPdfPoint(
        (event.clientX-bounds.left)*viewport.width/bounds.width,
        (event.clientY-bounds.top)*viewport.height/bounds.height);
    const hit = await syncLocation("edit/"+page.pageNumber+"/"+(x-page.view[0]).toFixed(3)+"/"+(page.view[3]-y).toFixed(3));
    await goTo(hit.index,hit.line-1);
}
viewer.ondblclick = event => {if(!document.fullscreenElement)showSource(event).catch(report);};
export async function present(){
    if(!state.pdf)return;
    if(main.classList.contains("solo")||main.classList.contains("focusMode"))layout("split");
    state.panels.logs(false);
    await viewer.requestFullscreen();
    viewer.focus();
}
viewer.tabIndex=-1;
viewer.addEventListener("keydown",event=>{
    if(document.fullscreenElement!==viewer)return;
    const key=event.key;
    if(["PageDown","ArrowRight","ArrowDown"," ","PageUp","ArrowLeft","ArrowUp","Home","End"].includes(key)){
        event.preventDefault();
        jump(key==="Home"?-pageCount():key==="End"?pageCount():["PageUp","ArrowLeft","ArrowUp"].includes(key)?-1:1);
    }
});
export async function render() {
    if (!state.pdf || !viewer.clientWidth) return;
    const version = ++rendering;
    const documentView = state.comparing && versionView === "before" ? state.previous : state.pdf;
    const alternate = documentView === state.previous ? state.pdf : state.previous;
    const overlay = state.comparing && versionView === "diff";
    const ratio = viewer.scrollTop / viewer.scrollHeight;
    const pages = [];
    const count = pageCount();
    $("pages").textContent = "/ " + count;
    for (let number = 1; number <= count; number++) {
        const page = await (number <= documentView.numPages ? documentView : alternate).getPage(number);
        if (version !== rendering) return;
        const fit = (viewer.clientWidth - 32) / page.getViewport({scale:1}).width;
        const heightFit = Math.max(1,viewer.clientHeight-36) / page.getViewport({scale:1}).height;
        const scale = state.zoom || (fitHeight?heightFit:state.fitPage ? Math.min(fit,heightFit) : fit);
        const viewport = page.getViewport({scale});
        const canvas = document.createElement("canvas");
        canvas.style.width = viewport.width + "px";
        canvas.style.height = viewport.height + "px";
        canvas.dataset.scale = scale;
        canvas.setAttribute("aria-label", "Page " + number);
        canvas.geometry = {page,viewport};
        canvas.title = "Double-click to jump to source";
        pages.push({page, viewport, canvas});
    }
    viewer.classList.remove("located");
    viewer.replaceChildren(...pages.map(p => p.canvas));
    viewer.scrollTop = ratio * viewer.scrollHeight;
    $("zoomLabel").textContent = Math.round(pages[0].viewport.scale * 75) + "%";
    observer.disconnect();
    pages.forEach(({canvas}, i) => {
        canvas.paint = async () => {
            const {page, viewport} = pages[i];
            const dpr = Math.min(2, devicePixelRatio, 4096 / Math.max(viewport.width, viewport.height));
            canvas.width = viewport.width * dpr;
            canvas.height = viewport.height * dpr;
            if (overlay) {
                await highlight(canvas, state.previous, state.pdf, i+1, viewport.scale*dpr);
                return;
            }
            if (i >= documentView.numPages) {
                const ctx = canvas.getContext("2d");
                ctx.fillStyle = "#67728a";
                ctx.font = "15px system-ui";
                ctx.textAlign = "center";
                ctx.scale(dpr,dpr);
                ctx.fillText("Page absent in this revision",viewport.width/2,viewport.height/2);
                return;
            }
            await page.render({canvasContext:canvas.getContext("2d"), viewport, transform:[dpr,0,0,dpr,0,0]}).promise;
        };
        observer.observe(canvas);
    });
    updatePage();
}
const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
        const canvas = entry.target;
        if (!canvas.isConnected) continue;
        if (entry.isIntersecting) {
            observer.unobserve(canvas);
            canvas.paint().catch(error => { if (canvas.isConnected) report(error); });
        }
    }
}, {root:viewer, rootMargin:"400px"});
function updatePage() {
    if (!state.pdf || document.activeElement === $("page")) return;
    const middle = viewer.getBoundingClientRect().top + viewer.clientHeight / 2;
    const index = [...viewer.children].findIndex(c => c.getBoundingClientRect().bottom > middle);
    $("page").value = index < 0 ? pageCount() : index + 1;
}
viewer.onscroll = updatePage;
function jump(delta) {
    if (!state.pdf) return;
    const n = Math.max(1,Math.min(pageCount(), (parseInt($("page").value,10)||1) + delta));
    $("page").value = n;
    viewer.children[n-1]?.scrollIntoView({block:"start"});
}
$("page").onchange = () => jump(0);
$("page").onkeydown = e => { if (e.key === "Enter") e.target.blur(); };
$("prev").onclick = () => jump(-1);
$("next").onclick = () => jump(1);
export function resize(factor) {
    if (!state.pdf) return;
    state.zoom = factor ? Math.max(.25, Math.min(4, Number(viewer.firstChild.dataset.scale) * factor)) : 0;
    render().catch(report);
}
$("plus").onclick = () => resize(1.2);
$("minus").onclick = () => resize(1/1.2);
export function setZoom(value) {
    state.fitPage = value === "page";
    fitHeight = value === "height";
    state.zoom = value === "width" || state.fitPage || fitHeight ? 0 : value === "actual" ? 4/3 : Number(value)/75;
    render().catch(report);
}
$("zoom").onclick = () => popup($("zoom"), {
    "Fit width":()=>setZoom("width"), "Fit page":()=>setZoom("page"),
    ...Object.fromEntries([75,100,125,150,200].map(n=>[n+"%",()=>setZoom(n)])),
    "Open PDF in new tab":()=>{if(state.preview) window.open(state.preview,"_blank","noopener");}
});
let resizeTimer;
new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {editor.refresh();render().catch(report);},120);
}).observe(viewer);
