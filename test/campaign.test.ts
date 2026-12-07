import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { test, type TestContext } from "node:test"
import { mkdtempSync, rmSync, rmdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer } from "node:http"
import { once } from "node:events"
import { buildWalletFreeRegisterUserDataAscii, SelfAgentVerifier, signRegistrationChallenge } from "@selfxyz/agent-sdk"
import { x402ResourceServer, type FacilitatorClient } from "@x402/core/server"
import { decodePaymentRequiredHeader, decodePaymentSignatureHeader, encodePaymentSignatureHeader } from "@x402/core/http"
import { wrapFetchWithPayment, x402Client } from "@x402/fetch"
import { authorizationTypes, type ExactEIP3009Payload } from "@x402/evm"
import { ExactEvmScheme } from "@x402/evm/exact/server"
import { createPublicClient, encodeAbiParameters, http, recoverTypedDataAddress, toFunctionSelector, type Address, type Hex } from "viem"
import { celo } from "viem/chains"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { openCampaigns, parseCampaign, parseAnswers } from "../src/campaign.js"
import { createCampaignHandler } from "../src/campaign-http.js"
import { createBusinessHandler } from "../src/business.js"
import { campaignPaymentScheme } from "../src/campaign-payment.js"
import { createCeloEvidence } from "../src/celo.js"
import { createSignedFetch } from "../src/signed-fetch.js"
import { createResearchHandler, NETWORK, PRICE, TOPIC } from "../src/service.js"
import { reportDigest } from "../src/report-integrity.js"
import { openStore } from "../src/store.js"
import { openRewards } from "../src/rewards.js"
import { connectAgent, registrationLink, signedResponse } from "../web/participant-self.js"

function browserWallet(account: ReturnType<typeof privateKeyToAccount>) {
  return {
    async request({ method, params }: { method: string; params?: string[] }) {
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [account.address]
      assert.equal(method, "personal_sign")
      assert.equal(params?.[1], account.address)
      return account.signMessage({ message: { raw: params![0] as Hex } })
    },
  }
}

const rewardFunding = { wallet: "0x1111111111111111111111111111111111111111", block: 10n, balance: 1_000_000n } as const

test("campaign validates and reserves budget for every target participant", () => {
  assert.equal(parseCampaign({ objective: "Test", questions: ["Why?"], target: 2, reward: 50, budget: 99 }), undefined)
  assert.equal(parseCampaign({ objective: "Test", questions: ["Why?", " Why? "], target: 2, reward: 50, budget: 100 }), undefined)
  assert.equal(parseAnswers([" ", "yes"], 2), undefined)
})

test("campaign atomically distinguishes humans, isolates campaigns and freezes report evidence", () => {
  const db = new DatabaseSync(":memory:")
  const store = openCampaigns(db)
  const rewards = openRewards(db)
  const input = { objective: "Test", questions: ["Why?"], target: 2, reward: 50, budget: 100 }
  const first = store.create(input)
  const second = store.create(input)
  assert.equal(store.submit(first, "111", "0xa", randomUUID(), ["before open"]).status, "not_open")
  assert.equal(rewards.openCampaign(first, rewardFunding), "opened")
  assert.equal(rewards.openCampaign(second, rewardFunding), "opened")
  const id = randomUUID()
  assert.equal(store.submit(first, "111", "0xa", id, ["Yes"]).status, "accepted")
  assert.equal(store.submit(first, "111", "0xb", randomUUID(), ["No"]).status, "duplicate_human")
  assert.equal(store.submit(second, "111", "0xb", randomUUID(), ["No"]).status, "accepted")
  assert.equal(store.submit(first, "222", "0xc", randomUUID(), ["Yes"]).status, "accepted")
  assert.equal(store.submit(first, "333", "0xd", randomUUID(), ["No"]).status, "full")
  assert.equal(store.transition(first, "closed"), true)
  assert.equal(rewards.openCampaign(first, rewardFunding), "invalid_campaign_transition")
  const report = store.report(first)!
  assert.equal(report.responseCount, 2)
  assert.equal(report.questions[0].answers[0].count, 2)
  assert.ok(report.questions[0].answers[0].responseIds.includes(id))
  assert.deepEqual(store.report(first), report)
  assert.equal(rewards.ledger(first).length, 2)
  assert.ok(rewards.ledger(first).every((reward) => reward.status === "eligible"))
  const history = rewards.accountHistory("0xa")
  assert.deepEqual(history.map((row) => ({ ...row })),
    [{ campaignId: first, responseId: id, objective: "Test", amount: 50, status: "Eligible", transaction: null }])
  assert.equal(rewards.accountHistory("0xb").length, 1)
  assert.equal(rewards.accountHistory("0xb")[0].campaignId, second)
  db.close()
})

