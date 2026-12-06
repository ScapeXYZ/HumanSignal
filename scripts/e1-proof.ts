import { readFile } from "node:fs/promises"
import { NETWORKS } from "@selfxyz/agent-sdk"
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http"
import type { ExactEIP3009Payload } from "@x402/evm"
import { ExactEvmScheme } from "@x402/evm/exact/client"
import { x402Client } from "@x402/fetch"
import { createPublicClient, type Hex, getAddress, http, isHash, pad, parseAbi, zeroAddress } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { celo } from "viem/chains"
import { matchesPaymentReceipt } from "../src/celo.js"
import { campaignPaymentScheme } from "../src/campaign-payment.js"
import { NETWORK, PRICE, TOPIC, UUID } from "../src/service.js"
import { createSignedFetch } from "../src/signed-fetch.js"

const [requestId, campaign, flag, ...extra] = process.argv.slice(2)
if (!requestId || !UUID.test(requestId) || !campaign || (campaign !== "probe" && !UUID.test(campaign)) ||
    (flag && flag !== "--pay") || extra.length) {
  throw new Error("Usage: e1-proof.ts <purchase UUID> <campaign UUID|probe> [--pay]")
}
const id = requestId.toLowerCase()
const campaignId = campaign === "probe" ? undefined : campaign.toLowerCase()
const url = new URL(process.env.RESEARCH_URL ?? "http://127.0.0.1:3000/research")
if (url.pathname !== "/research" || url.search || url.hash || url.username || url.password ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))) {
  throw new Error("Set RESEARCH_URL to the seller's HTTPS or loopback probe URL")
}
if (campaignId) url.pathname = `/campaigns/${campaignId}/report`

const payTo = getAddress(process.env.SELLER_PAY_TO ?? "")
if (payTo === zeroAddress || payTo !== getAddress(process.env.LOOPS_PAY_TO ?? "")) {
  throw new Error("SELLER_PAY_TO must equal the PayTo recorded on the HumanSignal Loops entry")
}
const keyFile = process.env.BUYER_KEY_FILE
if (!keyFile) throw new Error("Set BUYER_KEY_FILE")
const key = (await readFile(keyFile, "utf8")).trim()
if (!/^0x[0-9a-f]{64}$/i.test(key)) throw new Error("Invalid buyer key file")
const account = privateKeyToAccount(key as Hex)
if (account.address !== getAddress(process.env.E1_BUYER_ADDRESS ?? "0x6F028ad68C888845B06f70033d7797a186811F77")) {
  throw new Error("BUYER_KEY_FILE does not match the expected Self agent address")
}

const chain = createPublicClient({ chain: celo, transport: http(process.env.E1_EVIDENCE_RPC_URL) })
if (await chain.getChainId() !== celo.id) throw new Error("Evidence RPC is not Celo mainnet")
const selfRegistry = getAddress(NETWORKS.mainnet.registryAddress)
const selfAbi = parseAbi([
  "function getAgentId(bytes32) view returns (uint256)",
  "function isVerifiedAgent(bytes32) view returns (bool)",
  "function isProofFresh(uint256) view returns (bool)",
  "function getProofProvider(uint256) view returns (address)",
  "function selfProofProvider() view returns (address)",
])
const agentKey = pad(account.address)
const agentId = await chain.readContract({ address: selfRegistry, abi: selfAbi, functionName: "getAgentId", args: [agentKey] })
const registry = { address: selfRegistry, abi: selfAbi } as const
const [verified, fresh, provider, expectedProvider, balance] = await Promise.all([
  chain.readContract({ ...registry, functionName: "isVerifiedAgent", args: [agentKey] }),
  chain.readContract({ ...registry, functionName: "isProofFresh", args: [agentId] }),
  chain.readContract({ ...registry, functionName: "getProofProvider", args: [agentId] }),
  chain.readContract({ ...registry, functionName: "selfProofProvider" }),
  chain.readContract({
    address: PRICE.asset, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]),
    functionName: "balanceOf", args: [account.address],
  }),
])
if (agentId !== BigInt(process.env.E1_SELF_AGENT_ID ?? "280") || !verified || !fresh || provider !== expectedProvider) {
  throw new Error("Self registry evidence does not match the expected fresh verified agent")
}
console.log(JSON.stringify({
  requestId: id, ...(campaignId ? { campaignId } : { evidenceType: "Celo integration probe" }),
  agentId: agentId.toString(), buyer: account.address, payTo, buyerUSDCAtomic: balance.toString(),
}))

