import { createHash } from "node:crypto"
import type { SelfAgentVerifier } from "@selfxyz/agent-sdk"
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http"
import type { FacilitatorClient, x402ResourceServer } from "@x402/core/server"
import { SettleError, type PaymentPayload, type SettleResponse } from "@x402/core/types"
import { isAddress, type Address, type Hex } from "viem"
import type { openStore, Purchase } from "./store.js"

export const NETWORK = "eip155:42220"
export const PRICE = {
  amount: "10000",
  asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
  extra: { name: "USDC", version: "2" },
} as const
export const MAX_BODY_BYTES = 4096
export const TOPIC = "celo-network-snapshot"
const HASH = /^0x[0-9a-f]{64}$/i
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const CAMPAIGN_NONCE_PREFIX = "0x48534d504149474e"

export function campaignPurchaseNonce(resourcePath: string, requestId: string, payer: string, payTo: string): Hex {
  const digest = createHash("sha256").update(JSON.stringify([
    "humansignal-campaign-report-v1", NETWORK, PRICE.asset, PRICE.amount,
    resourcePath, requestId, payer.toLowerCase(), payTo.toLowerCase(),
  ])).digest("hex")
  return `${CAMPAIGN_NONCE_PREFIX}${digest.slice(0, 48)}`
}

export interface TransferEvidence {
  transaction: Hex
  payer: Address
  payTo: Address
  nonce: Hex
}

export interface IdentityOptions {
  store: ReturnType<typeof openStore>
  verifySelf: (input: Parameters<SelfAgentVerifier["verify"]>[0]) =>
    Promise<Pick<Awaited<ReturnType<SelfAgentVerifier["verify"]>>, "valid" | "agentAddress" | "agentId">>
}

interface ServiceOptions extends IdentityOptions {
  resourceUrl: string
  payTo: Address
  payment: x402ResourceServer
  campaign?: { id: string; settle: FacilitatorClient["settle"] }
  research: () => Promise<Record<string, unknown>>
  confirm: (evidence: TransferEvidence) => Promise<void>
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { "cache-control": "private, no-store", ...headers } })
}

export async function authenticate(request: Request, options: IdentityOptions, maxBytes = MAX_BODY_BYTES) {
  const signature = request.headers.get("x-self-agent-signature")
  const timestamp = request.headers.get("x-self-agent-timestamp")
  const address = request.headers.get("x-self-agent-address")
  if (!signature || !timestamp || !/^\d{13}$/.test(timestamp) ||
      Math.abs(Date.now() - Number(timestamp)) > 300_000 || !address ||
      !isAddress(address, { strict: false }) || request.headers.has("x-self-agent-keytype")) {
    return json(401, { error: "self_authentication_required" })
  }
  const bytes = await request.arrayBuffer()
  if (bytes.byteLength > maxBytes) return json(413, { error: "request_too_large" })
  let body: string
  try {
    body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return json(401, { error: "invalid_signed_body" })
  }
  let identity
  try {
    identity = await options.verifySelf({
      signature, timestamp, method: request.method, url: new URL(request.url).pathname, body,
    })
  } catch {
    return json(503, { error: "self_verification_unavailable" })
  }
  const payer = identity.agentAddress.toLowerCase()
  if (!identity.valid || payer !== address.toLowerCase() || !options.store.recordSignature(signature, timestamp)) {
    return json(401, { error: "self_authentication_failed" })
  }
  return { body, bytes, payer, agentId: identity.agentId }
}

function readAuthorization(payload: PaymentPayload) {
  const authorization = payload?.payload?.authorization as { from?: unknown; nonce?: unknown } | undefined
  if (typeof authorization?.from !== "string" || !isAddress(authorization.from, { strict: false }) ||
      typeof authorization.nonce !== "string" || !HASH.test(authorization.nonce)) return
  return { payer: authorization.from.toLowerCase(), nonce: authorization.nonce.toLowerCase() }
}

