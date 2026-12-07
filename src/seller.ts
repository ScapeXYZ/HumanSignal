import { mkdirSync } from "node:fs"
import { createServer } from "node:http"
import { dirname } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { SelfAgentVerifier } from "@selfxyz/agent-sdk"
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server"
import { ExactEvmScheme } from "@x402/evm/exact/server"
import { isAddress, zeroAddress } from "viem"
import { createCeloEvidence } from "./celo.js"
import { createResearchHandler, json, MAX_BODY_BYTES, NETWORK } from "./service.js"
import { openStore } from "./store.js"
import { openCampaigns } from "./campaign.js"
import { CAMPAIGN_BODY_BYTES, createCampaignHandler } from "./campaign-http.js"
import { createRewardChain } from "./reward-chain.js"
import { openRewards } from "./rewards.js"
import { createWebHandler, createWebReceiptVerifier, isWebPath, WEB_CONTROL_BODY_BYTES } from "./web.js"
import { createAccountHandler } from "./account.js"
import { businessOwnerPolicy, createBusinessHandler } from "./business.js"
import { BUSINESS_ACCESS_BODY_BYTES, createBusinessAccessHandler } from "./business-access.js"
import { createDemoHandler } from "./demo.js"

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
const verifier = SelfAgentVerifier.create().network("mainnet").maxAge(300_000).sybilLimit(0).build()
const campaignVerifier = SelfAgentVerifier.create().network("mainnet").rpc(rpc).maxAge(300_000)
  .cacheTtl(0).requireSelfProvider(true).replayProtection(true).sybilLimit(0).build()
const adminToken = process.env.CAMPAIGN_ADMIN_TOKEN
if (adminToken && !/^[0-9a-f]{64}$/i.test(adminToken)) throw new Error("CAMPAIGN_ADMIN_TOKEN must be 32 random bytes in hex")
const rewardWallet = process.env.REWARD_WALLET_ADDRESS
if (rewardWallet && (!isAddress(rewardWallet) || rewardWallet === zeroAddress)) {
  throw new Error("Set a valid nonzero REWARD_WALLET_ADDRESS")
}
const rewardChain = createRewardChain(rpc)
const filename = process.env.DATABASE_PATH ?? "data/humansignal.sqlite"
mkdirSync(dirname(filename), { recursive: true })
const database = new DatabaseSync(filename)
const shared = {
  resourceUrl: resourceUrl.href, payTo, payment, store: openStore(database),
  confirm: evidence.confirm,
}
const handleProbe = createResearchHandler({
  ...shared,
  verifySelf: (input) => verifier.verify(input),
  research: evidence.research,
})
const campaigns = openCampaigns(database)
const rewards = openRewards(database)
const verifyCampaignSelf = (input: Parameters<typeof campaignVerifier.verify>[0]) => campaignVerifier.verify(input)
const handleCampaign = createCampaignHandler({
  ...shared,
  verifySelf: verifyCampaignSelf,
  resolveNullifier: evidence.resolveNullifier, campaigns, rewards, adminToken,
  rewardFunding: rewardWallet ? () => rewardChain.funding(rewardWallet as `0x${string}`) : undefined,
  // The resource server retries pending settlement and can discard the first known hash.
  settle: (payload, requirements) => facilitator.settle(payload, requirements),
})
const businessOwner = businessOwnerPolicy(process.env.BUSINESS_OWNER_IDENTITIES)
const account = createAccountHandler({
  origin: resourceUrl.origin, store: shared.store, verifySelf: verifyCampaignSelf,
  eligible: evidence.eligibleAccount, history: rewards.accountHistory, businessOwner,
})
const handleWeb = createWebHandler({
  origin: resourceUrl.origin, operatorToken: adminToken, password: process.env.WEB_OPERATOR_PASSWORD,
  campaign: handleCampaign, verifyReceipt: createWebReceiptVerifier(shared.store, evidence.confirm),
  demo: createDemoHandler({ origin: resourceUrl.origin, rpc, research: handleProbe }),
  account,
  business: createBusinessHandler({
    origin: resourceUrl.origin, store: shared.store, verifySelf: verifyCampaignSelf,
    account: account.sessionFor, owner: businessOwner, campaign: handleCampaign,
  }),
  businessAccess: createBusinessAccessHandler({
    db: database, origin: resourceUrl.origin, account: account.sessionFor, owner: businessOwner,
  }),
})

const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (input, output) => {
  const rawUrl = input.url ?? ""
  const isProbe = rawUrl === "/research"
  const isCampaign = rawUrl === "/campaigns" || rawUrl.startsWith("/campaigns/")
  const isWeb = isWebPath(rawUrl.split("?", 1)[0])
  if (isProbe && input.method !== "POST") {
    output.writeHead(405, { allow: "POST" })
    output.end()
    input.resume()
    return
  }
  if (!isProbe && !isCampaign && !isWeb) {
    output.writeHead(404)
    output.end()
    input.resume()
    return
  }
  const chunks: Buffer[] = []
  let length = 0
  try {
    const url = new URL(rawUrl, resourceUrl)
    const webControl = isWeb && (url.pathname === "/ui/session" || url.pathname === "/ui/receipt" ||
      url.pathname === "/ui/account" || url.pathname.startsWith("/ui/account/"))
    const businessAccess = url.pathname === "/ui/account/business-access" ||
      url.pathname.startsWith("/ui/operator/business-access/")
    const maxBytes = isProbe ? MAX_BODY_BYTES : businessAccess ? BUSINESS_ACCESS_BODY_BYTES :
      webControl ? WEB_CONTROL_BODY_BYTES : CAMPAIGN_BODY_BYTES
    for await (const chunk of input.iterator({ destroyOnReturn: false })) {
      length += chunk.length
      if (length > maxBytes) {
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
    const method = input.method ?? "GET"
    const body = method === "GET" || method === "HEAD" ? undefined : new Uint8Array(Buffer.concat(chunks, length))
    const request = new Request(url, { method, headers, body })
    const response = url.origin !== resourceUrl.origin ? json(404, { error: "not_found" }) :
      await (isProbe ? handleProbe(request) : isCampaign ? handleCampaign(request) : handleWeb(request))
    output.writeHead(response.status, Object.fromEntries(response.headers))
    output.end(Buffer.from(await response.arrayBuffer()))
  } catch {
    if (!output.headersSent) output.writeHead(503, { "cache-control": "no-store" })
    output.end()
  }
})
server.listen(port, bind, () => console.log(`HumanSignal listening on ${bind}:${port}`))
