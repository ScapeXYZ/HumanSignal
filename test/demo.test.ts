import assert from "node:assert/strict"
import { test } from "node:test"
import { createDemoHandler } from "../src/demo.js"
import { createWebHandler } from "../src/web.js"

test("demo accepts only fixed read-only checks, coalesces RPC reads and reports each result", async () => {
  const origin = "https://seller.example"
  let chains = 0
  let unsigned = 0
  const requests: string[] = []
  const handler = createDemoHandler({
    origin, rpc: "https://forno.celo.org",
    client: {
      async getChainId() { chains++; return 1 },
      async getTransactionReceipt() { assert.fail("must verify Celo chain first") },
    },
    async research(request) {
      unsigned++
      assert.equal(request.url, origin + "/research")
      assert.equal(request.headers.get("authorization"), null)
      assert.equal(request.headers.get("cookie"), null)
      assert.equal(request.headers.get("payment-signature"), null)
      assert.equal(await request.text(), "{}")
      return Response.json({ error: "self_authentication_required" }, { status: 401 })
    },
    async fetchPublic(url, init) {
      requests.push(String(url))
      assert.equal(init?.redirect, "error")
      assert.ok(init?.signal)
      if (String(url).endsWith(".ts")) {
        assert.equal(init?.method, "HEAD")
        return new Response(null, { status: 200 })
      }
      return Response.json({ name: "HumanSignal", registrations: [{
        agentId: 10301, agentRegistry: "eip155:42220:0x8004a169fb4a3325136eb29fa0ceb6d2e539a432",
      }] })
    },
  })
  const web = createWebHandler({ origin, demo: handler,
    async campaign() { assert.fail("demo cannot call campaign routes") },
    async verifyReceipt() { assert.fail("demo cannot call private verification") },
  })
  const request = (path: string, method = "GET") => web(new Request(origin + path, { method }))
  assert.equal((await request("/ui/demo", "POST")).status, 405)
  assert.equal((await request("/ui/demo?rpc=https://example.com")).status, 404)
  assert.equal((await request("/ui/operator/campaigns")).status, 503)
  const calls = await Promise.all([request("/ui/demo"), request("/ui/demo")])
  const first = await calls[0].json()
  assert.deepEqual(await calls[1].json(), first)
  assert.deepEqual(await (await request("/ui/demo")).json(), first)
  assert.equal(chains, 1)
  assert.equal(unsigned, 1)
  assert.equal(requests.length, 2)
  assert.deepEqual(first.checks.map((check: { id: string; status: string }) => [check.id, check.status]), [
    ["service", "Pass"], ["network", "Fail"], ["boundary", "Pass"], ["registration", "Unavailable"],
    ["settlement", "Unavailable"], ["publication", "Pass"],
  ])
  assert.ok(first.checks.every((check: { checkedAt: string }) => Number.isFinite(Date.parse(check.checkedAt))))
  const page = await request("/demo")
  assert.match(await page.text(), /<section data-page="\/demo" class="app-page">/)
  assert.doesNotMatch(page.headers.get("content-security-policy")!, /forno\.celo\.org|agent-api\.self\.xyz/)
})