const base = "https://seller.example"
const input = { objective: "Test", questions: ["What happened?", "Why?"], target: 2, reward: 5000, budget: 10000 }
const keys = Array.from({ length: 5 }, () => generatePrivateKey())
const accounts = keys.map((key) => privateKeyToAccount(key))
const payTo = privateKeyToAccount(generatePrivateKey()).address
const token = randomUUID()
const transaction = `0x${"8".repeat(64)}` as const

async function fixture(t: TestContext, file = ":memory:") {
  const db = new DatabaseSync(file)
  t.after(() => db.close())
  const store = openStore(db)
  const campaigns = openCampaigns(db)
  const rewards = openRewards(db)
  let rewardBalance = rewardFunding.balance as bigint
  const calls = { verify: 0, settle: 0, confirm: 0, nullifier: 0 }
  let settlement: "ok" | "unknown" | "pending" = "ok"
  let confirmations = true
  let registryAvailable = true
  const nullifiers = new Map([[3, 0n]])
  const facilitator: FacilitatorClient = {
    async getSupported() {
      return { kinds: [{ x402Version: 2, network: NETWORK, scheme: "exact" }], extensions: [], signers: {} }
    },
    async verify(payload) {
      calls.verify++
      const { authorization: a, signature } = payload.payload as ExactEIP3009Payload
      assert.ok(signature)
      const payer = await recoverTypedDataAddress({
        types: authorizationTypes, primaryType: "TransferWithAuthorization",
        domain: { name: "USDC", version: "2", chainId: 42220, verifyingContract: PRICE.asset },
        message: { ...a, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore) },
        signature,
      })
      return { isValid: payer.toLowerCase() === a.from.toLowerCase(), payer }
    },
    async settle() {
      calls.settle++
      if (settlement === "unknown") throw new Error("Simulated facilitator timeout")
      if (settlement === "pending" && calls.settle > 1) throw new Error("Simulated retry timeout after broadcast")
      return { success: settlement === "ok", transaction, network: NETWORK, payer: accounts[0].address,
        errorReason: settlement === "pending" ? "settlement_pending" : undefined }
    },
  }
  const payment = new x402ResourceServer(facilitator).register(NETWORK, new ExactEvmScheme())
  await payment.initialize()

  const uint = (value: bigint) => encodeAbiParameters([{ type: "uint256" }], [value])
  const yes = encodeAbiParameters([{ type: "bool" }], [true])
  const no = encodeAbiParameters([{ type: "bool" }], [false])
  const provider = encodeAbiParameters([{ type: "address" }], [payTo])
  const wrongProvider = encodeAbiParameters([{ type: "address" }], [accounts[3].address])
  const selectors = Object.fromEntries([
    "isVerifiedAgent(bytes32)", "getAgentId(bytes32)", "isProofFresh(uint256)", "proofExpiresAt(uint256)",
    "getHumanNullifier(uint256)", "getProofProvider(uint256)", "selfProofProvider()", "agentNonces(address)",
  ].map((signature) => [toFunctionSelector(signature), signature]))
  function rpcResponse(call: { id: number; method: string; params?: [{ to: Address; data: string }] }) {
    const data = call.params?.[0]?.data ?? ""
    const selector = selectors[data.slice(0, 10)]
    const arg = data.slice(10)
    const accountIndex = accounts.findIndex(({ address }) => arg.endsWith(address.slice(2).toLowerCase()))
    const agentId = /^\d+$/.test(arg) ? Number(BigInt(`0x${arg}`)) : 0
    let result
    if (call.method === "eth_chainId") result = "0xa4ec"
    if (selector === "isVerifiedAgent(bytes32)") result = accountIndex >= 0 ? yes : no
    if (selector === "getAgentId(bytes32)") result = uint(BigInt(accountIndex + 1))
    if (selector === "isProofFresh(uint256)") result = agentId === 5 ? no : yes
    if (selector === "proofExpiresAt(uint256)") result = uint(BigInt(Math.floor(Date.now() / 1000) + 3600))
    if (selector === "getProofProvider(uint256)") result = agentId === 4 ? wrongProvider : provider
    if (selector === "selfProofProvider()") result = provider
    if (selector === "agentNonces(address)") result = uint(7n)
    if (selector === "getHumanNullifier(uint256)") {
      calls.nullifier++
      assert.equal(call.params?.[0].to.toLowerCase(), "0xac3df9abf80d0f5c020c06b04cced27763355944")
      if (registryAvailable) result = uint(nullifiers.get(agentId) ?? 123n)
    }
    return { id: call.id, jsonrpc: "2.0",
      ...(result === undefined ? { error: { code: -32601, message: "Simulated RPC error" } } : { result }) }
  }
  const rpc = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    res.setHeader("content-type", "application/json")
    res.end(JSON.stringify(Array.isArray(body) ? body.map(rpcResponse) : rpcResponse(body)))
  }).listen(0, "127.0.0.1")
  t.after(() => rpc.close())
  await once(rpc, "listening")
  const address = rpc.address()
  assert.ok(address && typeof address === "object")
  const rpcUrl = `http://127.0.0.1:${address.port}`
  const verifier = SelfAgentVerifier.create().network("mainnet").rpc(rpcUrl)
    .cacheTtl(0).requireSelfProvider(true).replayProtection(true).sybilLimit(0).build()
  const common = {
    resourceUrl: `${base}/research`, payTo, payment, store,
    verifySelf: (details: Parameters<typeof verifier.verify>[0]) => verifier.verify(details),
    async confirm() {
      calls.confirm++
      if (!confirmations) throw new Error("Simulated receipt outage")
    },
  }
  const app = createCampaignHandler({
    ...common, campaigns, rewards, adminToken: token, resolveNullifier: createCeloEvidence(rpcUrl).resolveNullifier,
    async rewardFunding() { return { ...rewardFunding, balance: rewardBalance } },
    settle: facilitator.settle,
  })
  const owners = new Set([0, 1])
  const business = createBusinessHandler({
    ...common, origin: base, campaign: app,
    async account(request) {
      const index = Number(request.headers.get("cookie")?.replace("fixture=", "") ?? "-1")
      return accounts[index] ? {
        wallet: accounts[index].address.toLowerCase() as Address, agentId: String(index + 1),
      } : undefined
    },
    owner: (wallet, agentId) => accounts.some((account, index) =>
      account.address.toLowerCase() === wallet && String(index + 1) === agentId && owners.has(index)),
  })
  const probe = createResearchHandler({ ...common, async research() { return { probe: true } } })
  let lastBusinessWrite: Request | undefined
  const send = (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    if (path.startsWith("/ui/business/") && request.method === "POST") lastBusinessWrite = request.clone()
    return path === "/research" ? probe(request) : path.startsWith("/ui/business/") ? business(request) : app(request)
  }
  const sign = keys.map((key) => createSignedFetch(key, send))
  function manage(index: number, path: string, data?: unknown, signer = index) {
    const headers = { origin: base, cookie: `fixture=${index}` }
    if (data === undefined) return send(base + "/ui/business" + path, { headers })
    return sign[signer](base + "/ui/business" + path, { method: "POST", headers,
      body: JSON.stringify({ origin: base, chainId: 42220, data }) })
  }
  function admin(path: string, data?: unknown, credential: string = token) {
    return send(`${base}${path}`, {
      method: data ? "POST" : "GET", headers: { authorization: `Bearer ${credential}` },
      body: data ? JSON.stringify(data) : undefined,
    })
  }
  async function create() {
    const response = await admin("/campaigns", input)
    assert.equal(response.status, 201)
    return (await response.json()).id as string
  }
  function submit(id: string, index: number, answers: unknown = ["Yes", "Because"], responseId = randomUUID()) {
    return sign[index](`${base}/campaigns/${id}/responses`, {
      method: "POST", body: JSON.stringify({ responseId, answers, nullifier: "untrusted" }),
    })
  }
  function report(id: string, requestId = randomUUID()) {
    const path = `/campaigns/${id}/report`
    const url = `${base}${path}`
    const body = JSON.stringify({ campaignId: id, requestId })
    const client = new x402Client().register(NETWORK, campaignPaymentScheme(accounts[0], path, requestId))
    return {
      requestId,
      async authorize() {
        const response = await sign[0](url, { method: "POST", body })
        assert.equal(response.status, 402)
        const quote = decodePaymentRequiredHeader(response.headers.get("payment-required")!)
        return encodePaymentSignatureHeader(await client.createPaymentPayload(quote))
      },
      pay(header: string) {
        return sign[0](url, { method: "POST", body, headers: { "payment-signature": header } })
      },
      buy: () => wrapFetchWithPayment(sign[0], client)(url, { method: "POST", body }),
    }
  }
  return { admin, send, sign, create, submit, report, calls, nullifiers, campaigns, rewards, accounts, manage, owners,
    replayBusinessWrite: () => business(lastBusinessWrite!.clone()),
    browserRegistry: createPublicClient({ chain: celo, transport: http(rpcUrl) }),
    rewardBalance(value: bigint) { rewardBalance = value },
    settlement(value: typeof settlement) { settlement = value },
    confirmations(value: boolean) { confirmations = value },
    registryAvailable(value: boolean) { registryAvailable = value },
  }
}

