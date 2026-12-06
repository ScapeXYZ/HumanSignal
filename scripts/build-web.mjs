import { copyFileSync, mkdirSync } from "node:fs"

const target = new URL("../dist/web/", import.meta.url)
mkdirSync(target, { recursive: true })
for (const file of ["index.html", "app.js", "styles.css", "rice.jpg"]) {
  copyFileSync(new URL(`../web/${file}`, import.meta.url), new URL(file, target))
}
