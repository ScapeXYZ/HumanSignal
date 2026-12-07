import { copyFileSync, mkdirSync } from "node:fs"
import { build } from "esbuild"
import { fileURLToPath } from "node:url"

const target = new URL("../dist/web/", import.meta.url)
mkdirSync(target, { recursive: true })
for (const file of ["index.html", "app.js", "account.js", "styles.css", "rice.jpg", "geist.woff2", "geist-LICENSE.txt"]) {
  copyFileSync(new URL(`../web/${file}`, import.meta.url), new URL(file, target))
}
await build({
  entryPoints: [fileURLToPath(new URL("../web/participant-self.ts", import.meta.url))],
  outfile: fileURLToPath(new URL("participant-self.js", target)),
  platform: "browser", format: "esm", bundle: true, minify: true,
})
