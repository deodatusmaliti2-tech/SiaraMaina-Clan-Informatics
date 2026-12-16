import fs from "fs";
import path from "path";
import crypto from "crypto";
import esbuild from "esbuild";

const rootDir = process.cwd();
const srcDir = path.join(rootDir, "src", "extracted");
const outDir = path.join(rootDir, "public", "assets");

fs.mkdirSync(outDir, { recursive: true });

const bundles = [
  { src: "siara-core.css", out: "siara-core.min.css", loader: "css" },
  { src: "siara-sheets-bridge.js", out: "siara-sheets-bridge.min.js", loader: "js" },
  { src: "siara-app-core.js", out: "siara-app-core.min.js", loader: "js" },
  { src: "ui-modern-shell.css", out: "ui-modern-shell.min.css", loader: "css" },
  { src: "ui-modern-shell.js", out: "ui-modern-shell.min.js", loader: "js" },
];

const hashes = {};

for (const b of bundles) {
  const srcPath = path.join(srcDir, b.src);
  if (!fs.existsSync(srcPath)) {
    console.warn(`[build-assets] Skipping missing source: ${b.src}`);
    continue;
  }
  const raw = fs.readFileSync(srcPath, "utf8");
  const result = esbuild.transformSync(raw, {
    loader: b.loader,
    minify: true,
    target: "es2020",
    legalComments: "none",
  });
  const outPath = path.join(outDir, b.out);
  fs.writeFileSync(outPath, result.code, "utf8");
  const hash = crypto.createHash("sha1").update(result.code).digest("hex").slice(0, 10);
  hashes[b.out] = hash;
  const rawKB = (Buffer.byteLength(raw, "utf8") / 1024).toFixed(1);
  const minKB = (Buffer.byteLength(result.code, "utf8") / 1024).toFixed(1);
  const savedPct = (((Buffer.byteLength(raw, "utf8") - Buffer.byteLength(result.code, "utf8")) / Buffer.byteLength(raw, "utf8")) * 100).toFixed(1);
  console.log(`[build-assets] ${b.out}: ${rawKB} KB -> ${minKB} KB (-${savedPct}%) [${hash}]`);
}

// Sync cache-busting query hashes in index.html and SiaraMainaInformatics.html
for (const htmlFile of ["index.html", "SiaraMainaInformatics.html"]) {
  const fullHtmlPath = path.join(rootDir, htmlFile);
  if (!fs.existsSync(fullHtmlPath)) continue;
  let html = fs.readFileSync(fullHtmlPath, "utf8");
  let changed = false;
  for (const [outName, hash] of Object.entries(hashes)) {
    const escaped = outName.replace(/\./g, "\\.");
    const re = new RegExp(`(\\./assets/${escaped})(?:\\?v=[a-z0-9]+)?`, "gi");
    const next = html.replace(re, `$1?v=${hash}`);
    if (next !== html) {
      html = next;
      changed = true;
    }
  }
  if (changed) {
    fs.writeFileSync(fullHtmlPath, html, "utf8");
  }
}
