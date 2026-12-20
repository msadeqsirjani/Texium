// Write the notices and licenses of every bundled package next to the build output.
import {readFileSync, writeFileSync} from "node:fs";
const names = ["@fontsource-variable/noto-sans","react","react-dom","scheduler","diff","katex","pdfjs-dist",
    "@codemirror/autocomplete","@codemirror/commands","@codemirror/language","@codemirror/lint","@codemirror/search",
    "@replit/codemirror-vim","@replit/codemirror-emacs",
    "@codemirror/legacy-modes","@codemirror/state","@codemirror/view",
    "@lezer/common","@lezer/highlight","@lezer/lr","@marijn/find-cluster-break",
    "style-mod","crelt","w3c-keyname"];
const symbols = "Material Symbols Rounded\n" + readFileSync("../crates/texium/src/web/vendor/material-symbols-LICENSE", "utf8").trim();
const phosphor = "Phosphor Icons\n" + readFileSync("../crates/texium/src/web/vendor/phosphor-LICENSE", "utf8").trim();
const overleaf = "Overleaf Community Edition (adapted source code)\nCopyright (c) Overleaf, 2014-2025. GNU Affero General Public License, version 3.\nhttps://github.com/overleaf/overleaf\nSee the LICENSE and NOTICE files of Texium.";
const text = [overleaf, symbols, phosphor, ...names.map(name => name + "\n" + readFileSync("node_modules/" + name + "/LICENSE", "utf8").trim())].join("\n\n");
writeFileSync("../crates/texium/src/web/dist/dashboard.js.LEGAL.txt",
    "Third-party software bundled in the Texium web editor.\n\n" + text + "\n");
