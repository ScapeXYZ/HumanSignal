import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { type Hash } from "viem"
import { openCampaigns } from "../src/campaign.js"
import { openRewards } from "../src/rewards.js"
import { openRewardJobs, runRewardJob } from "../src/reward-worker.js"

const wallet = "0x1111111111111111111111111111111111111111"
const recipient = "0x2222222222222222222222222222222222222222"
const hash = ("0x" + "a".repeat(64)) as Hash
const policy = { wallet, campaignCap: 100_000n, totalCap: 100_000n, feeCap: 20n } as const
const funding = { wallet, balance: 1_000_000n, block: 100n } as const

test("worker persists queued and uncertain jobs, reconciles by original hash and enforces lifetime caps", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hs-jobs-"))
  const file = join(dir, "rewards.sqlite")
  let database = new DatabaseSync(file)
  t.after(() => {
    database.close()
    rmSync(dir, { recursive: true, force: true })
  })
  let campaigns = openCampaigns(database)
  let rewards = openRewards(database)
  let jobs = openRewardJobs(database, rewards)
  function closed() {
    const id = campaigns.create({ objective: "Disposable reward test", questions: ["Why?"], target: 1,
      reward: 100_000, budget: 100_000 })
    assert.equal(rewards.openCampaign(id, funding), "opened")
    assert.equal(campaigns.submit(id, "102", recipient, randomUUID(), ["Example"]).status, "accepted")
    assert.equal(campaigns.transition(id, "closed"), true)
    return id
  }
  const first = closed()
  assert.equal(jobs.enqueue(first, wallet), 1)
  assert.equal(jobs.enqueue(first, wallet), 0)
  let broadcasts = 0
  let signatures = 0
  let confirmed = false
  const chain = {
    async funding() { return funding },
    async prepare(reward: { recipient: string }, from: string, maxFee: bigint) {
      assert.equal(reward.recipient, recipient)
      assert.equal(from, wallet)
      assert.equal(maxFee, 20n)
      return { nonce: 1 + signatures, gas: 2n, maxFeePerGas: 10n }
    },
    async broadcast() { broadcasts++; throw new Error("Uncertain transport") },
    async confirm(reward: { transaction: Hash | null }) {
      assert.equal(reward.transaction, hash)
      if (!confirmed) throw new Error("Not finalized")
      return { status: "paid", block: 105n } as const
    },
  }
  const signer = async () => { signatures++; return { raw: "0x0123" as const, hash } }
  const run = (enabled = true, reconcileOnly = false) => runRewardJob({
    jobs, rewards, chain, policy, signer, enabled: () => enabled, reconcileOnly, campaignApproved: () => true,
  })
  assert.equal(await run(false), "disabled")
  assert.equal(signatures, 0)
  assert.equal(await run(), "held")
  assert.equal(broadcasts, 1)
  database.close()
  database = new DatabaseSync(file)
  campaigns = openCampaigns(database)
  rewards = openRewards(database)
  jobs = openRewardJobs(database, rewards)
  assert.equal(await run(), "held")
  assert.equal(broadcasts, 1)
  confirmed = true
  assert.equal(await run(false, true), "paid")
  assert.equal(rewards.accountHistory(recipient)[0].transaction, hash)
  const second = closed()
  assert.equal(jobs.enqueue(second, wallet), 1)
  assert.equal(await run(), "blocked")
  assert.equal(signatures, 1)
  assert.equal(broadcasts, 1)
})

test("worker fee check and funding guard stop before signing", async () => {
  const db = new DatabaseSync(":memory:")
  try {
    const campaigns = openCampaigns(db)
    const rewards = openRewards(db)
    const jobs = openRewardJobs(db, rewards)
    const id = campaigns.create({ objective: "Disposable caps test", questions: ["Why?"], target: 1, reward: 100_000, budget: 100_000 })
    assert.equal(jobs.enqueue(id, wallet), 0)
    assert.equal(rewards.openCampaign(id, funding), "opened")
    assert.equal(campaigns.submit(id, "102", recipient, randomUUID(), ["Example"]).status, "accepted")
    campaigns.transition(id, "closed")
    assert.equal(jobs.enqueue(id, wallet), 1)
    let gas = 3n
    let balance = funding.balance as bigint
    const chain = {
      async funding() { return { ...funding, balance } },
      async prepare() { return { nonce: 2, gas, maxFeePerGas: 10n } },
      async broadcast(): Promise<Hash> { assert.fail("must not broadcast") },
      async confirm(): Promise<never> { assert.fail("must not reconcile") },
    }
    const run = () => runRewardJob({ jobs, rewards, chain, policy, enabled: () => true, campaignApproved: () => true,
      async signer() { assert.fail("must not sign") } })
    assert.equal(await run(), "blocked")
    gas = 2n
    balance = 99_999n
    assert.equal(await run(), "blocked")
    balance = funding.balance
    let enabled = true
    assert.equal(await runRewardJob({
      jobs, rewards, chain, policy: { ...policy, campaignCap: 99_999n },
      enabled: () => enabled, campaignApproved: () => true,
      async signer() { assert.fail("campaign cap must block signing") },
    }), "blocked")
    assert.equal(await runRewardJob({
      jobs, rewards, chain, policy, enabled: () => enabled, campaignApproved: () => true,
      async signer() {
        enabled = false
        return { raw: "0x0123", hash }
      },
    }), "held")
    assert.equal(jobs.reviewing(wallet)?.transaction, hash)
  } finally {
    db.close()
  }
})
