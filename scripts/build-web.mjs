import { createHash } from "node:crypto"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { build } from "esbuild"
import { fileURLToPath } from "node:url"

const target = new URL("../dist/web/", import.meta.url)
mkdirSync(target, { recursive: true })
const files = ["index.html", "app.js", "account.js", "styles.css", "rice.jpg", "geist.woff2", "geist-LICENSE.txt"]
for (const file of files) {
  copyFileSync(new URL(`../web/${file}`, import.meta.url), new URL(file, target))
}
await build({
  entryPoints: [fileURLToPath(new URL("../web/participant-self.ts", import.meta.url))],
  outfile: fileURLToPath(new URL("participant-self.js", target)),
  platform: "browser", format: "esm", bundle: true, minify: true,
})
const hash = createHash("sha256")
for (const file of [...files, "participant-self.js"]) {
  const bytes = readFileSync(new URL(file, target))
  hash.update(`${file}:${bytes.length}:`).update(bytes)
}
const revision = hash.digest("hex")
for (const file of ["index.html", "app.js", "account.js", "styles.css"]) {
  const path = new URL(file, target)
  writeFileSync(path, readFileSync(path, "utf8").replaceAll("/assets/", `/assets/${revision}/`))
}
writeFileSync(new URL("asset-revision.txt", target), revision)
