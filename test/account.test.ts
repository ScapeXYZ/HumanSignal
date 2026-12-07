import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { test, type TestContext } from "node:test"
import { computeSigningMessage } from "@selfxyz/agent-sdk/dist/signing.js"
import { recoverMessageAddress, type Address, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { createAccountHandler } from "../src/account.js"
import { createSignedFetch } from "../src/signed-fetch.js"
import { openStore } from "../src/store.js"
import { createWebHandler } from "../src/web.js"

const origin = "https://seller.example"
const base = "/ui/account"

function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:")
  t.after(() => db.close())
  const keys = [generatePrivateKey(), generatePrivateKey()]
  const wallets = keys.map((key) => privateKeyToAccount(key).address.toLowerCase() as Address)
  const eligible = new Set(wallets)
  let now = Date.now()
  const account = createAccountHandler({
    origin, store: openStore(db), now: () => now,
    async verifySelf(input) {
      const message = computeSigningMessage(input.timestamp, input.method, input.url, input.body)
      const address = (await recoverMessageAddress({ message: { raw: message as Hex }, signature: input.signature as Hex })
        .catch(() => "0x")).toLowerCase() as Address
      return { valid: eligible.has(address), agentAddress: address, agentId: BigInt(wallets.indexOf(address) + 1) }
    },
    async eligible(wallet) { return eligible.has(wallet) },
    history(wallet) { return [{ responseId: wallets.indexOf(wallet) + 1 }] },
  })
  const web = createWebHandler({
    origin, operatorToken: "a".repeat(64), password: "b".repeat(64), account,
    async campaign() { throw new Error("Account session reached administrator routes") },
    async verifyReceipt() { return false },
  })
  const call = (path: string, init?: RequestInit) => web(new Request(origin + path, init))
  function post(path: string, body: string, site = origin) {
    return call(path, { method: "POST", body, headers: { origin: site, "content-type": "application/json" } })
  }
  const sign = keys.map((key) => createSignedFetch(key, (url, init) => web(new Request(url, init))))
  const challenge = async (index: number) => {
    const response = await post(base + "/challenge", JSON.stringify({ wallet: wallets[index] }))
    assert.equal(response.status, 200)
    return (await response.json()).body as string
  }
  const login = (index: number, body: string) => sign[index](origin + base + "/login", {
    method: "POST", body, headers: { origin, "content-type": "application/json" },
  })
  return { call, post, login, challenge, wallets, eligible, advance: (ms: number) => { now += ms } }
}

function session(response: Response) {
  assert.equal(response.status, 200)
  const header = response.headers.get("set-cookie")!
  assert.match(header, /^__Host-humansignal_account=[0-9a-f]{64};/)
  for (const flag of ["Secure", "HttpOnly", "SameSite=Strict", "Path=/"]) assert.ok(header.includes(flag))
  return header.split(";")[0]
}

test("signed account session scopes history to the verified wallet, cannot administer, and expires", async (t) => {
  const f = fixture(t)
  assert.equal((await f.call(base)).status, 401)
  const first = session(await f.login(0, await f.challenge(0)))
  const second = session(await f.login(1, await f.challenge(1)))
  for (const [index, cookie] of [first, second].entries()) {
    const state = await (await f.call(base, { headers: { cookie } })).json()
    assert.equal(state.wallet, f.wallets[index])
    assert.deepEqual(state.history, [{ responseId: index + 1 }])
    assert.equal((await f.call("/ui/operator/campaigns", { headers: { cookie } })).status, 401)
  }
  assert.equal((await f.call(base, { method: "DELETE", headers: { cookie: first, origin: "https://evil.example" } })).status, 403)
  assert.equal((await f.call(base, { method: "DELETE", headers: { cookie: first, origin } })).status, 200)
  assert.equal((await f.call(base, { headers: { cookie: first } })).status, 401)
  f.advance(3_600_001)
  assert.equal((await f.call(base, { headers: { cookie: second } })).status, 401)
})

test("account challenges reject CSRF, missing/invalid signatures, wallet mismatches, tampering, replay and expiry", async (t) => {
  const f = fixture(t)
  assert.equal((await f.post(base + "/challenge", JSON.stringify({ wallet: f.wallets[0] }), "https://evil.example")).status, 403)
  const body = await f.challenge(0)
  assert.deepEqual(JSON.parse(body), { ...JSON.parse(body), origin, chainId: 42220, wallet: f.wallets[0] })
  assert.equal((await f.post(base + "/login", body)).status, 401)
  assert.equal((await f.login(1, body)).status, 401)
  assert.equal((await f.login(0, body.replace("42220", "42221"))).status, 401)
  assert.equal((await f.call(base + "/login", { method: "POST", body, headers: {
    origin, "x-self-agent-address": f.wallets[0], "x-self-agent-timestamp": String(Date.now()),
    "x-self-agent-signature": "0x" + "00".repeat(65),
  } })).status, 401)
  const good = await f.challenge(0)
  const attempts = await Promise.all([f.login(0, good), f.login(0, good)])
  assert.deepEqual(attempts.map((response) => response.status).sort(), [200, 401])
  const expired = await f.challenge(0)
  f.advance(120_001)
  assert.equal((await f.login(0, expired)).status, 401)
})

test("an ineligible provider, stale proof or a revoked identity cannot access the account", async (t) => {
  const f = fixture(t)
  const cookie = session(await f.login(0, await f.challenge(0)))
  f.eligible.delete(f.wallets[0])
  assert.equal((await f.login(0, await f.challenge(0))).status, 401)
  assert.equal((await f.call(base, { headers: { cookie } })).status, 401)
  f.eligible.add(f.wallets[0])
  assert.equal((await f.call(base, { headers: { cookie } })).status, 401)
})