test("business operations require an approved role, fresh signature and campaign ownership", async (t) => {
  const f = await fixture(t)
  const path = "/campaigns"
  assert.equal((await f.manage(2, path)).status, 403)
  assert.equal((await f.manage(0, path, input, 1)).status, 403)
  const created = await f.manage(0, path, input)
  assert.equal(created.status, 201)
  assert.equal((await f.replayBusinessWrite()).status, 401)
  const { id } = await created.json()
  assert.equal((await f.manage(1, `${path}/${id}`)).status, 404)
  assert.equal((await f.manage(1, `${path}/${id}/state`, { state: "open" })).status, 404)
  assert.equal((await f.manage(0, `${path}/${await f.create()}`)).status, 404)
  assert.equal((await f.manage(0, `${path}/${id}/state`, { state: "open" })).status, 200)
  assert.equal((await f.manage(1, `${path}/${id}`)).status, 404)
  assert.equal((await f.submit(id, 1)).status, 200, "a different business owner may participate through the public response API")
  assert.equal((await f.manage(0, `${path}/${id}/report`)).status, 404)
  assert.deepEqual((await (await f.manage(1, path)).json()).campaigns, [])
  f.owners.delete(0)
  assert.equal((await f.manage(0, `${path}/${id}`)).status, 403)
  f.owners.add(0)
  assert.equal((await f.manage(0, `${path}/${id}/state`, { state: "closed" })).status, 200)
})

