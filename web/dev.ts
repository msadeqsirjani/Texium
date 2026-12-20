// Develop the web editor with automatic reload.
// Starts `texium serve` for the API, then a Vite dev server that proxies /api to it.
// Usage: npm run dev [-- PROJECT_DIR]   (TEXIUM=path/to/texium to choose the binary)
import {spawn} from "node:child_process";
import {resolve} from "node:path";
import {createServer} from "vite";

const cli = resolve(process.env.TEXIUM || "../target/debug/texium");
const project = resolve(process.argv[2] || process.cwd());
const api = spawn(cli, ["serve"], {cwd: project, stdio: ["ignore", "pipe", "inherit"]});
const stop = () => api.kill();
process.on("exit", stop);
process.on("SIGINT", () => process.exit(130));

const line = await new Promise<RegExpMatchArray>((done, fail) => {
    let text = "";
    api.on("exit", code => fail(Error("texium serve exited with status " + code)));
    api.stdout.on("data", chunk => {
        text += chunk;
        const found = text.match(/Open (http:\/\/127\.0\.0\.1:\d+)\/#([0-9a-f]+)/);
        if (found) done(found);
    });
});
const [, target, token] = line;
api.stdout.resume();

const server = await createServer({
    configFile: resolve(import.meta.dirname, "vite.config.ts"),
    root: import.meta.dirname,
    server: {
        proxy: {
            // The API checks Host and Origin, so present the proxied request as same-origin.
            "/api": {
                target,
                changeOrigin: true,
                configure: proxy => proxy.on("proxyReq", request => {
                    if (request.getHeader("origin")) request.setHeader("origin", target);
                })
            }
        }
    }
});
await server.listen();
const local = server.resolvedUrls?.local[0] ?? "http://127.0.0.1:5173/";
console.log("\nTexium dev server for " + project);
console.log("Open " + local + "#" + token);
console.log("Edits to web/ reload automatically. Rebuild and restart for Rust changes.\n");
