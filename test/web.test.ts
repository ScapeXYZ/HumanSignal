import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { campaignPurchaseNonce, type TransferEvidence } from "../src/service.js"
import { openStore } from "../src/store.js"
import { createWebHandler, createWebReceiptVerifier } from "../src/web.js"

const origin = "https://seller.example"
const operatorToken = randomBytes(32).toString("hex")
const password = randomBytes(32).toString("hex")

test("browser operator credentials authorize only the existing campaign routes and stay server-side", async () => {
  const forwarded: Request[] = []
  const web = createWebHandler({
    origin, operatorToken, password,
    async campaign(request) {
      forwarded.push(request)
      return Response.json({ state: "draft" }, { status: 201 })
    },
    async verifyReceipt() { return false },
  })
  const send = (path: string, init?: RequestInit) => web(new Request(origin + path, init))
  const create = (cookie = "") => send("/ui/operator/campaigns", {
    method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: "{}",
  })
  assert.equal((await create()).status, 401)
  const login = (site: string) => send("/ui/session", {
    method: "POST", headers: { origin: site, "content-type": "application/json" }, body: JSON.stringify({ password }),
  })
  assert.equal((await login("https://other.example")).status, 403)
  const auth = await login(origin)
  assert.equal(auth.status, 200)
  const setCookie = auth.headers.get("set-cookie")!
  assert.match(setCookie, /HttpOnly/)
  assert.match(setCookie, /SameSite=Strict/)
  assert.match(setCookie, /Secure/)
  assert.ok(!setCookie.includes(operatorToken) && !setCookie.includes(password))
  const cookie = setCookie.split(";")[0]
  assert.equal((await create(cookie)).status, 201)
  assert.equal(forwarded[0].url, origin + "/campaigns")
  assert.equal(forwarded[0].headers.get("authorization"), `Bearer ${operatorToken}`)
  assert.equal(forwarded[0].headers.get("cookie"), null)
  assert.equal((await send("/ui/operator/campaigns/11111111-1111-4111-8111-111111111111/report", {
    method: "POST", headers: { cookie, origin },
  })).status, 404)
  await send("/ui/session", { method: "DELETE", headers: { origin, cookie } })
  assert.equal((await create(cookie)).status, 401)
})

test("web receipt checks bind a saved campaign purchase and return only a verification flag", async () => {
  const db = new DatabaseSync(":memory:")
  try {
    const store = openStore(db)
    const campaignId = randomUUID()
    const requestId = randomUUID()
    const buyer = "0x1111111111111111111111111111111111111111"
    const payTo = "0x2222222222222222222222222222222222222222"
    const transaction = `0x${"3".repeat(64)}` as const
    const nonce = campaignPurchaseNonce(`/campaigns/${campaignId}/report`, requestId, buyer, payTo)
    store.claim(buyer, requestId, "body-hash", nonce, payTo)
    store.prepare(buyer, requestId, '{"objective":"private report"}')
    store.observe(buyer, requestId, JSON.stringify({ transaction }))
    const confirmations: TransferEvidence[] = []
    const web = createWebHandler({
      origin,
      async campaign() { assert.fail("receipt verification must not call a settlement route") },
      verifyReceipt: createWebReceiptVerifier(store, async (evidence) => { confirmations.push(evidence) }),
    })
    const check = (data: unknown) => web(new Request(origin + "/ui/receipt", {
      method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(data),
    }))
    const reference = { campaignId, requestId, payer: buyer, transaction }
    assert.equal((await check(reference)).status, 404)
    store.complete(buyer, requestId)
    assert.equal((await check({ ...reference, campaignId: randomUUID() })).status, 404)
    assert.equal((await check({ ...reference, transaction: `0x${"4".repeat(64)}` })).status, 404)
    const response = await check(reference)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { verified: true })
    assert.deepEqual(confirmations, [{ transaction, payer: buyer, payTo, nonce }])
  } finally {
    db.close()
  }
})

test("browser pages serve restrictive policies and require configured operator sign-in", async () => {
  const web = createWebHandler({
    origin, async campaign() { assert.fail() }, async verifyReceipt() { assert.fail() },
  })
  const page = await web(new Request(origin + "/participate?campaign=" + randomUUID()))
  assert.equal(page.status, 200)
  assert.match(page.headers.get("content-security-policy")!, /connect-src 'self'/)
  assert.match(await page.text(), /HumanSignal/)
  const session = await web(new Request(origin + "/ui/session"))
  assert.deepEqual(await session.json(), { enabled: false, signedIn: false })
})