test("campaign overview returns real progress and budgets to operators only", async (t) => {
  const f = await fixture(t)
  const id = await f.create()
  assert.equal((await f.admin("/campaigns", undefined, "invalid")).status, 401)
  async function read() {
    const response = await f.admin("/campaigns")
    assert.equal(response.status, 200)
    return (await response.json()).campaigns
  }
  assert.deepEqual(await read(), [{
    id, objective: input.objective, state: "draft", target: input.target,
    reward: input.reward, budget: input.budget, responseCount: 0,
  }])
  assert.equal((await f.admin(`/campaigns/${id}/state`, { state: "open" })).status, 200)
  assert.equal((await f.submit(id, 0)).status, 200)
  const [active] = await read()
  assert.equal(active.state, "open")
  assert.equal(active.responseCount, 1)
  assert.equal((await f.admin(`/campaigns/${id}/state`, { state: "closed" })).status, 200)
  assert.equal((await read())[0].state, "closed")
})

test("browser wallet reuses the account already authorized for the site", async () => {
  const account = privateKeyToAccount(generatePrivateKey())
  const methods: string[] = []
  let authorized = true
  const wallet = {
    async request({ method }: { method: string }) {
      methods.push(method)
      return method === "eth_accounts" && !authorized ? [] : [account.address]
    },
  }
  assert.equal(await connectAgent(wallet), account.address)
  assert.deepEqual(methods, ["eth_accounts"])
  methods.length = 0
  authorized = false
  assert.equal(await connectAgent(wallet), account.address)
  assert.deepEqual(methods, ["eth_accounts", "eth_requestAccounts"])
})

