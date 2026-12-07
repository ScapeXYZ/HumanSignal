import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { isAddress, isHash, type Address, type Hash } from "viem"
import { campaignPurchaseNonce, json, type TransferEvidence, UUID } from "./service.js"
import type { openStore } from "./store.js"
import type { createBusinessAccessHandler } from "./business-access.js"

const pages = new Set(["/", "/demo", "/account", "/business", "/workspace", "/participate", "/report", "/proof"])
const assets = new Map([
  ["/assets/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/assets/account.js", ["account.js", "text/javascript; charset=utf-8"]],
  ["/assets/participant-self.js", ["participant-self.js", "text/javascript; charset=utf-8"]],
  ["/assets/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/assets/geist.woff2", ["geist.woff2", "font/woff2"]],
  ["/assets/rice.jpg", ["rice.jpg", "image/jpeg"]],
])
const versionedAsset = /^\/assets\/([a-f0-9]{64})\/([\w.-]+)$/
const cookieName = "humansignal_operator"
const sessionSeconds = 8 * 60 * 60
const loginAttemptsPerMinute = 5
const loginWindowMs = 60_000
export const WEB_CONTROL_BODY_BYTES = 1024
const operatorRoute = /^\/ui\/operator(\/campaigns(?:\/([^/]+)(?:\/(state))?)?)$/
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
const participantPolicy = policy.replace("img-src 'self'", "img-src 'self' blob:")
  .replace("connect-src 'self'", "connect-src 'self' https://forno.celo.org https://agent-api.self.xyz")

export function isWebPath(path: string) {
  return pages.has(path) || assets.has(path) || versionedAsset.test(path) || path.startsWith("/ui/")
}

export interface PublicReceipt {
  campaignId: string
  requestId: string
  payer: Address
  transaction: Hash
}

interface WebOptions {
  origin: string
  operatorToken?: string
  password?: string
  campaign: (request: Request) => Promise<Response>
  verifyReceipt: (receipt: PublicReceipt) => Promise<boolean>
  account?: (request: Request) => Promise<Response>
  business?: (request: Request) => Promise<Response>
  businessAccess?: ReturnType<typeof createBusinessAccessHandler>
  demo?: (request: Request) => Promise<Response>
}

const digest = (value: string) => createHash("sha256").update(value).digest()

