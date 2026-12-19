import {defineConfig} from "vite";
import react from "@vitejs/plugin-react";
import type {Plugin} from "vite";

// CSS and React components update in place. The editor controller binds DOM
// handlers once, so it and the page layout it binds to reload the whole page.
const reloadControllers: Plugin = {
    name: "texium-reload-controllers",
    hotUpdate({file}) {
        if (/\.(css|tsx)$/.test(file) && !file.includes("/src/page/")) return;
        this.environment.hot.send({type: "full-reload"});
        return [];
    }
};

// Production output keeps fixed file names: the Rust server embeds an allowlist
// generated from this directory, and browser tests import /api.js directly.
export default defineConfig({
    plugins: [react(), reloadControllers],
    build: {
        outDir: "../crates/texium/src/web/dist",
        emptyOutDir: true,
        assetsDir: "",
        assetsInlineLimit: 0,
        target: "es2022",
        modulePreload: {polyfill: false},
        chunkSizeWarningLimit: 2000,
        rolldownOptions: {
            input: {dashboard: "index.html", api: "src/api.ts"},
            preserveEntrySignatures: "exports-only",
            output: {entryFileNames: "[name].js", chunkFileNames: "[name].js", assetFileNames: "[name][extname]"}
        }
    },
    server: {host: "127.0.0.1", port: 5173, strictPort: true}
});