const body = JSON.stringify(campaignId ? { requestId: id, campaignId } : { requestId: id, topic: TOPIC })
const request = { method: "POST", body, headers: { "content-type": "application/json" }, redirect: "error" } as const
const unsigned = await fetch(url, { ...request, signal: AbortSignal.timeout(15_000) })
if (unsigned.status !== 401 || unsigned.headers.has("payment-required")) throw new Error("Expected unsigned 401 without quote")
console.log("401 unsigned; no payment quote")

const signedFetch = createSignedFetch(key)
const unpaid = await signedFetch(url, request)
const challenge = unpaid.headers.get("payment-required")
if (unpaid.status !== 402 || !challenge) throw new Error(`Expected Self-verified 402; got ${unpaid.status}`)
const required = decodePaymentRequiredHeader(challenge)
const terms = required.accepts.filter((item) => item.network === NETWORK && item.scheme === "exact" &&
  item.amount === PRICE.amount && item.asset.toLowerCase() === PRICE.asset.toLowerCase() &&
  item.payTo.toLowerCase() === payTo.toLowerCase() && item.extra?.name === PRICE.extra.name &&
  item.extra?.version === PRICE.extra.version && item.maxTimeoutSeconds > 0 && item.maxTimeoutSeconds <= 300 &&
  (item.extra?.assetTransferMethod === undefined || item.extra.assetTransferMethod === "eip3009"))
if (required.x402Version !== 2 || required.resource?.url !== url.href || terms.length !== 1) {
  throw new Error("Quote does not bind the expected resource, USDC amount and Loops PayTo")
}
console.log("402 Self verified; quote matches Loops PayTo and 0.01 Celo USDC")
if (flag === "--pay") {
  if (balance < BigInt(PRICE.amount)) throw new Error("Buyer balance is below 0.01 USDC")
  const scheme = campaignId ? campaignPaymentScheme(account, url.pathname, id) : new ExactEvmScheme(account)
  const client = new x402Client().register(NETWORK, scheme)
  const payment = await client.createPaymentPayload({ ...required, accepts: terms })
  const authorization = (payment.payload as ExactEIP3009Payload).authorization
  if (getAddress(authorization.from) !== account.address || getAddress(authorization.to) !== payTo ||
      authorization.value !== PRICE.amount) throw new Error("Authorization does not match payer, PayTo and value")
  console.log(JSON.stringify({ requestId: id, authorizationNonce: authorization.nonce }))
  const paid = await signedFetch(url, { ...request, headers: {
    ...request.headers, "payment-signature": encodePaymentSignatureHeader(payment),
  } })
  const responseHeader = paid.headers.get("payment-response")
  if (paid.status !== 200 || !responseHeader) {
    throw new Error(`Paid request returned ${paid.status}. Hold purchase ${id} and reconcile before further payment.`)
  }
  const settlement = decodePaymentResponseHeader(responseHeader)
  if (!settlement.success || !isHash(settlement.transaction) || settlement.network !== NETWORK ||
      !settlement.payer || getAddress(settlement.payer) !== account.address || settlement.amount !== PRICE.amount) {
    throw new Error("Payment response does not match the expected settlement")
  }
  const receipt = await chain.getTransactionReceipt({ hash: settlement.transaction })
  if (!matchesPaymentReceipt(receipt, {
    transaction: settlement.transaction, payer: account.address, payTo, nonce: authorization.nonce,
  })) throw new Error("Independent Celo RPC did not find the matching USDC authorization and transfer")
  const result = await paid.json() as { requestId?: string; report?: { campaignId?: string; topic?: string } }
  if (result.requestId !== id || !result.report ||
      (campaignId ? result.report.campaignId !== campaignId : result.report.topic !== TOPIC)) {
    throw new Error("The paid response does not match the requested report")
  }
  console.log(JSON.stringify({
    status: 200, requestId: id, transaction: receipt.transactionHash, block: receipt.blockNumber.toString(),
    payer: account.address, payTo, amountUSDCAtomic: PRICE.amount,
    explorer: `https://celoscan.io/tx/${receipt.transactionHash}`,
  }, null, 2))
}
