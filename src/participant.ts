import { readFile } from "node:fs/promises"
import { createSignedFetch } from "./signed-fetch.js"
import { UUID } from "./service.js"

const [, , campaignId, responseId, answersFile] = process.argv
if (!campaignId || !UUID.test(campaignId) || !responseId || !UUID.test(responseId) || !answersFile) {
  throw new Error("Usage: npm run participate -- <campaign UUID> <response UUID> <answers JSON file>")
}
const keyPath = process.env.BUYER_KEY_FILE
if (!keyPath) throw new Error("Set BUYER_KEY_FILE to the participating Self agent's protected key file")
const key = (await readFile(keyPath, "utf8")).trim()
if (!/^0x[0-9a-f]{64}$/i.test(key)) throw new Error("Invalid agent key file format")
const base = new URL(process.env.RESEARCH_URL ?? "http://127.0.0.1:3000/research")
if (base.username || base.password ||
    (base.protocol !== "https:" && !(base.protocol === "http:" && base.hostname === "127.0.0.1"))) {
  throw new Error("Set RESEARCH_URL to the seller's HTTPS origin and probe path, or use local loopback")
}
const source = await readFile(answersFile, "utf8")
const answers: unknown = JSON.parse(source.replace(/^\uFEFF/, ""))
if (!Array.isArray(answers) || !answers.every((answer) => typeof answer === "string" ||
    (typeof answer === "number" && Number.isInteger(answer) && answer >= 1 && answer <= 5))) {
  throw new Error("The answers file must contain written answers followed by integer ratings (1 to 5), in question order")
}
const url = new URL(`/campaigns/${campaignId.toLowerCase()}/responses`, base)
const result = await createSignedFetch(key)(url, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ responseId: responseId.toLowerCase(), answers }),
})
console.log(JSON.stringify({ status: result.status, body: await result.json() }, null, 2))
if (!result.ok) process.exitCode = 1
