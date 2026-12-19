// Extract Phosphor regular-weight icons (MIT) used by the project dashboard.
// Usage: node scripts/phosphor.ts PATH/TO/@phosphor-icons/core/assets/regular
import {readFileSync, writeFileSync} from "node:fs";
const map: Record<string, string> = JSON.parse(readFileSync("icons.json", "utf8")).phosphor;
const result: Record<string, string[]> = {};
for (const name of new Set(Object.values(map))) {
    const svg = readFileSync(process.argv[2] + "/" + name + ".svg", "utf8");
    result[name] = [...svg.matchAll(/ d="([^"]+)"/g)].map(match => match[1]);
}
writeFileSync("scripts/phosphor.json", JSON.stringify(result, null, 1) + "\n");
