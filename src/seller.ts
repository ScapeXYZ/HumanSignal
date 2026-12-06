import { mkdirSync } from "node:fs"
import { createServer } from "node:http"
import { dirname } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { SelfAgentVerifier } from "@selfxyz/agent-sdk"
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server"
import { ExactEvmScheme } from "@x402/evm/exact/server"
import { isAddress, zeroAddress } from "viem"
import { createCeloEvidence } from "./celo.js"
import { createResearchHandler, MAX_BODY_BYTES, NETWORK } from "./service.js"
import { openStore } from "./store.js"

const port = Number(process.env.PORT ?? 3000)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Set a valid PORT")
const bind = process.env.BIND_HOST ?? "127.0.0.1"
const resourceUrl = new URL(process.env.RESEARCH_URL ?? `http://127.0.0.1:${port}/research`)
if (resourceUrl.pathname !== "/research" || resourceUrl.search || resourceUrl.hash ||
    resourceUrl.username || resourceUrl.password ||
    (resourceUrl.protocol !== "https:" &&
      !(resourceUrl.protocol === "http:" && resourceUrl.hostname === "127.0.0.1"))) {
  throw new Error("RESEARCH_URL must be the HTTPS research endpoint or the local loopback URL")
}
const apiKey = process.env.X402_API_KEY
const payTo = process.env.SELLER_PAY_TO
if (!apiKey || !payTo || !isAddress(payTo) || payTo === zeroAddress) {
  throw new Error("Set X402_API_KEY and a valid nonzero SELLER_PAY_TO")
}
const rpc = process.env.CELO_RPC_URL ?? "https://forno.celo.org"
const evidence = createCeloEvidence(rpc)
try {
  await evidence.checkChain()
} catch {
  throw new Error("Celo mainnet RPC could not be verified")
}

const facilitator = new HTTPFacilitatorClient({
  url: "https://api.x402.celo.org",
  createAuthHeaders: async () => ({ verify: {}, settle: { "X-API-Key": apiKey }, supported: {} }),
})
const payment = new x402ResourceServer(facilitator).register(NETWORK, new ExactEvmScheme())
await payment.initialize()
const verifier = SelfAgentVerifier.create().network("mainnet").maxAge(300_000).build()
const filename = process.env.DATABASE_PATH ?? "data/humansignal.sqlite"
mkdirSync(dirname(filename), { recursive: true })
const database = new DatabaseSync(filename)
const handle = createResearchHandler({
  resourceUrl: resourceUrl.href, payTo, payment, store: openStore(database),
  verifySelf: (input) => verifier.verify(input),
  research: evidence.research, confirm: evidence.confirm,
})

const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (input, output) => {
  if (input.url !== "/research" || input.method !== "POST") {
    const methodMismatch = input.url === "/research"
    output.writeHead(methodMismatch ? 405 : 404, methodMismatch ? { allow: "POST" } : {})
    output.end()
    input.resume()
    return
  }
  const chunks: Buffer[] = []
  let length = 0
  try {
    for await (const chunk of input.iterator({ destroyOnReturn: false })) {
      length += chunk.length
      if (length > MAX_BODY_BYTES) {
        output.writeHead(413, { connection: "close" })
        output.end()
        return
      }
      chunks.push(chunk)
    }
    const headers = new Headers()
    for (const [name, value] of Object.entries(input.headers)) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value)
    }
    const request = new Request(resourceUrl, {
      method: "POST", headers, body: new Uint8Array(Buffer.concat(chunks, length)),
    })
    const response = await handle(request)
    output.writeHead(response.status, Object.fromEntries(response.headers))
    output.end(Buffer.from(await response.arrayBuffer()))
  } catch {
    if (!output.headersSent) output.writeHead(503, { "cache-control": "no-store" })
    output.end()
  }
})
server.listen(port, bind, () => console.log(`HumanSignal listening on ${bind}:${port}`))
