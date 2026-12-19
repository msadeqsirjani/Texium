// Elements of the static page layout that the controller reads as more than an HTMLElement.
type Elements = {
    compile: HTMLButtonElement; compare: HTMLButtonElement; changes: HTMLButtonElement; save: HTMLButtonElement; saveLog: HTMLButtonElement;
    back: HTMLButtonElement; forward: HTMLButtonElement; replaceOne: HTMLButtonElement; replaceAll: HTMLButtonElement;
    page: HTMLInputElement; term: HTMLInputElement; replacement: HTMLInputElement;
    automatic: HTMLInputElement; autoSuggest: HTMLInputElement; onOpen: HTMLInputElement; showErrors: HTMLInputElement;
    engine: HTMLSelectElement; mainFile: HTMLSelectElement; delay: HTMLSelectElement;
    download: HTMLAnchorElement;
};
type ElementOf<K extends string> = K extends keyof Elements ? Elements[K] : HTMLElement;

// React renders the whole layout before the controller loads, so these ids always exist.
export const $ = <K extends string>(id: K) => document.getElementById(id) as ElementOf<K>;
export const main = document.querySelector("main")!;

export const all = (selector: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLElement>(selector)];
export const children = (parent: Element) => [...parent.children] as HTMLElement[];

export function icon(name: string) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#icon-" + name);
    svg.append(use);
    return svg;
}
