import { randomBytes } from "node:crypto"
import { isAddress, type Address } from "viem"
import { authenticate, json, type IdentityOptions } from "./service.js"

interface AccountOptions extends IdentityOptions {
  origin: string
  eligible: (wallet: Address, agentId: string) => Promise<boolean>
  history: (wallet: Address) => unknown[]
  businessOwner?: (wallet: Address, agentId: string) => boolean
  now?: () => number
}

const challengeMs = 120_000
const sessionMs = 60 * 60_000
const maxChallenges = 512
const maxSessions = 1024
const base = "/ui/account"

export function createAccountHandler(options: AccountOptions) {
  const { origin, now = Date.now } = options
  const name = origin.startsWith("https:") ? "__Host-humansignal_account" : "humansignal_account"
  const flags = `Path=/; HttpOnly; SameSite=Strict${origin.startsWith("https:") ? "; Secure" : ""}`
  const challenges = new Map<string, { body: string; expiresAt: number }>()
  const sessions = new Map<string, { wallet: Address; agentId: string; expiresAt: number }>()

  function prune(entries: ReadonlyMap<string, { expiresAt: number }>, remove: (key: string) => void) {
    for (const [key, value] of entries) if (value.expiresAt <= now()) remove(key)
  }

  function cookie(request: Request) {
    return request.headers.get("cookie")?.split(";").map((part) => part.trim())
      .find((part) => part.startsWith(name + "="))?.slice(name.length + 1) ?? ""
  }

  async function sessionFor(request: Request) {
    const token = cookie(request)
    const session = sessions.get(token)
    if (!session || session.expiresAt <= now()) {
      sessions.delete(token)
      return
    }
    try {
      if (!await options.eligible(session.wallet, session.agentId)) {
        sessions.delete(token)
        return
      }
    } catch {
      return json(503, { error: "account_verification_unavailable" })
    }
    if (sessions.get(token) === session && session.expiresAt > now()) return session
  }

  const handle = async (request: Request) => {
    const url = new URL(request.url)
    if (url.origin !== origin || url.search) return json(404, { error: "not_found" })
    const action = url.pathname
    if (request.method !== "GET" && request.headers.get("origin") !== origin) {
      return json(403, { error: "origin_required" })
    }
    const token = cookie(request)
    if (action === base && request.method === "DELETE") {
      sessions.delete(token)
      return json(200, { authenticated: false }, { "set-cookie": `${name}=; Max-Age=0; ${flags}` })
    }
    if (action === base && request.method === "GET") {
      const session = await sessionFor(request)
      if (session instanceof Response) return session
      if (!session) return json(401, { error: "account_verification_required" })
      return json(200, { ...session, history: options.history(session.wallet),
        businessOwner: options.businessOwner?.(session.wallet, session.agentId) ?? false })
    }
    if (action === base + "/challenge" && request.method === "POST") {
      const input = await request.json().catch(() => null) as { wallet?: unknown } | null
      if (typeof input?.wallet !== "string" || !isAddress(input.wallet)) return json(400, { error: "invalid_wallet" })
      prune(challenges, (key) => challenges.delete(key))
      if (challenges.size >= maxChallenges) return json(429, { error: "account_verification_busy" })
      const nonce = randomBytes(32).toString("hex")
      const expiresAt = now() + challengeMs
      const body = JSON.stringify({ purpose: "HumanSignal account login", origin, chainId: 42220,
        wallet: input.wallet.toLowerCase(), nonce, expiresAt })
      challenges.set(nonce, { body, expiresAt })
      return json(200, { body })
    }
    if (action === base + "/login" && request.method === "POST") {
      const body = await request.clone().text()
      let input: { nonce?: string; wallet?: string } | null
      try { input = JSON.parse(body) } catch { input = null }
      const challenge = typeof input?.nonce === "string" ? challenges.get(input.nonce) : undefined
      if (!input?.nonce || !challenge || challenge.expiresAt <= now() || challenge.body !== body ||
          request.headers.get("x-self-agent-address")?.toLowerCase() !== input.wallet) {
        return json(401, { error: "invalid_account_challenge" })
      }
      // Reserve the nonce before any asynchronous signature or registry work.
      challenges.delete(input.nonce)
      const identity = await authenticate(request, options, 1024)
      if (identity instanceof Response) return identity
      if (challenge.expiresAt <= now() || identity.payer !== input.wallet || !identity.agentId) {
        return json(401, { error: "invalid_account_challenge" })
      }
      prune(sessions, (key) => sessions.delete(key))
      sessions.delete(token)
      if (sessions.size >= maxSessions) return json(429, { error: "account_verification_busy" })
      const value = randomBytes(32).toString("hex")
      sessions.set(value, { wallet: identity.payer as Address, agentId: String(identity.agentId), expiresAt: now() + sessionMs })
      return json(200, { authenticated: true }, { "set-cookie": `${name}=${value}; Max-Age=${sessionMs / 1000}; ${flags}` })
    }
    return json(404, { error: "not_found" })
  }
  return Object.assign(handle, { sessionFor })
}
