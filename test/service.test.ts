import assert from "node:assert/strict"
import { test } from "node:test"
import { DatabaseSync } from "node:sqlite"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { once } from "node:events"
import { mkdtempSync, unlinkSync, rmdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { x402ResourceServer, type FacilitatorClient } from "@x402/core/server"
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http"
import { wrapFetchWithPayment, x402Client } from "@x402/fetch"
import { SelfAgent, SelfAgentVerifier } from "@selfxyz/agent-sdk"
import { encodeAbiParameters, encodeEventTopics, toFunctionSelector, type TransactionReceipt } from "viem"
import { ExactEvmScheme as ClientScheme } from "@x402/evm/exact/client"
import { ExactEvmScheme as ServerScheme } from "@x402/evm/exact/server"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { openStore } from "../src/store.js"
import { createSignedFetch } from "../src/signed-fetch.js"
import { createResearchHandler, NETWORK, PRICE, type TransferEvidence } from "../src/service.js"
import { matchesPaymentReceipt, paymentEvents } from "../src/celo.js"

const buyerKey = generatePrivateKey()
const buyer = privateKeyToAccount(buyerKey)
const other = privateKeyToAccount(generatePrivateKey())
const payTo = privateKeyToAccount(generatePrivateKey()).address
const tx = `0x${"3".repeat(64)}` as const
const url = "https://seller.example/research"

async function fixture(options: {
  fails?: boolean; pending?: boolean; payer?: string; confirm?: () => Promise<void>; verifier?: SelfAgentVerifier
} = {}) {
  const calls = { verify: 0, settle: 0, research: 0, confirm: 0 }
  const facilitator: FacilitatorClient = {
    async getSupported() {
      return { kinds: [{ x402Version: 2, network: NETWORK, scheme: "exact" }], extensions: [], signers: {} }
    },
    async verify() {
      calls.verify++
      return { isValid: true, payer: options.payer ?? buyer.address }
    },
    async settle() {
      calls.settle++
      return {
        success: !options.fails && !options.pending, transaction: options.fails ? "" : tx,
        errorReason: options.pending ? "settlement_pending" : undefined,
        network: NETWORK, payer: buyer.address,
      }
    },
  }
  const payment = new x402ResourceServer(facilitator).register(NETWORK, new ServerScheme())
  await payment.initialize()
  const db = new DatabaseSync(":memory:")
  const store = openStore(db)
  const app = createResearchHandler({
    resourceUrl: url, payTo, payment, store,
    async verifySelf(input) {
      if (options.verifier) return options.verifier.verify(input)
      return { valid: input.signature !== "invalid", agentAddress: buyer.address, agentId: 1n }
    },
    async research() {
      calls.research++
      return { evidenceMode: "simulated", blockNumber: "123" }
    },
    async confirm() {
      calls.confirm++
      await options.confirm?.()
    },
  })
  const body = JSON.stringify({ requestId: randomUUID(), topic: "celo-network-snapshot" })
  function request(signature?: string, paymentHeader?: string, content = body, timestamp = String(Date.now())) {
    const headers = new Headers({ "content-type": "application/json" })
    if (signature) {
      headers.set("x-self-agent-signature", signature)
      headers.set("x-self-agent-address", buyer.address)
      headers.set("x-self-agent-timestamp", timestamp)
    }
    if (paymentHeader) headers.set("payment-signature", paymentHeader)
    return app(new Request(url, { method: "POST", headers, body: content }))
  }
  async function authorize(account = buyer) {
    const challenge = await request(randomUUID())
    const required = decodePaymentRequiredHeader(challenge.headers.get("payment-required")!)
    const client = new x402Client().register(NETWORK, new ClientScheme(account))
    return encodePaymentSignatureHeader(await client.createPaymentPayload(required))
  }
  return { request, authorize, calls, db, body, app }
}

test("simulated registry and facilitator: official Self and x402 buyer complete both HTTP attempts", async (t) => {
  const uint = (value: bigint) => encodeAbiParameters([{ type: "uint256" }], [value])
  const yes = encodeAbiParameters([{ type: "bool" }], [true])
  const provider = encodeAbiParameters([{ type: "address" }], [payTo])
  const registry = new Map([
    [toFunctionSelector("isVerifiedAgent(bytes32)"), yes],
    [toFunctionSelector("getAgentId(bytes32)"), uint(1n)],
    [toFunctionSelector("isProofFresh(uint256)"), yes],
    [toFunctionSelector("proofExpiresAt(uint256)"), uint(BigInt(Math.floor(Date.now() / 1000) + 3600))],
    [toFunctionSelector("getHumanNullifier(uint256)"), uint(123n)],
    [toFunctionSelector("getAgentCountForHuman(uint256)"), uint(1n)],
    [toFunctionSelector("getProofProvider(uint256)"), provider],
    [toFunctionSelector("selfProofProvider()"), provider],
  ])
  type RpcCall = { id: number; method: string; params?: [{ data: string }] }
  function respond(call: RpcCall) {
    const result = call.method === "eth_chainId" ? "0xa4ec" :
      registry.get(call.params?.[0]?.data.slice(0, 10) as `0x${string}`)
    return {
      id: call.id, jsonrpc: "2.0",
      ...(result ? { result } : { error: { code: -32601, message: "Unmocked RPC call" } }),
    }
  }
  const mock = createServer(async (input, output) => {
    const chunks: Buffer[] = []
    for await (const chunk of input) chunks.push(chunk)
    const rpc = JSON.parse(Buffer.concat(chunks).toString())
    output.setHeader("content-type", "application/json")
    output.end(JSON.stringify(Array.isArray(rpc) ? rpc.map(respond) : respond(rpc)))
  }).listen(0, "127.0.0.1")
  t.after(() => mock.close())
  await once(mock, "listening")
  const address = mock.address()
  assert.ok(address && typeof address === "object")
  const verifier = new SelfAgentVerifier({ network: "mainnet", rpcUrl: `http://127.0.0.1:${address.port}` })
  const f = await fixture({ verifier })
  t.after(() => f.db.close())
  const signed = await new SelfAgent({ privateKey: buyerKey }).signRequest("POST", url, f.body)
  const direct = (body: string) => f.app(new Request(url, { method: "POST", body, headers: signed }))
  assert.equal((await direct(f.body + " ")).status, 401)
  assert.equal((await direct(f.body)).status, 402)
  assert.equal((await direct(f.body)).status, 401)

  const client = new x402Client().register(NETWORK, new ClientScheme(buyer))
  const timestamps: string[] = []
  const signing = createSignedFetch(buyerKey, async (input, init) => {
    const request = new Request(input, init)
    timestamps.push(request.headers.get("x-self-agent-timestamp")!)
    return f.app(request)
  })
  const paid = await wrapFetchWithPayment(signing, client)(url, { method: "POST", body: f.body })
  assert.equal(paid.status, 200)
  assert.equal(new Set(timestamps).size, 2)
  assert.equal((await paid.json()).report.evidenceMode, "simulated")
  assert.equal(f.calls.settle, 1)
})

test("simulated: missing or invalid Self authentication is denied before payment", async () => {
  const f = await fixture()
  assert.equal((await f.request()).status, 401)
  assert.equal((await f.request("invalid", "unparsed")).status, 401)
  assert.deepEqual(f.calls, { verify: 0, settle: 0, research: 0, confirm: 0 })
  f.db.close()
})

test("simulated: authenticated unpaid request receives a v2 mainnet challenge", async () => {
  const f = await fixture()
  const response = await f.request("first")
  assert.equal(response.status, 402)
  const challenge = decodePaymentRequiredHeader(response.headers.get("payment-required")!)
  assert.equal(challenge.x402Version, 2)
  assert.equal(challenge.accepts[0].network, NETWORK)
  assert.equal(challenge.accepts[0].amount, PRICE.amount)
  assert.equal(challenge.accepts[0].asset.toLowerCase(), PRICE.asset.toLowerCase())
  assert.equal(f.calls.research, 0)
  f.db.close()
})

test("simulated: both the authorization sender and verified facilitator payer must match", async () => {
  const f = await fixture({ payer: other.address })
  assert.equal((await f.request("wrong-sender", await f.authorize(other))).status, 403)
  assert.equal(f.calls.verify, 0)
  assert.equal((await f.request("wrong-payer", await f.authorize())).status, 403)
  assert.equal(f.calls.verify, 1)
  assert.equal(f.calls.settle, 0)
  f.db.close()
})

test("simulated: replay protection rejects reuse of a Self signature before payment", async () => {
  const f = await fixture()
  const timestamp = String(Date.now())
  assert.equal((await f.request("replayed", undefined, f.body, timestamp)).status, 402)
  assert.equal((await f.request("replayed", "unparsed", f.body, timestamp)).status, 401)
  assert.equal(f.calls.verify, 0)
  f.db.close()
})

test("simulated: replay and settlement state survive closing and reopening SQLite", () => {
  const directory = mkdtempSync(join(tmpdir(), "humansignal-test-"))
  const filename = join(directory, "purchases.sqlite")
  const id = randomUUID()
  let db = new DatabaseSync(filename)
  try {
    let store = openStore(db)
    assert.ok(store.recordSignature("signed", String(Date.now())))
    assert.ok(store.claim(buyer.address, id, "body-hash", "payment-nonce", payTo))
    assert.ok(store.prepare(buyer.address, id, '{"evidenceMode":"simulated"}'))
    store.observe(buyer.address, id, JSON.stringify({ success: true, transaction: tx }))
    db.close()
    db = new DatabaseSync(filename)
    store = openStore(db)
    assert.equal(store.recordSignature("signed", String(Date.now())), false)
    assert.equal(store.get(buyer.address, id)?.state, "confirming")
    assert.equal(store.claim(buyer.address, randomUUID(), "body-hash", "payment-nonce", payTo), false)
    store.complete(buyer.address, id)
    assert.equal(store.get(buyer.address, id)?.state, "completed")
  } finally {
    if (db.isOpen) db.close()
    unlinkSync(filename)
    rmdirSync(directory)
  }
})

test("simulated: concurrent and repeated purchases fulfill and settle at most once", async () => {
  const f = await fixture()
  const first = await f.authorize()
  const second = await f.authorize()
  const responses = await Promise.all([f.request("pay-1", first), f.request("pay-2", second)])
  assert.ok(responses.some((r) => r.status === 200))
  assert.ok(responses.every((r) => [200, 409].includes(r.status)))
  const recovered = await f.request("pay-retry", second)
  assert.equal(recovered.status, 200)
  assert.ok(recovered.headers.has("payment-response"))
  assert.equal((await recovered.json()).report.evidenceMode, "simulated")
  assert.equal(f.calls.settle, 1)
  assert.equal(f.calls.research, 1)
  assert.equal((await f.request("changed", second, f.body + " ")).status, 409)
  const otherRequest = JSON.stringify({ requestId: randomUUID(), topic: "celo-network-snapshot" })
  assert.equal((await f.request("reuse", first, otherRequest)).status, 409)
  assert.equal(f.calls.settle, 1)
  f.db.close()
})

test("simulated: failed settlement withholds report and blocks a second attempt", async () => {
  const f = await fixture({ fails: true })
  const response = await f.request("settle-fails", await f.authorize())
  assert.equal(response.status, 502)
  assert.equal(response.headers.has("payment-response"), false)
  assert.equal((await response.json()).report, undefined)
  assert.equal((await f.request("retry", await f.authorize())).status, 409)
  assert.equal(f.calls.settle, 1)
  assert.equal(f.calls.confirm, 0)
  f.db.close()
})

test("simulated: unconfirmed receipt withholds the report and retries only confirmation", async () => {
  let available = false
  const f = await fixture({ confirm: async () => { if (!available) throw new Error("RPC unavailable") } })
  const payment = await f.authorize()
  assert.equal((await f.request("first", payment)).status, 503)
  available = true
  assert.equal((await f.request("retry", payment)).status, 200)
  assert.equal(f.calls.settle, 1)
  assert.equal(f.calls.confirm, 2)
  f.db.close()
})

test("simulated: facilitator pending with a known hash can be confirmed without resettling on retry", async () => {
  let mined = false
  const f = await fixture({ pending: true, confirm: async () => { if (!mined) throw new Error("not mined") } })
  const first = await f.request("pending", await f.authorize())
  assert.equal(first.status, 503)
  assert.equal(first.headers.has("payment-response"), false)
  const priorSettleCalls = f.calls.settle
  mined = true
  const retried = await f.request("reconfirm", await f.authorize())
  assert.equal(retried.status, 200)
  const receipt = decodePaymentResponseHeader(retried.headers.get("payment-response")!)
  assert.equal(receipt.success, true)
  assert.equal(receipt.transaction, tx)
  assert.equal(f.calls.settle, priorSettleCalls)
  f.db.close()
})

test("simulated chain receipt: confirmation requires matching USDC payer, payee, amount and nonce", () => {
  const evidence: TransferEvidence = {
    transaction: tx, payer: buyer.address, payTo, nonce: `0x${"4".repeat(64)}`,
  }
  type MinedLog = TransactionReceipt["logs"][number]
  const log = {
    address: PRICE.asset, transactionHash: tx, blockHash: tx,
    transactionIndex: 0, blockNumber: 123n, removed: false,
  }
  const used: MinedLog = {
    ...log, logIndex: 0, data: "0x",
    topics: encodeEventTopics({
      abi: paymentEvents, eventName: "AuthorizationUsed", args: { authorizer: buyer.address, nonce: evidence.nonce },
    }) as MinedLog["topics"],
  }
  const transfer: MinedLog = {
    ...log, logIndex: 1, data: encodeAbiParameters([{ type: "uint256" }], [10_000n]),
    topics: encodeEventTopics({
      abi: paymentEvents, eventName: "Transfer", args: { from: buyer.address, to: payTo },
    }) as MinedLog["topics"],
  }
  const receipt = { status: "success", transactionHash: tx, logs: [used, transfer] } as const
  const candidate = { ...receipt, logs: [...receipt.logs] }
  assert.equal(matchesPaymentReceipt(candidate, evidence), true)
  assert.equal(matchesPaymentReceipt(candidate, { ...evidence, nonce: tx }), false)
  assert.equal(matchesPaymentReceipt(candidate, { ...evidence, payTo: other.address }), false)
  assert.equal(matchesPaymentReceipt(candidate, { ...evidence, payer: other.address }), false)
  assert.equal(matchesPaymentReceipt({ ...candidate, status: "reverted" }, evidence), false)
  const wrongAmount = { ...transfer, data: encodeAbiParameters([{ type: "uint256" }], [9_999n]) }
  assert.equal(matchesPaymentReceipt({ ...candidate, logs: [used, wrongAmount] }, evidence), false)
  const unrelatedTransfer = { ...transfer, logIndex: 2 }
  assert.equal(matchesPaymentReceipt({ ...candidate, logs: [used, wrongAmount, unrelatedTransfer] }, evidence), false)
})
