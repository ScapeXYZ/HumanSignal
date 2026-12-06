import { readFile } from "node:fs/promises"
import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from "@x402/fetch"
import { ExactEvmScheme } from "@x402/evm/exact/client"
import { isAddress, zeroAddress, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { NETWORK, PRICE, TOPIC, UUID } from "./service.js"
import { createSignedFetch } from "./signed-fetch.js"
import { campaignPaymentScheme } from "./campaign-payment.js"

const [, , requestId, suppliedCampaign] = process.argv
if (!requestId || !UUID.test(requestId)) {
  throw new Error("Supply a UUID v4 request ID and reuse it for retries")
}
if (suppliedCampaign && !UUID.test(suppliedCampaign)) throw new Error("Supply a UUID v4 campaign ID")
const id = requestId.toLowerCase()
const campaignId = suppliedCampaign?.toLowerCase()
const url = new URL(process.env.RESEARCH_URL ?? "http://127.0.0.1:3000/research")
if (url.pathname !== "/research" || url.search || url.hash || url.username || url.password ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))) {
  throw new Error("RESEARCH_URL must be the HTTPS research endpoint or the local loopback URL")
}
const keyPath = process.env.BUYER_KEY_FILE
const expectedPayTo = process.env.SELLER_PAY_TO
if (!keyPath || !expectedPayTo || !isAddress(expectedPayTo) || expectedPayTo === zeroAddress) {
  throw new Error("Set BUYER_KEY_FILE and the expected nonzero SELLER_PAY_TO")
}
const key = (await readFile(keyPath, "utf8")).trim()
if (!/^0x[0-9a-f]{64}$/i.test(key)) throw new Error("Invalid buyer key file format")
const account = privateKeyToAccount(key as Hex)
if (campaignId) url.pathname = `/campaigns/${campaignId}/report`

const scheme = campaignId ? campaignPaymentScheme(account, url.pathname, id) : new ExactEvmScheme(account)
const client = new x402Client().register(NETWORK, scheme)
client.registerPolicy((version, requirements) => version === 2 ? requirements.filter((terms) =>
  terms.scheme === "exact" && terms.network === NETWORK && terms.amount === PRICE.amount &&
  terms.asset.toLowerCase() === PRICE.asset.toLowerCase() &&
  terms.payTo.toLowerCase() === expectedPayTo.toLowerCase() &&
  terms.extra?.name === PRICE.extra.name && terms.extra?.version === PRICE.extra.version &&
  (terms.extra.assetTransferMethod === undefined || terms.extra.assetTransferMethod === "eip3009") &&
  terms.maxTimeoutSeconds <= 300,
) : [])

const payFetch = wrapFetchWithPayment(createSignedFetch(key), client)
const result = await payFetch(url, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify(campaignId ? { requestId: id, campaignId } : { requestId: id, topic: TOPIC }),
})
const header = result.headers.get("payment-response")
console.log(JSON.stringify({
  status: result.status,
  body: await result.json(),
  receipt: header ? decodePaymentResponseHeader(header) : null,
}, null, 2))
if (!result.ok || !header) process.exitCode = 1

