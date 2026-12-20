import {GlobalWorkerOptions, type PageViewport, type PDFPageProxy} from "pdfjs-dist";
import {changes, highlight} from "./compare";
import {editor, request, state} from "./context";
import {$, children, main} from "./dom";
import {goTo} from "./documents";
import {layout} from "./layout";
import {message, report, status} from "./notify";
import {item, popup, section} from "./popup";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = pdfWorker;

// Each page canvas keeps its geometry for source jumps and paints once it scrolls into view.
type PageCanvas = HTMLCanvasElement & {geometry?: {page: PDFPageProxy; viewport: PageViewport}; paint?: () => Promise<void>};
type Version = "before" | "diff" | "after";

let fitHeight=false, rendering = 0;
let versionView: Version = "diff";
function selectVersion(view: Version) {
    versionView = view;
    $("review").classList.toggle("single", view !== "diff");
    for (const node of children($("versions"))) {
        node.classList.toggle("active", node.dataset.version === view);
    }
}
for (const node of children($("versions"))) {
    node.onclick = () => {
        selectVersion(node.dataset.version as Version);
        render().catch(report);
    };
}
function pageCount() {
    const pages = state.pdf?.numPages ?? 0;
    return state.comparing ? Math.max(state.previous?.numPages ?? 0, pages) : pages;
}
export async function compare() {
    if (!state.pdf || !state.previous || (state.busy && !state.comparing)) return;
    const id = ++state.reviewId;
    state.comparing = !state.comparing;
    status();
    selectVersion("diff");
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
            $("page").value = String(numbers[index]);
            jump(0);
            $("changes").textContent = "Changed pages · " + (index + 1) + "/" + numbers.length + " →";
            index = (index + 1) % numbers.length;
        };
        $("changes").onclick = show;
        show();
    } catch (error) {
        if (state.reviewId === id) report(error);
    }
}
$("closeReview").onclick = compare;