test("browser wallet creates the same locally signed Self QR handoff as the pinned SDK", async (t) => {
  const f = await fixture(t)
  const key = generatePrivateKey()
  const account = privateKeyToAccount(key)
  const wallet = browserWallet(account)
  assert.equal(await connectAgent(wallet), account.address)
  const handoff = await registrationLink(wallet, account.address, f.browserRegistry)
  const url = new URL(handoff.url)
  assert.equal(url.origin + url.pathname, "https://agent-api.self.xyz/cli/register")
  const payload = JSON.parse(Buffer.from(url.searchParams.get("payload")!, "base64url").toString())
  assert.equal(payload.chainId, 42220)
  assert.equal(payload.operation, "register")
  assert.equal(payload.mode, "wallet-free")
  assert.equal(payload.humanIdentifier, account.address)
  assert.equal(payload.expiresAt, handoff.expiresAt)
  assert.deepEqual(payload.disclosures, {})
  const signature = await signRegistrationChallenge(key, {
    humanIdentifier: account.address, chainId: 42220, registryAddress: payload.registryAddress, nonce: 7,
  })
  assert.equal(payload.userDefinedData, buildWalletFreeRegisterUserDataAscii({ agentAddress: account.address, signature }))
  assert(!handoff.url.includes(key))
})

test("browser wallet signs accepted feedback and the campaign rejects replay, tampering and duplicate humans", async (t) => {
  const f = await fixture(t)
  const campaign = await f.create()
  await f.admin(`/campaigns/${campaign}/state`, { state: "open" })
  const url = `${base}/campaigns/${campaign}/responses`
  const body = JSON.stringify({ responseId: randomUUID(), answers: ["Good", "Fresh"] })
  const [first, second] = f.accounts
  const request = await signedResponse(browserWallet(first), first.address, url, body)
  assert.equal((await f.send(url, { ...request, body: body.replace("Good", "Fair") })).status, 401)
  assert.equal((await f.send(url, request)).status, 200)
  assert.equal((await f.send(url, request)).status, 401)
  const duplicate = await signedResponse(browserWallet(second), second.address, url, JSON.stringify({
    responseId: randomUUID(), answers: ["Second", "Same human"],
  }))
  const rejected = await f.send(url, duplicate)
  assert.equal(rejected.status, 409)
  assert.equal((await rejected.json()).error, "duplicate_human")
  assert.equal(f.rewards.ledger(campaign).length, 1)
})