export function createResearchHandler(options: ServiceOptions) {
  const { store, payment } = options
  const payTo = options.payTo.toLowerCase() as Address
  const campaign = options.campaign?.id
  const pathname = campaign ? `/campaigns/${campaign}/report` : "/research"

  async function deliver(purchase: Purchase) {
    const { id, payer, nonce, report, receipt } = purchase
    if (!report || !receipt) return json(409, { error: "purchase_held", requestId: id })
    const settlement = JSON.parse(receipt) as SettleResponse
    if (purchase.state === "confirming") {
      try {
        await options.confirm({
          transaction: settlement.transaction as Hex, payer: payer as Address,
          payTo: purchase.payTo as Address, nonce: nonce as Hex,
        })
      } catch {
        return json(503, { error: "settlement_confirmation_pending", requestId: id })
      }
      store.complete(payer, id)
    }
    return json(200, { requestId: id, report: JSON.parse(report) }, {
      "payment-response": encodePaymentResponseHeader({
        success: true, transaction: settlement.transaction, network: NETWORK, payer, amount: PRICE.amount,
      }),
    })
  }

  return async (request: Request): Promise<Response> => {
    const requestUrl = new URL(request.url)
    if (requestUrl.pathname !== pathname || requestUrl.search) return json(404, { error: "not_found" })
    if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { allow: "POST" })

    const identity = await authenticate(request, options)
    if (identity instanceof Response) return identity
    const { body, bytes, payer } = identity

    let input: { requestId?: unknown; topic?: unknown; campaignId?: unknown } | null
    try {
      input = JSON.parse(body)
    } catch {
      return json(400, { error: "invalid_json" })
    }
    if (typeof input?.requestId !== "string" || !UUID.test(input.requestId) ||
        (campaign ? input.campaignId !== campaign : input.topic !== TOPIC)) {
      return json(400, campaign ? { error: "invalid_research_request" } : { error: "invalid_research_request", topic: TOPIC })
    }
    const id = input.requestId.toLowerCase()
    const digest = createHash("sha256")
    if (campaign) digest.update(pathname).update("\0")
    const bodyHash = digest.update(new Uint8Array(bytes)).digest("hex")
    const existing = store.get(payer, id)
    if (campaign && existing && existing.bodyHash !== bodyHash) return json(409, { error: "request_id_conflict" })
    const requirements = await payment.buildPaymentRequirements({
      scheme: "exact", network: NETWORK, payTo: existing?.payTo ?? payTo,
      price: PRICE, maxTimeoutSeconds: 300,
    })
    const challenge = async (reason?: string) => {
      const required = await payment.createPaymentRequiredResponse(requirements, {
        url: options.resourceUrl, description: campaign ? "HumanSignal research campaign report" :
          "HumanSignal integration probe: finalized Celo block snapshot",
        mimeType: "application/json",
      }, reason)
      return json(402, required, { "payment-required": encodePaymentRequiredHeader(required) })
    }
    const header = request.headers.get("payment-signature")
    if (!header) return challenge()

    let payload: PaymentPayload
    try {
      payload = decodePaymentSignatureHeader(header)
    } catch {
      return challenge("invalid_payment_header")
    }
    const authorization = readAuthorization(payload)
    if (payload?.x402Version !== 2 || !payload.accepted || !authorization) {
      return challenge("invalid_payment_payload")
    }
    const selected = payment.findMatchingRequirements(requirements, payload)
    if (!selected) return challenge("payment_requirements_mismatch")
    if (authorization.payer !== payer) return json(403, { error: "self_payer_mismatch" })
    if (campaign ? authorization.nonce !== campaignPurchaseNonce(pathname, id, payer, selected.payTo) :
      authorization.nonce.startsWith(CAMPAIGN_NONCE_PREFIX)) {
      return json(403, { error: "payment_resource_mismatch" })
    }

    if (existing) {
      if (existing.bodyHash !== bodyHash) return json(409, { error: "request_id_conflict" })
      if (existing.state === "completed" || existing.state === "confirming") return deliver(existing)
      return json(409, { error: "purchase_held", requestId: id })
    }
    let verified
    try {
      verified = await payment.verifyPayment(payload, selected)
    } catch {
      return json(503, { error: "payment_verification_unavailable" })
    }
    if (!verified.isValid) return challenge("payment_verification_failed")
    if (verified.payer?.toLowerCase() !== payer) return json(403, { error: "self_payer_mismatch" })
    if (!store.claim(payer, id, bodyHash, authorization.nonce, payTo)) {
      return json(409, { error: "purchase_or_authorization_already_reserved", requestId: id })
    }
    let report: string
    try {
      report = JSON.stringify(await options.research())
    } catch {
      store.release(payer, id)
      return json(503, { error: "research_unavailable", requestId: id })
    }
    if (!store.prepare(payer, id, report)) return json(409, { error: "purchase_held", requestId: id })

    let settlement: SettleResponse
    try {
      settlement = options.campaign
        ? await options.campaign.settle(payload, selected)
        : await payment.settlePayment(payload, selected)
    } catch (error) {
      if (!(error instanceof SettleError)) {
        store.review(payer, id, "facilitator_settle_exception")
        return json(502, { error: "settlement_unconfirmed", requestId: id })
      }
      settlement = {
        success: false, errorReason: error.errorReason, transaction: error.transaction,
        network: error.network, payer: error.payer,
      }
    }
    if ((!settlement.success && settlement.errorReason !== "settlement_pending") ||
        settlement.network !== NETWORK ||
        (settlement.payer !== undefined && settlement.payer.toLowerCase() !== payer) ||
        !HASH.test(settlement.transaction)) {
      store.review(payer, id, JSON.stringify({
        reason: settlement.errorReason ?? "unexpected_settlement_response",
        transaction: HASH.test(settlement.transaction) ? settlement.transaction : null,
      }))
      return json(502, { error: "settlement_unconfirmed", requestId: id })
    }
    store.observe(payer, id, JSON.stringify(settlement))
    const purchase = store.get(payer, id)
    if (!purchase) return json(503, { error: "purchase_state_unavailable", requestId: id })
    return deliver(purchase)
  }
}
