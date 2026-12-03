import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { ZipArchive } from "archiver";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const dist = path.join(root, "dist", "index.js");
if (!fs.existsSync(dist)) {
  throw new Error("dist/index.js is missing; run `npm run build` first");
}

const outDir = path.join(root, "release");
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const outPath = path.join(outDir, `domus-v${pkg.version}.zip`);
const output = fs.createWriteStream(outPath);
const archive = new ZipArchive({ zlib: { level: 9 } });

const finished = new Promise((resolve, reject) => {
  output.on("close", resolve);
  archive.on("error", reject);
});
archive.pipe(output);

for (const file of ["plugin.json", "package.json", "main.py", "requirements.txt", "LICENSE", "README.md", "SECURITY.md"]) {
  archive.file(path.join(root, file), { name: file });
}
archive.file(dist, { name: "dist/index.js" });
archive.directory(path.join(root, "web"), "web");
archive.file(path.join(root, "src", "locales.js"), { name: "src/locales.js" });
archive.file(path.join(root, "src", "icons.js"), { name: "src/icons.js" });
archive.file(path.join(root, "py_modules", "qrcodegen.py"), { name: "py_modules/qrcodegen.py" });
archive.directory(path.join(root, "assets"), "assets");

await archive.finalize();
await finished;

const size = fs.statSync(outPath).size;
const sha256 = crypto.createHash("sha256").update(fs.readFileSync(outPath)).digest("hex");
console.log(`${outPath}\n${size} bytes\nsha256 ${sha256}`);
