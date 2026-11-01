// Raises the patch number in src/appVersion.ts (2.56.1 -> 2.56.2). Runs before every Pages
// upload, so the login page and every signed-in page show a new release number each deploy.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const file = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "appVersion.ts");
const source = readFileSync(file, "utf8");
const match = source.match(/APP_VERSION = "(\d+)\.(\d+)\.(\d+)"/);
if (!match) {
  console.error(`bump-app-version: no APP_VERSION in ${file}`);
  process.exit(1);
}
const next = `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
writeFileSync(file, source.replace(match[0], `APP_VERSION = "${next}"`));
console.log(`bump-app-version: ${match[1]}.${match[2]}.${match[3]} -> ${next}`);
