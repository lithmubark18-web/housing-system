import { copyFileSync, readdirSync, existsSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const names = readdirSync(root).filter((n) => n.endsWith(".html") && n !== "index.html");
let done = 0;
for (const name of names) {
  const dir = join(root, name.replace(/\.html$/, ""));
  if (!existsSync(dir)) continue;
  const dest = join(dir, "index.html");
  copyFileSync(join(root, name), dest);
  done++;
}
console.log(`serve-export: duplicated ${done} route html into <route>/index.html`);

/* ---------------------------------------------------------------------------
   بصمة الحزمة — تُستخدم لتحديث تطبيق الجوال تلقائياً (OTA):
   الخادم يقرأ app-version.json ويقارن نسخة التطبيق المثبتة، وعند الاختلاف
   يحمّل التطبيق الحزمة الجديدة من /api/app/bundle.
   --------------------------------------------------------------------------- */
function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stats = statSync(full);
    if (stats.isDirectory()) walk(full, acc);
    else acc.push([full.slice(root.length + 1).replaceAll("\\", "/"), stats.size]);
  }
  return acc;
}

const pkg = JSON.parse((await import("node:fs")).readFileSync(join(root, "..", "package.json"), "utf8"));
const digest = createHash("sha1");
for (const [rel, size] of walk(root).sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
  digest.update(rel);
  digest.update(String(size));
}
const fingerprint = digest.digest("hex").slice(0, 8);
const version = `${pkg.version || "2.2.5"}.${fingerprint}`;
writeFileSync(
  join(root, "app-version.json"),
  JSON.stringify({ version, appVersion: pkg.version || "2.2.5", fingerprint, builtAt: new Date().toISOString() }, null, 2),
);
console.log(`serve-export: bundle version ${version}`);