test("campaign lifecycle and ledger require operator authorization", async (t) => {
  const f = await fixture(t)
  assert.equal((await f.admin("/campaigns", input, "wrong")).status, 401)
  const id = await f.create()
  const path = `/campaigns/${id}`
  assert.equal((await f.send(`${base}${path}`)).status, 404)
  assert.equal((await f.admin(`${path}/state`, { state: "closed" })).status, 409)
  f.rewardBalance(0n)
  const unfunded = await f.admin(`${path}/state`, { state: "open" })
  assert.equal(unfunded.status, 409)
  assert.equal((await unfunded.json()).error, "insufficient_reward_funds")
  f.rewardBalance(rewardFunding.balance)
  assert.equal((await f.admin(`${path}/state`, { state: "open" })).status, 200)
  assert.equal((await f.send(`${base}${path}`)).status, 200)
  assert.equal((await f.submit(id, 0, ["one answer"])).status, 400)
  assert.equal((await f.submit(id, 0)).status, 200)
  assert.equal((await f.send(`${base}${path}/rewards`)).status, 401)
  assert.equal((await (await f.admin(`${path}/rewards`)).json()).rewards[0].status, "accrued")
  assert.equal((await f.admin(`${path}/state`, { state: "closed" })).status, 200)
  const { rewards } = await (await f.admin(`${path}/rewards`)).json()
  assert.deepEqual(rewards.map(({ status, amount }: { status: string; amount: number }) => [status, amount]),
    [["eligible", 5000]])
})

test("Self SDK denies unsigned, wrong-provider and expired identities; trusted resolver fails closed", async (t) => {
  const f = await fixture(t)
  const id = await f.create()
  await f.admin(`/campaigns/${id}/state`, { state: "open" })
  assert.equal((await f.send(`${base}/campaigns/${id}/responses`, { method: "POST" })).status, 401)
  assert.equal((await f.submit(id, 3)).status, 401)
  assert.equal((await f.submit(id, 4)).status, 401)
  assert.equal(f.calls.nullifier, 0)
  assert.equal((await f.submit(id, 2)).status, 401)
  f.registryAvailable(false)
  assert.equal((await f.submit(id, 0)).status, 503)
  assert.deepEqual(f.rewards.ledger(id), [])
})

test("concurrent SDK-verified identities with the same nullifier can earn only one reward per campaign", async (t) => {
  const f = await fixture(t)
  const a = await f.create()
  const b = await f.create()
  await f.admin(`/campaigns/${a}/state`, { state: "open" })
  await f.admin(`/campaigns/${b}/state`, { state: "open" })
  const responses = await Promise.all([f.submit(a, 0), f.submit(a, 1)])
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409])
  const rejected = responses.find((response) => response.status === 409)!
  assert.equal((await rejected.json()).error, "duplicate_human")
  assert.equal((await f.submit(b, 1)).status, 200)
  assert.equal(f.rewards.ledger(a).length, 1)
  assert.equal(f.rewards.ledger(b).length, 1)
})

test("durable response replay returns its original reference and cannot create another ledger row", () => {
  const dir = mkdtempSync(join(tmpdir(), "humansignal-campaign-"))
  const file = join(dir, "campaign.sqlite")
  try {
    const db = new DatabaseSync(file)
    const campaigns = openCampaigns(db)
    const id = campaigns.create(input)
    const responseId = randomUUID()
    openRewards(db).openCampaign(id, rewardFunding)
    campaigns.submit(id, "1", "0xa", responseId, ["Yes", "Why"])
    campaigns.transition(id, "closed")
    db.close()
    const reopened = new DatabaseSync(file)
    try {
      const persisted = openCampaigns(reopened)
      assert.deepEqual(persisted.submit(id, "1", "0xa", responseId, ["Yes", "Why"]), { status: "accepted", responseId })
      assert.equal(persisted.submit(id, "1", "0xb", randomUUID(), ["Yes", "Why"]).status, "duplicate_human")
      assert.equal(openRewards(reopened).ledger(id).length, 1)
      assert.equal(persisted.report(id)?.responseCount, 1)
    } finally {
      reopened.close()
    }
  } finally {
    rmSync(file, { force: true })
    rmdirSync(dir)
  }
})

