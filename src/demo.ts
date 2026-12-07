import { createPublicClient, http, parseAbi, parseEventLogs } from "viem"
import { celo } from "viem/chains"
import { createCeloEvidence, matchesPaymentReceipt } from "./celo.js"
import { json } from "./service.js"

const registry = "0x8004a169fb4a3325136eb29fa0ceb6d2e539a432"
const owner = "0x6f028ad68c888845b06f70033d7797a186811f77"
const registration = "0x8a135319a1f3ffa0f883461f2348ce084fa5a0495d197482debe15c4186113ff"
const settlement = "0xff0ccf44d4dba0e673e7e4b0ff4382c6817eb1f6a80171d605e4d512018bef6e"
const metadata = "https://raw.githubusercontent.com/ScapeXYZ/HumanSignal./main/agent.json"
const source = "https://raw.githubusercontent.com/ScapeXYZ/HumanSignal./main/src/service.ts"
const registrationAbi = parseAbi(["event Registered(uint256 indexed agentId, string agentURI, address indexed owner)"])
type Result = { id: string; status: "Pass" | "Fail" | "Unavailable"; checkedAt: string }

async function result(id: string, check: () => Promise<boolean>): Promise<Result> {
  let status: Result["status"]
  try { status = await check() ? "Pass" : "Fail" } catch { status = "Unavailable" }
  return { id, status, checkedAt: new Date().toISOString() }
}

async function boundedMetadata(response: Response) {
  if (!response.body) return false
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let body = ""
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 8192) return false
      body += decoder.decode(value, { stream: true })
    }
    const parsed = JSON.parse(body + decoder.decode())
    return parsed.name === "HumanSignal" && Array.isArray(parsed.registrations) &&
      parsed.registrations.some((entry: { agentId?: unknown; agentRegistry?: unknown } | null) =>
        entry?.agentId === 10301 && String(entry.agentRegistry).toLowerCase() === `eip155:42220:${registry}`)
  } finally { await reader.cancel().catch(() => {}) }
}

export function createDemoHandler(options: {
  origin: string
  rpc: string
  research(request: Request): Promise<Response>
  fetchPublic?: typeof fetch
  eligibleSelf?: ReturnType<typeof createCeloEvidence>["eligibleAccount"]
  client?: Pick<ReturnType<typeof publicClient>, "getChainId" | "getTransactionReceipt">
}) {
  const client = options.client ?? publicClient(options.rpc)
  const fetchPublic = options.fetchPublic ?? fetch
  const eligibleSelf = options.eligibleSelf ?? createCeloEvidence(options.rpc, 2500).eligibleAccount
  let cached: { until: number; checks: Result[] } | undefined
  let running: Promise<Result[]> | undefined
  async function run() {
    const network = client.getChainId()
    const requireCelo = async () => {
      if (await network !== 42220) throw Error("Celo mainnet unavailable")
    }
    const fetchFixed = (url: string, method: "GET" | "HEAD") => fetchPublic(url, {
      method, redirect: "error", signal: AbortSignal.timeout(5000),
    })
    return Promise.all([
      result("service", async () => true),
      result("network", async () => await network === 42220),
      result("boundary", async () => {
        // Exercise the production handler in process. The fixed unsigned probe exits before storage or payment.
        const response = await options.research(new Request(options.origin + "/research", {
          method: "POST", body: "{}", headers: { "content-type": "application/json" },
        }))
        const body = await response.json()
        return response.status === 401 && !response.headers.has("payment-required") &&
          !response.headers.has("x-payment-required") && !response.headers.has("payment-response") &&
          body?.error === "self_authentication_required" && Object.keys(body).length === 1
      }),
      result("self", async () => {
        await requireCelo()
        return eligibleSelf(owner, "280")
      }),
      result("registration", async () => {
        await requireCelo()
        const receipt = await client.getTransactionReceipt({ hash: registration })
        return receipt.status === "success" && receipt.transactionHash === registration &&
          parseEventLogs({ abi: registrationAbi, logs: receipt.logs.filter((log) => log.address.toLowerCase() === registry) })
            .some(({ args }) => args.agentId === 10301n && args.owner.toLowerCase() === owner && args.agentURI === metadata)
      }),
      result("settlement", async () => {
        await requireCelo()
        const receipt = await client.getTransactionReceipt({ hash: settlement })
        return receipt.blockNumber === 84680741n && matchesPaymentReceipt(receipt, {
          transaction: settlement, payer: owner, payTo: "0x29eb3a22d8f95d70ce0f1dcbe2f7e8c82a59d815",
          nonce: "0xd87e4204072273c89b588a2160fd21d78719da0e26868d315524bec72642cb44",
        })
      }),
      result("proof", async () => {
        const response = await fetchFixed(options.origin + "/proof", "HEAD")
        if (response.status === 429 || response.status >= 500) throw Error("Public proof unavailable")
        return response.ok && response.headers.get("content-type")?.startsWith("text/html") === true
      }),
      result("publication", async () => {
        const [code, manifest] = await Promise.all([fetchFixed(source, "HEAD"), fetchFixed(metadata, "GET")])
        if (code.status === 429 || code.status >= 500 || manifest.status === 429 || manifest.status >= 500) {
          await manifest.body?.cancel()
          throw Error("Publication service unavailable")
        }
        if (!code.ok || !manifest.ok) { await manifest.body?.cancel(); return false }
        return boundedMetadata(manifest)
      }),
    ])
  }
  return async (request: Request) => {
    const url = new URL(request.url)
    if (url.origin !== options.origin || url.pathname !== "/ui/demo" || url.search) return json(404, { error: "not_found" })
    if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { allow: "GET" })
    const fresh = !cached || Date.now() >= cached.until
    if (fresh) {
      running ??= run().then((checks) => {
        cached = { checks, until: Date.now() + 60_000 }
        return checks
      }).finally(() => { running = undefined })
      return json(200, { checks: await running })
    }
    return json(200, { checks: cached!.checks })
  }
}

function publicClient(rpc: string) {
  return createPublicClient({ chain: celo, transport: http(rpc, { timeout: 5000, retryCount: 0 }) })
}
