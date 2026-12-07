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
  assert.equal((await send("/ui/operator/campaigns")).status, 401)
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
  const crossOriginClose = await send("/ui/operator/campaigns/11111111-1111-4111-8111-111111111111/state", {
    method: "POST", headers: { cookie, origin: "https://other.example" }, body: '{"state":"closed"}',
  })
  assert.equal(crossOriginClose.status, 403)
  assert.equal(forwarded.length, 1)
  await send("/ui/operator/campaigns", { headers: { cookie } })
  assert.equal(forwarded[1].method, "GET")
  assert.equal(forwarded[1].headers.get("authorization"), `Bearer ${operatorToken}`)
  assert.equal((await send("/ui/operator/campaigns/11111111-1111-4111-8111-111111111111/report", {
    method: "POST", headers: { cookie, origin },
  })).status, 404)
  await send("/ui/session", { method: "DELETE", headers: { origin, cookie } })
  assert.equal((await send("/ui/operator/campaigns", { headers: { cookie } })).status, 401)
  assert.equal((await create(cookie)).status, 401)
})

test("operator sign-in fails closed after a bounded shared window without disclosing the limit", async (t) => {
  let clock = 1_000
  t.mock.method(performance, "now", () => clock)
  const web = createWebHandler({
    origin, operatorToken, password, async campaign() { assert.fail() }, async verifyReceipt() { assert.fail() },
  })
  const login = (value: string, source: string) => web(new Request(origin + "/ui/session", {
    method: "POST", headers: { origin, "x-forwarded-for": source, "content-type": "application/json" },
    body: JSON.stringify({ password: value }),
  }))
  const bad = randomBytes(32).toString("hex")
  const attempts = await Promise.all(Array.from({ length: 5 }, (_, i) => login(bad, `192.0.2.${i + 1}`)))
  const baseline = await attempts[0].text()
  assert.ok(attempts.every((response) => response.status === 401))
  const limited = await login(password, "192.0.2.200")
  assert.equal(limited.status, 401)
  assert.equal(await limited.text(), baseline)
  assert.equal(limited.headers.get("set-cookie"), null)
  assert.equal(limited.headers.get("retry-after"), null)
  clock += 59_999
  assert.equal((await login(password, "192.0.2.201")).status, 401)
  clock++
  assert.equal((await login(password, "192.0.2.202")).status, 200)
})

test("operator sessions belong to one process and logout does not accept a foreign origin", async () => {
  const options = { origin, operatorToken, password,
    async campaign(): Promise<Response> { assert.fail() },
    async verifyReceipt(): Promise<boolean> { assert.fail() },
  }
  const first = createWebHandler(options)
  const auth = await first(new Request(origin + "/ui/session", {
    method: "POST", headers: { origin }, body: JSON.stringify({ password }),
  }))
  const cookie = auth.headers.get("set-cookie")!.split(";")[0]
  const status = () => new Request(origin + "/ui/session", { headers: { cookie } })
  assert.equal(auth.headers.get("cache-control"), "private, no-store")
  assert.deepEqual(await (await first(status())).json(), { enabled: true, signedIn: true })
  assert.equal((await first(new Request(origin + "/ui/session", {
    method: "DELETE", headers: { cookie, origin: "https://other.example" },
  }))).status, 403)
  assert.deepEqual(await (await first(status())).json(), { enabled: true, signedIn: true })
  assert.deepEqual(await (await createWebHandler(options)(status())).json(), { enabled: true, signedIn: false })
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
  assert.match(page.headers.get("content-security-policy")!, /connect-src 'self' https:\/\/forno\.celo\.org https:\/\/agent-api\.self\.xyz;/)
  const proof = await web(new Request(origin + "/proof"))
  assert.doesNotMatch(proof.headers.get("content-security-policy")!, /forno\.celo\.org|agent-api\.self\.xyz/)
  assert.match(page.headers.get("content-security-policy")!, /frame-ancestors 'none'/)
  assert.equal(page.headers.get("referrer-policy"), "no-referrer")
  assert.equal(page.headers.get("x-content-type-options"), "nosniff")
  assert.match(await page.text(), /<section data-page="\/participate" class="app-page participant-entry">/)
  const account = await web(new Request(origin + "/account"))
  const entry = await account.text()
  assert.match(account.headers.get("cache-control")!, /no-store/)
  assert.match(entry, /<script type="module" src="\/assets\/account\.js"><\/script>/)
  assert.equal((await web(new Request(origin + "/assets/" + "0".repeat(64) + "/app.js"))).status, 404)
  assert.match(entry, /<section data-page="\/account" class="app-page">/)
  assert.match(entry, /<section data-page="\/" class="landing" hidden>/)
  assert.match(entry, /id="account-reload"[^>]*><a href="">Reload account page<\/a>/)
  assert.doesNotMatch(entry, /<svg\s+(?!width="\d+" height="\d+")/)
  const script = await web(new Request(origin + "/assets/app.js"))
  assert.match(script.headers.get("content-type")!, /text\/javascript/)
  for (const path of ["/assets/.env", "/assets/../.env", "/assets/data/humansignal.sqlite",
    "/REPORT_INTEGRITY.md", "/ui/operator/campaigns/11111111-1111-4111-8111-111111111111/rewards"]) {
    assert.equal((await web(new Request(origin + path))).status, 404)
  }
  const session = await web(new Request(origin + "/ui/session"))
  assert.deepEqual(await session.json(), { enabled: false, signedIn: false })
})
