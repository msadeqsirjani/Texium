import type {PDFDocumentProxy} from "pdfjs-dist";

// Render both revisions at the same resolution. A missing page is white.
async function raster(doc: PDFDocumentProxy, number: number, scale: number) {
    if (number > doc.numPages) return null;
    const page = await doc.getPage(number);
    const viewport = page.getViewport({scale});
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext("2d", {willReadFrequently:true})!;
    await page.render({canvasContext:context, viewport}).promise;
    return context.getImageData(0, 0, canvas.width, canvas.height);
}

export async function changes(before: PDFDocumentProxy, after: PDFDocumentProxy, valid: () => boolean) {
    const numbers: number[] = [];
    for (let n = 1; n <= Math.max(before.numPages, after.numPages); n++) {
        const old = await raster(before, n, 0.8);
        if (!valid()) return [];
        const current = await raster(after, n, 0.8);
        if (!valid()) return [];
        const pixels = current && new Uint32Array(current.data.buffer);
        if (!old || !current || !pixels || old.width !== current.width || old.height !== current.height ||
            new Uint32Array(old.data.buffer).some((pixel, i) => pixel !== pixels[i])) {
            numbers.push(n);
        }
    }
    return numbers;
}

export async function highlight(canvas: HTMLCanvasElement, before: PDFDocumentProxy, after: PDFDocumentProxy, number: number, scale: number) {
    const old = await raster(before, number, scale);
    const current = await raster(after, number, scale);
    const context = canvas.getContext("2d")!;
    const output = context.createImageData(canvas.width, canvas.height);
    for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
            const a = old && x < old.width && y < old.height ? (old.width*y+x)*4 : -1;
            const b = current && x < current.width && y < current.height ? (current.width*y+x)*4 : -1;
            const target = (canvas.width*y+x)*4;
            let delta = 0, difference = 0;
            for (let channel = 0; channel < 3; channel++) {
                const left = a < 0 ? 255 : old!.data[a+channel];
                const right = b < 0 ? 255 : current!.data[b+channel];
                delta += left-right;
                difference += Math.abs(left-right);
                output.data[target+channel] = right;
            }
            if (difference > 18) {
                const added = delta > 0;
                output.data[target] = added ? 0 : 219;
                output.data[target+1] = added ? 142 : 40;
                output.data[target+2] = added ? 103 : 82;
            }
            output.data[target+3] = 255;
        }
    }
    context.putImageData(output,0,0);
}