test("campaign purchase binds the signed authorization to one campaign, purchase and payer", async (t) => {
  const f = await fixture(t)
  const a = await f.create()
  const b = await f.create()
  for (const id of [a, b]) {
    await f.admin(`/campaigns/${id}/state`, { state: "open" })
    await f.admin(`/campaigns/${id}/state`, { state: "closed" })
  }
  const purchase = f.report(a)
  const header = await purchase.authorize()
  assert.equal((await f.report(b, purchase.requestId).pay(header)).status, 403)
  assert.equal((await f.report(a).pay(header)).status, 403)
  assert.equal((await f.sign[1](`${base}/campaigns/${a}/report`, { method: "POST",
    body: JSON.stringify({ campaignId: a, requestId: purchase.requestId }), headers: { "payment-signature": header },
  })).status, 403)
  assert.equal((await f.sign[0](`${base}/research`, { method: "POST",
    body: JSON.stringify({ topic: TOPIC, requestId: randomUUID() }), headers: { "payment-signature": header },
  })).status, 403)
  assert.equal(f.calls.verify, 0)
  assert.equal((await purchase.pay(header)).status, 200)
  assert.equal((await f.report(b, purchase.requestId).pay(header)).status, 409)
  assert.equal(f.calls.settle, 1)
})

test("official x402 fetch workflow delivers accurate report references only after confirmation", async (t) => {
  const f = await fixture(t)
  const id = await f.create()
  const responseId = randomUUID()
  await f.admin(`/campaigns/${id}/state`, { state: "open" })
  assert.equal((await f.report(id).buy()).status, 409)
  assert.equal((await f.submit(id, 0, [" Yes ", "Because"], responseId)).status, 200)
  await f.admin(`/campaigns/${id}/state`, { state: "closed" })
  const purchase = f.report(id)
  f.confirmations(false)
  const unconfirmed = await purchase.buy()
  assert.equal(unconfirmed.status, 503)
  assert.equal(unconfirmed.headers.get("payment-response"), null)
  assert.equal(f.calls.settle, 1)
  f.confirmations(true)
  const confirmed = await purchase.buy()
  assert.equal(confirmed.status, 200)
  assert.ok(confirmed.headers.get("payment-response"))
  const report = (await confirmed.json()).report
  assert.deepEqual(report.questions[0].answers, [{ answer: "Yes", count: 1, responseIds: [responseId] }])
  assert.equal(report.responseCount, 1)
  assert.ok(report.limitations.includes("The campaign closed below its participant target."))
  assert.equal(JSON.stringify(report).includes(accounts[0].address.toLowerCase()), false)
  assert.equal(f.calls.settle, 1)
  assert.deepEqual((await (await purchase.buy()).json()).report, report)
})

test("unknown campaign settlement holds the purchase under concurrent attempts and freshly signed retries", async (t) => {
  const f = await fixture(t)
  const id = await f.create()
  await f.admin(`/campaigns/${id}/state`, { state: "open" })
  await f.admin(`/campaigns/${id}/state`, { state: "closed" })
  f.settlement("unknown")
  const purchase = f.report(id)
  const header = await purchase.authorize()
  const paid = await Promise.all([purchase.pay(header), purchase.pay(header)])
  assert.deepEqual(paid.map((response) => response.status).sort(), [409, 502])
  assert.equal((await purchase.buy()).status, 409)
  assert.equal(f.calls.settle, 1)
  assert.equal(f.calls.confirm, 0)
})

test("a mismatched EIP-3009 signature is rejected without reserving the campaign purchase", async (t) => {
  const f = await fixture(t)
  const id = await f.create()
  await f.admin(`/campaigns/${id}/state`, { state: "open" })
  await f.admin(`/campaigns/${id}/state`, { state: "closed" })
  const purchase = f.report(id)
  const valid = await purchase.authorize()
  const tampered = decodePaymentSignatureHeader(valid)
  const authorization = (tampered.payload as ExactEIP3009Payload).authorization
  authorization.validBefore = (BigInt(authorization.validBefore) + 1n).toString()
  assert.equal((await purchase.pay(encodePaymentSignatureHeader(tampered))).status, 402)
  assert.equal(f.calls.settle, 0)
  assert.equal((await purchase.pay(valid)).status, 200)
  assert.equal(f.calls.settle, 1)
})