export function createWebHandler(options: WebOptions) {
  const { origin, operatorToken, password } = options
  const workspaceEnabled = Boolean(operatorToken && password && /^[0-9a-f]{64}$/i.test(password) &&
    password.toLowerCase() !== operatorToken.toLowerCase())
  const passwordDigest = workspaceEnabled ? digest(password!) : undefined
  const cookieFlags = `Path=/; HttpOnly; SameSite=Strict${origin.startsWith("https:") ? "; Secure" : ""}`
  let session: { token: string; expires: number } | undefined
  const loginAttempts: number[] = []
  const revisionFile = new URL("../web/asset-revision.txt", import.meta.url)
  const revision = existsSync(revisionFile) ? readFileSync(revisionFile, "utf8").trim() : ""

  return async function handleWeb(request: Request) {
    const url = new URL(request.url)
    if (url.origin !== origin) return json(404, { error: "not_found" })
    const { pathname } = url
    const versioned = versionedAsset.exec(pathname)
    const staticAsset = assets.get(versioned ? `/assets/${versioned[2]}` : pathname)
    if (versioned && (versioned[1] !== revision || !staticAsset)) return json(404, { error: "not_found" })
    if (pages.has(pathname) || staticAsset) {
      if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: "method_not_allowed" })
      const [file, contentType] = staticAsset ?? ["index.html", "text/html; charset=utf-8"]
      const asset = new URL(`../web/${file}`, import.meta.url)
      const page = pathname === "/business" ? "/workspace" : pathname
      const bytes = request.method === "HEAD" ? null : pages.has(pathname)
        ? readFileSync(asset, "utf8").replace(/<section data-page="([^"]+)"([^>]*)>/g, (_, route, attrs) =>
          `<section data-page="${route}"${attrs.replace(/ hidden$/, "")}${route === page ? "" : " hidden"}>`)
          .replace("<!-- account-entry -->", pathname === "/account"
            ? `<script type="module" src="/assets/${revision ? revision + "/" : ""}account.js"></script>` : "")
        : new Uint8Array(readFileSync(asset))
      return new Response(bytes, { headers: {
        "content-type": contentType,
        "content-security-policy": pathname === "/participate" || pathname === "/account" ? participantPolicy : policy,
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
        "cache-control": versioned ? "public, max-age=31536000, immutable, no-transform" : "no-store, no-transform",
      } })
    }

    if (pathname === "/ui/demo") return options.demo?.(request) ?? json(404, { error: "not_found" })
    if (pathname === "/ui/account/business-access") {
      return options.businessAccess?.applicant(request) ?? json(404, { error: "not_found" })
    }
    if (pathname === "/ui/account" || pathname.startsWith("/ui/account/")) {
      return options.account ? options.account(request) : json(404, { error: "not_found" })
    }
    if (pathname.startsWith("/ui/business/")) {
      return options.business ? options.business(request) : json(404, { error: "not_found" })
    }
    if (url.search) return json(404, { error: "not_found" })
    const mutates = request.method !== "GET"
    if (mutates && request.headers.get("origin") !== origin) return json(403, { error: "origin_required" })
    const sessionCookie = (request.headers.get("cookie") ?? "").split(";").map((part) => part.trim())
      .find((part) => part.startsWith(cookieName + "="))?.slice(cookieName.length + 1)
    const signedIn = Boolean(session && session.expires > Date.now() && session.token === sessionCookie)

    if (pathname === "/ui/session") {
      if (request.method === "GET") return json(200, { enabled: workspaceEnabled, signedIn })
      if (request.method === "DELETE") {
        if (signedIn) session = undefined
        return json(200, { signedIn: false }, { "set-cookie": `${cookieName}=; Max-Age=0; ${cookieFlags}` })
      }
      if (request.method !== "POST") return json(405, { error: "method_not_allowed" })
      if (!passwordDigest) return json(503, { error: "workspace_unconfigured" })
      // One shared bounded budget. Reserve before awaiting the body so concurrent
      // attempts cannot pass the check together. Client-supplied IPs are irrelevant.
      const now = performance.now()
      while (loginAttempts.length && now - loginAttempts[0] >= loginWindowMs) loginAttempts.shift()
      if (loginAttempts.length >= loginAttemptsPerMinute) return json(401, { error: "invalid_workspace_password" })
      loginAttempts.push(now)
      const body = await request.json().catch(() => null) as { password?: unknown } | null
      if (typeof body?.password !== "string" || body.password.length !== 64 ||
          !timingSafeEqual(passwordDigest, digest(body.password))) return json(401, { error: "invalid_workspace_password" })
      session = { token: randomBytes(32).toString("hex"), expires: Date.now() + sessionSeconds * 1000 }
      return json(200, { enabled: true, signedIn: true }, {
        "set-cookie": `${cookieName}=${session.token}; Max-Age=${sessionSeconds}; ${cookieFlags}`,
      })
    }

    if (pathname === "/ui/receipt" && request.method === "POST") {
      const body = await request.json().catch(() => null) as Partial<PublicReceipt> | null
      if (typeof body?.campaignId !== "string" || !UUID.test(body.campaignId) ||
          typeof body.requestId !== "string" || !UUID.test(body.requestId) ||
          typeof body.payer !== "string" || !isAddress(body.payer) ||
          typeof body.transaction !== "string" || !isHash(body.transaction)) {
        return json(400, { error: "invalid_receipt_reference" })
      }
      try {
        const verified = await options.verifyReceipt({
          campaignId: body.campaignId.toLowerCase(), requestId: body.requestId.toLowerCase(),
          payer: body.payer, transaction: body.transaction,
        })
        return verified ? json(200, { verified }) : json(404, { error: "receipt_not_found" })
      } catch {
        return json(503, { error: "receipt_unavailable" })
      }
    }

    const onboarding = /^\/ui\/operator\/business-access(?:\/([^/]+))?$/.exec(pathname)
    if (onboarding) {
      if (!workspaceEnabled) return json(503, { error: "workspace_unconfigured" })
      if (!signedIn) return json(401, { error: "workspace_sign_in_required" })
      return options.businessAccess?.review(request, onboarding[1]) ?? json(404, { error: "not_found" })
    }
    const route = operatorRoute.exec(pathname)
    if (!route || (route[2] && !UUID.test(route[2]))) return json(404, { error: "not_found" })
    if (!workspaceEnabled) return json(503, { error: "workspace_unconfigured" })
    if (!signedIn) return json(401, { error: "workspace_sign_in_required" })
    const method = route[2] && !route[3] || !route[2] && request.method === "GET" ? "GET" : "POST"
    if (request.method !== method) return json(405, { error: "method_not_allowed" })
    return options.campaign(new Request(new URL(route[1].toLowerCase(), origin), {
      method, headers: { authorization: `Bearer ${operatorToken}`, "content-type": "application/json" },
      body: method === "POST" ? await request.arrayBuffer() : undefined,
    }))
  }
}

export function createWebReceiptVerifier(
  store: ReturnType<typeof openStore>, confirm: (evidence: TransferEvidence) => Promise<void>,
) {
  return async ({ campaignId, requestId, payer, transaction }: PublicReceipt) => {
    const buyer = payer.toLowerCase() as Address
    const purchase = store.get(buyer, requestId)
    if (!purchase || purchase.state !== "completed" || !purchase.receipt ||
        purchase.nonce !== campaignPurchaseNonce(`/campaigns/${campaignId}/report`, requestId, buyer, purchase.payTo)) return false
    const receipt = JSON.parse(purchase.receipt) as { transaction?: string }
    if (receipt.transaction?.toLowerCase() !== transaction.toLowerCase()) return false
    await confirm({ transaction, payer: buyer, payTo: purchase.payTo as Address, nonce: purchase.nonce as Hash })
    return true
  }
}
