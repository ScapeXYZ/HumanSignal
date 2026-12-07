import { isAddress, type Address } from "viem"
import { authenticate, json, UUID, type IdentityOptions } from "./service.js"
import type { CampaignOwner } from "./campaign.js"

type Account = { wallet: Address; agentId: string }
interface Options extends IdentityOptions {
  origin: string
  account(request: Request): Promise<Account | Response | undefined>
  owner(wallet: Address, agentId: string): boolean
  campaign(request: Request, owner: CampaignOwner): Promise<Response>
}

export function businessOwnerPolicy(config = "") {
  const approved = new Set<string>()
  for (const entry of config.split(",").map((value) => value.trim()).filter(Boolean)) {
    const [wallet, agent, extra] = entry.split(":")
    if (!isAddress(wallet) || !/^([1-9][0-9]{0,77})$/.test(agent ?? "") || extra !== undefined) {
      throw new Error("Invalid BUSINESS_OWNER_IDENTITIES")
    }
    approved.add(`${wallet.toLowerCase()}:${agent}`)
  }
  return (wallet: Address, id: string) => approved.has(`${wallet.toLowerCase()}:${id}`)
}

export function createBusinessHandler(options: Options) {
  return async (request: Request) => {
    const url = new URL(request.url)
    const route = /^\/ui\/business(\/campaigns(?:\/([^/]+)(?:\/(state))?)?)$/.exec(url.pathname)
    if (url.origin !== options.origin || url.search || !route || (route[2] && !UUID.test(route[2]))) {
      return json(404, { error: "not_found" })
    }
    const write = request.method === "POST"
    if (write ? route[2] && !route[3] : request.method !== "GET" || route[3]) {
      return json(405, { error: "method_not_allowed" })
    }
    if (write && request.headers.get("origin") !== options.origin) return json(403, { error: "origin_required" })
    const account = await options.account(request)
    if (account instanceof Response) return account
    if (!account) return json(401, { error: "account_verification_required" })
    if (!options.owner(account.wallet, account.agentId)) return json(403, { error: "business_role_required" })
    const target = new URL(route[1].toLowerCase(), options.origin)
    if (!write) return options.campaign(new Request(target), account)
    const timestamp = request.headers.get("x-self-agent-timestamp") ?? ""
    if (!/^\d{13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 60_000) {
      return json(401, { error: "business_signature_required" })
    }
    const identity = await authenticate(request, options, 128 * 1024)
    if (identity instanceof Response) return identity
    if (identity.payer !== account.wallet || String(identity.agentId) !== account.agentId ||
        !options.owner(account.wallet, account.agentId)) return json(403, { error: "business_role_required" })
    const current = await options.account(request)
    if (current instanceof Response) return current
    if (!current || current.wallet !== account.wallet || current.agentId !== account.agentId ||
        !options.owner(account.wallet, account.agentId)) return json(403, { error: "business_role_required" })
    let envelope: { origin?: unknown; chainId?: unknown; data?: unknown } | null
    try { envelope = JSON.parse(identity.body) } catch { envelope = null }
    if (envelope?.origin !== options.origin || envelope.chainId !== 42220 || envelope.data === undefined) {
      return json(400, { error: "invalid_business_request" })
    }
    return options.campaign(new Request(target, {
      method: "POST", body: JSON.stringify(envelope.data), headers: { "content-type": "application/json" },
    }), account)
  }
}