export const viewer = $("pdf");
// The space the pages were last fitted to.
let renderedSize = "";
const size = () => viewer.clientWidth + "x" + viewer.clientHeight;
let clearSpot: number | undefined;
function checkPreview() {
    if (state.busy) throw Error("Wait for the build or save to finish.");
    if (state.comparing) throw Error("Close Compare to navigate the current PDF.");
    if (!state.pdf || !state.syncId || state.syncEdit !== state.editNumber) throw Error("Compile to update source locations.");
}
async function syncLocation<T>(route: string): Promise<T> {
    checkPreview();
    const id = state.syncId;
    const target = await (await request("sync/"+id+"/"+route, "GET", undefined, state.active)).json();
    checkPreview();
    if (id !== state.syncId) throw Error("The preview changed. Try again.");
    message("");
    return target;
}
export async function showPDF() {
    const hit = await syncLocation<{page: number; x: number; y: number}>("view/"+(editor.getCursor().line+1));
    if (main.classList.contains("solo") || main.classList.contains("focusMode") || !$("report").hidden) {
        state.panels.logs(false);
        await render();
    }
    const canvas = viewer.children[hit.page-1] as PageCanvas | undefined;
    if (!canvas?.geometry) throw Error("Page unavailable. Try again after rendering.");
    const {page, viewport} = canvas.geometry;
    const [x,y] = viewport.convertToViewportPoint(page.view[0]+hit.x, page.view[3]-hit.y);
    const left = canvas.offsetLeft+x, top = canvas.offsetTop+y;
    viewer.scrollTo(left-viewer.clientWidth/2, top-viewer.clientHeight/2);
    viewer.style.setProperty("--spot-x",left+"px");
    viewer.style.setProperty("--spot-y",top+"px");
    viewer.classList.add("located");
    clearTimeout(clearSpot);
    clearSpot = window.setTimeout(()=>viewer.classList.remove("located"),2200);
}
async function showSource(canvas: PageCanvas, clientX: number, clientY: number) {
    if (!canvas.geometry) return;
    const {viewport} = canvas.geometry;
    const bounds = canvas.getBoundingClientRect();
    const [x,y] = viewport.convertToPdfPoint(
        (clientX-bounds.left)*viewport.width/bounds.width,
        (clientY-bounds.top)*viewport.height/bounds.height);
    await openSource(canvas.geometry.page,x,y);
}
async function openSource(page: PDFPageProxy, x: number, y: number) {
    const hit = await syncLocation<{index: number; line: number}>("edit/"+page.pageNumber+"/"+(x-page.view[0]).toFixed(3)+"/"+(page.view[3]-y).toFixed(3));
    await goTo(hit.index,hit.line-1);
}
viewer.ondblclick = event => {
    if (!document.fullscreenElement) showSource(event.target as PageCanvas, event.clientX, event.clientY).catch(report);
};
// Without a pointer position, use the first line of text in view.
export async function showVisibleSource() {
    checkPreview();
    const top = viewer.getBoundingClientRect().top;
    for (const canvas of children(viewer) as PageCanvas[]) {
        const bounds = canvas.getBoundingClientRect();
        if (bounds.bottom <= top || !canvas.geometry) continue;
        const {page, viewport} = canvas.geometry;
        const [,limit] = viewport.convertToPdfPoint(0, Math.max(0, top-bounds.top)*viewport.height/bounds.height);
        const lines = (await page.getTextContent()).items.flatMap(item => "str" in item && item.str.trim() && item.transform[5] < limit ?
            [{x:item.transform[4] as number, y:item.transform[5] as number}] : []);
        if (!lines.length) continue;
        const first = lines.reduce((best, line) => line.y > best.y ? line : best);
        return openSource(page, first.x+1, first.y+1);
    }
    throw Error("No text in view. Scroll to a page with text.");
}
export async function present(){
    if(!state.pdf)return;
    if(main.classList.contains("solo")||main.classList.contains("focusMode"))layout("split");
    state.panels.logs(false);
    await viewer.requestFullscreen();
    viewer.focus();
}
viewer.tabIndex=-1;
viewer.addEventListener("keydown",event=>{
    const key=event.key;
    if(event.metaKey||event.ctrlKey){
        const zoom={"+":()=>resize(1.2),"=":()=>resize(1.2),"-":()=>resize(1/1.2),"0":()=>setZoom("width"),"9":()=>setZoom("height")}[key];
        if(zoom){event.preventDefault();zoom();}
        return;
    }
    if(document.fullscreenElement!==viewer)return;
    if(["PageDown","ArrowRight","ArrowDown"," ","PageUp","ArrowLeft","ArrowUp","Home","End"].includes(key)){
        event.preventDefault();
        jump(key==="Home"?-pageCount():key==="End"?pageCount():["PageUp","ArrowLeft","ArrowUp"].includes(key)?-1:1);
    }
});
export async function render() {
    if (!state.pdf || !viewer.clientWidth) return;
    const version = ++rendering;
    renderedSize = size();
    const {pdf, previous = pdf} = state;
    const documentView = state.comparing && versionView === "before" ? previous : pdf;
    const alternate = documentView === previous ? pdf : previous;
    const overlay = state.comparing && versionView === "diff";
    const ratio = viewer.scrollTop / viewer.scrollHeight;
    const pages: {page: PDFPageProxy; viewport: PageViewport; canvas: PageCanvas}[] = [];
    const count = pageCount();
    $("pages").textContent = "/ " + count;
    for (let number = 1; number <= count; number++) {
        const page = await (number <= documentView.numPages ? documentView : alternate).getPage(number);
        if (version !== rendering) return;
        const fit = (viewer.clientWidth - 32) / page.getViewport({scale:1}).width;
        const heightFit = Math.max(1,viewer.clientHeight-36) / page.getViewport({scale:1}).height;
        const scale = state.zoom || (fitHeight?heightFit:state.fitPage ? Math.min(fit,heightFit) : fit);
        const viewport = page.getViewport({scale});
        const canvas: PageCanvas = document.createElement("canvas");
        canvas.style.width = viewport.width + "px";
        canvas.style.height = viewport.height + "px";
        canvas.dataset.scale = String(scale);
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
                await highlight(canvas, previous, pdf, i+1, viewport.scale*dpr);
                return;
            }
            if (i >= documentView.numPages) {
                const ctx = canvas.getContext("2d")!;
                ctx.fillStyle = "#67728a";
                ctx.font = "15px system-ui";
                ctx.textAlign = "center";
                ctx.scale(dpr,dpr);
                ctx.fillText("Page absent in this revision",viewport.width/2,viewport.height/2);
                return;
            }
            await page.render({canvasContext:canvas.getContext("2d")!, viewport, transform:[dpr,0,0,dpr,0,0]}).promise;
        };
        observer.observe(canvas);
    });
    updatePage();
}
const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
        const canvas = entry.target as PageCanvas;
        if (!canvas.isConnected) continue;
        if (entry.isIntersecting) {
            observer.unobserve(canvas);
            canvas.paint!().catch(error => { if (canvas.isConnected) report(error); });
        }
    }
}, {root:viewer, rootMargin:"400px"});
function updatePage() {
    if (!state.pdf || document.activeElement === $("page")) return;
    const middle = viewer.getBoundingClientRect().top + viewer.clientHeight / 2;
    const index = [...viewer.children].findIndex(c => c.getBoundingClientRect().bottom > middle);
    $("page").value = String(index < 0 ? pageCount() : index + 1);
}
viewer.onscroll = updatePage;
function jump(delta: number) {
    if (!state.pdf) return;
    const n = Math.max(1,Math.min(pageCount(), (parseInt($("page").value,10)||1) + delta));
    $("page").value = String(n);
    viewer.children[n-1]?.scrollIntoView({block:"start"});
}
$("page").onchange = () => jump(0);
$("page").onkeydown = e => { if (e.key === "Enter") $("page").blur(); };
$("prev").onclick = () => jump(-1);
$("next").onclick = () => jump(1);
export function resize(factor: number) {
    if (!state.pdf) return;
    state.zoom = factor ? Math.max(.1*4/3, Math.min(9.99*4/3, Number((viewer.firstElementChild as HTMLElement).dataset.scale) * factor)) : 0;
    render().catch(report);
}
$("plus").onclick = () => resize(1.2);
$("minus").onclick = () => resize(1/1.2);
export function setZoom(value: string) {
    state.fitPage = value === "page";
    fitHeight = value === "height";
    state.zoom = value === "width" || state.fitPage || fitHeight ? 0 : value === "actual" ? 4/3 : Number(value)/75;
    render().catch(report);
}
// Accept zoom values between 10% and 999%.
const customZoom = (text: string) => setZoom(String(Math.max(10, Math.min(999, Number(text.replace(/%/g, ""))))));
$("zoom").onclick = () => popup($("zoom"), [
    {label:"Custom zoom",input:{value:$("zoomLabel").textContent!,submit:customZoom}}, section(),
    item("Zoom in",()=>resize(1.2),"Mod++"), item("Zoom out",()=>resize(1/1.2),"Mod+-"),
    item("Fit to width",()=>setZoom("width"),"Mod+0"), item("Fit to height",()=>setZoom("height"),"Mod+9"),
    section(), item("Presentation mode",present,null,!document.fullscreenEnabled),
    section("Zoom to"), ...[50,75,100,150,200,400].map(n=>item(n+"%",()=>setZoom(String(n))))
]);
let resizeTimer: number | undefined;
new ResizeObserver(() => {
    // New pages can resize the content box without changing the space for them.
    if (size() === renderedSize) return;
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {editor.refresh();render().catch(report);},120);
}).observe(viewer);