test("hash-bearing pending campaign settlement goes straight to confirmation and preserves the known hash", async (t) => {
  const f = await fixture(t)
  const id = await f.create()
  await f.admin(`/campaigns/${id}/state`, { state: "open" })
  await f.admin(`/campaigns/${id}/state`, { state: "closed" })
  f.settlement("pending")
  f.confirmations(false)
  const purchase = f.report(id)
  const pending = await purchase.buy()
  assert.equal(pending.status, 503)
  assert.equal(pending.headers.get("payment-response"), null)
  assert.equal(f.calls.settle, 1)
  f.confirmations(true)
  assert.equal((await purchase.buy()).status, 200)
  assert.equal(f.calls.settle, 1)
})


test("public discovery exposes only explicitly published campaigns and structured reports retain integrity", async (t) => {
  const f = await fixture(t)
  const listing = { title: "First visit", business: "Fixture Shop", businessCategory: "Retail", projectCategory: "Usability", location: "Lagos" }
  const structured = { ...input, questions: ["Why?", "What changed?", "What would help?"],
    ratingQuestions: ["Trust", "Quality", "Recommendation"], listing, target: 3, budget: 15000 }
  const list = async () => (await (await f.send(base + "/campaigns/discover")).json()).campaigns
  assert.equal((await f.send(base + "/campaigns/discover", { method: "POST" })).status, 405)
  assert.equal((await f.send(base + "/campaigns", { method: "POST", body: JSON.stringify(structured) })).status, 401)
  assert.equal((await f.admin("/campaigns", { ...structured, ratingQuestions: ["One"] })).status, 400)
  const { id } = await (await f.manage(0, "/campaigns", structured)).json()
  assert.ok(id)
  const legacy = await f.create()
  assert.equal((await f.admin("/campaigns/" + legacy + "/state", { state: "open" })).status, 200)
  assert.equal((await f.manage(1, "/campaigns/" + id)).status, 404)
  assert.deepEqual(await list(), [])
  const announced = await (await f.admin("/campaigns", { ...structured, listing: { ...listing, announceUpcoming: true } })).json()
  assert.equal((await list())[0].state, "upcoming")
  assert.equal((await f.send(base + "/campaigns/" + announced.id)).status, 404)
  assert.equal((await f.manage(0, "/campaigns/" + id + "/state", { state: "open" })).status, 200)
  assert.deepEqual(await list(), [{ id, objective: input.objective, state: "open", reward: input.reward, available: 3, listing }, { id: announced.id, objective: input.objective, state: "upcoming",
    reward: input.reward, available: 0, listing: { ...listing, announceUpcoming: true } }])
  const written = ["a".repeat(50), "b".repeat(50), "c".repeat(50)]
  assert.equal((await f.submit(id, 0, [" " + "a".repeat(49) + " ", ...written.slice(1), 1, 2, 3])).status, 400)
  assert.deepEqual(parseAnswers(["a", "b", "c", 1, 2, 3], 3, 3), ["a", "b", "c", 1, 2, 3])
  for (const bad of ["5", 0, 6, 2.5]) assert.equal((await f.submit(id, 0, [...written, bad, 2, 3])).status, 400)
  assert.equal((await f.submit(id, 0, [...written, 1, 2, 3])).status, 200)
  assert.equal((await f.submit(id, 1, [...written, 5, 4, 3])).status, 409)
  f.nullifiers.set(3, 456n)
  assert.equal((await f.submit(id, 2, [...written, 4, 5, 3])).status, 200)
  assert.equal((await list())[0].available, 1)
  assert.equal((await f.manage(0, "/campaigns/" + id + "/state", { state: "closed" })).status, 200)
  const stored = f.campaigns.report(id)!
  assert.equal(stored.responseCount, 2)
  assert.deepEqual(stored.ratings?.[0], { question: "Trust", averageHundredths: 250, distribution: [1, 0, 0, 1, 0] })
  assert.match(reportDigest(stored), /^0x[0-9a-f]{64}$/)
  assert.equal((await list()).find((entry: { id: string }) => entry.id === id).state, "closed")
  assert.equal((await f.report(id).buy()).status, 200)
})
