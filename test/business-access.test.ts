import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { createBusinessAccessHandler } from "../src/business-access.js"
import { createWebHandler } from "../src/web.js"

const origin = "https://seller.example"
const applicant = { wallet: "0x1111111111111111111111111111111111111111", agentId: "101" } as const
const other = { wallet: "0x2222222222222222222222222222222222222222", agentId: "102" } as const
const application = { name: "Fixture business", category: "Retail", purpose: "Improve product discovery.", website: "https://example.org/" }
const personal = "/ui/account/business-access"
const reviews = "/ui/operator/business-access"

test("onboarding persists private requests, rejects duplicates and decides only through the protected operator", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "hs-access-"))
  const file = join(directory, "access.sqlite")
  let db = new DatabaseSync(file)
  t.after(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const approved = new Set<string>()
  const password = randomBytes(32).toString("hex")
  const operatorToken = randomBytes(32).toString("hex")
  function setup() {
    const access = createBusinessAccessHandler({
      db, origin, owner: (wallet, id) => approved.has(wallet + ":" + id),
      async account(request) {
        const cookie = request.headers.get("cookie") ?? ""
        if (cookie.includes("fixture=reissued")) return { ...applicant, agentId: "103" }
        if (cookie.includes("fixture=applicant")) return applicant
        if (cookie.includes("fixture=other")) return other
      },
    })
    return createWebHandler({
      origin, password, operatorToken, businessAccess: access,
      async campaign() { throw Error("Onboarding must not invoke campaign operations") },
      async verifyReceipt() { return false },
    })
  }
  let web = setup()
  const call = (path: string, cookie = "", data?: unknown, site = origin) => web(new Request(origin + path, {
    method: data === undefined ? "GET" : "POST",
    headers: { origin: site, cookie, "content-type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  }))
  const a = "fixture=applicant"
  const b = "fixture=other"
  assert.equal((await call(personal, "", application)).status, 401)
  assert.equal((await call(personal, a, application, "https://foreign.example")).status, 403)
  assert.equal((await call(personal, a, { ...application, wallet: other.wallet, agentId: other.agentId })).status, 400)
  assert.equal((await call(personal, a, { ...application, website: "javascript:alert(1)" })).status, 400)
  const writes = await Promise.all([call(personal, a, application), call(personal, a, application)])
  assert.deepEqual(writes.map((response) => response.status).sort(), [201, 409])
  const { request } = await writes.find((response) => response.status === 201)!.json()
  assert.equal(request.wallet, applicant.wallet)
  assert.equal(request.agentId, applicant.agentId)
  assert.equal(request.status, "pending")
  assert.deepEqual(await (await call(personal, b)).json(), { request: null })
  assert.deepEqual(await (await call(personal, "fixture=reissued")).json(), { request: null })
  assert.equal((await call(personal, "fixture=reissued", application)).status, 409)
  assert.equal((await call(reviews, a)).status, 401)
  assert.equal((await call(reviews, "")).status, 401)
  assert.equal((await call(`${reviews}/${request.id}`, a, { decision: "approve", authorityVerified: true })).status, 401)

  db.close()
  db = new DatabaseSync(file)
  web = setup()
  const login = await call("/ui/session", "", { password })
  const operator = login.headers.get("set-cookie")!.split(";")[0]
  assert.equal(login.status, 200)
  const list = await (await call(reviews, operator)).json()
  assert.equal(list.requests[0].id, request.id)
  assert.equal(list.requests[0].status, "pending")
  const decision = `${reviews}/${request.id}`
  assert.equal((await call(decision, operator, { decision: "approve", authorityVerified: true })).status, 409)
  assert.equal((await call(decision, operator, { decision: "decline" }, "https://foreign.example")).status, 403)
  assert.equal((await call(decision, operator, { decision: "decline" })).status, 200)
  assert.equal((await (await call(personal, a)).json()).request.status, "declined")
  assert.equal((await call(personal, a, application)).status, 409)

  const next = await (await call(personal, b, { ...application, website: "" })).json()
  const review = `${reviews}/${next.request.id}`
  approved.add(other.wallet + ":" + other.agentId)
  assert.equal((await call(review, operator, { decision: "approve" })).status, 400)
  assert.equal((await call(review, operator, { decision: "approve", authorityVerified: true })).status, 200)
  assert.equal((await (await call(personal, b)).json()).request.status, "approved")
  approved.clear()
  assert.equal((await (await call(personal, b)).json()).request.status, "pending")
})
