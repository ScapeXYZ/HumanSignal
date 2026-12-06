import assert from "node:assert/strict"
import { mkdtempSync, rmSync, rmdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import {
  canonicalReportBytes, reportDigest, reportCommitment, anchorCalldata, verifyReportAnchor, type AnchorEvidence,
} from "../src/report-integrity.js"
import { openCampaigns } from "../src/campaign.js"
import { openRewards } from "../src/rewards.js"
import { openReportAnchors } from "../src/report-anchors.js"

const campaignId = "10000000-0000-4000-8000-000000000001"
const salt = `0x${"ab".repeat(32)}` as const
const report = { campaignId, objective: "Rice quality", questions: [{ answers: ["Good"], question: "How was it?" }] }
const sender = "0x1111111111111111111111111111111111111111"
const other = "0x2222222222222222222222222222222222222222" as const
const hash = `0x${"3".repeat(64)}` as const
const blockHash = `0x${"4".repeat(64)}` as const

function evidence(commitment: ReturnType<typeof reportCommitment>): AnchorEvidence {
  return {
    chainId: 42220, finalizedBlock: 100n, canonicalBlockHash: blockHash, recipientCode: undefined,
    tx: {
      hash, chainId: 42220, type: "eip1559", from: sender, to: sender, nonce: 7, value: 0n,
      input: anchorCalldata(commitment), blockHash, blockNumber: 99n,
    },
    receipt: { transactionHash: hash, status: "success", blockHash, blockNumber: 99n },
  }
}

test("canonical report bytes are versioned, UTF-8 and independent of object insertion order", () => {
  const reordered = { questions: [{ question: "How was it?", answers: ["Good"] }], objective: "Rice quality", campaignId }
  assert.equal(new TextDecoder().decode(canonicalReportBytes(report)),
    '{"report":{"campaignId":"10000000-0000-4000-8000-000000000001","objective":"Rice quality","questions":[{"answers":["Good"],"question":"How was it?"}]},"version":1}')
  assert.equal(reportDigest(report), reportDigest(reordered))
  assert.equal(reportDigest(report), "0x9ca14faa642f488bdc3b0cd0e2af3928f192f6294aca68fcaad42e5579007d64")
  assert.notEqual(reportDigest(report), reportDigest({ ...report, objective: "Rice price" }))
  assert.notEqual(reportDigest({ ...report, objective: "Café" }), reportDigest({ ...report, objective: "Cafe\u0301" }))
  assert.throws(() => reportDigest({ ...report, number: Infinity }))
  assert.ok(new TextDecoder().decode(canonicalReportBytes({ ...report, objective: "\ud800" })).includes("\\ud800"))
})

test("anchor exposes an opaque salted commitment and separates campaign IDs", () => {
  const digest = reportDigest(report)
  const commitment = reportCommitment(campaignId, digest, salt)
  assert.equal(commitment, "0xb06e850346a8a4cbb1f42818af6fc625afd476ed6a58f064b715517126527a10")
  const data = anchorCalldata(commitment)
  assert.ok(data.endsWith("63656c6f5f376139316664326333363332110080218021802180218021802180218021"))
  assert.equal(data.includes(digest.slice(2)), false)
  assert.equal(data.includes(salt.slice(2)), false)
  assert.notEqual(commitment, reportCommitment(campaignId, digest, blockHash))
  assert.notEqual(commitment, reportCommitment("10000000-0000-4000-8000-000000000002", digest, salt))
})

test("independent verification rejects edited reports, wrong campaigns, salts, senders and hashes", () => {
  const commitment = reportCommitment(campaignId, reportDigest(report), salt)
  const chain = evidence(commitment)
  const expected = { campaignId, salt, sender, transaction: hash, nonce: 7 } as const
  assert.deepEqual(verifyReportAnchor(report, expected, chain), { digest: reportDigest(report), commitment, block: 99n })
  assert.throws(() => verifyReportAnchor({ ...report, objective: "Edited" }, expected, chain))
  const otherCampaign = "10000000-0000-4000-8000-000000000002"
  assert.throws(() => verifyReportAnchor(report, { ...expected, campaignId: otherCampaign }, chain))
  assert.throws(() => verifyReportAnchor({ ...report, campaignId: otherCampaign }, { ...expected, campaignId: otherCampaign }, chain))
  assert.throws(() => verifyReportAnchor(report, { ...expected, salt: blockHash }, chain))
  assert.throws(() => verifyReportAnchor(report, { ...expected, sender: other }, chain))
  assert.throws(() => verifyReportAnchor(report, { ...expected, transaction: blockHash }, chain))
  assert.throws(() => verifyReportAnchor(report, expected, { ...chain, receipt: { ...chain.receipt, transactionHash: blockHash } }))
})

test("verification rejects chain mismatch, wrong calldata, noncanonical receipts and insufficient finality", () => {
  const chain = evidence(reportCommitment(campaignId, reportDigest(report), salt))
  const expected = { campaignId, salt, sender, transaction: hash, nonce: 7 } as const
  for (const wrong of [
    { ...chain, chainId: 11142220 },
    { ...chain, tx: { ...chain.tx, chainId: 1 } },
    { ...chain, tx: { ...chain.tx, value: 1n } },
    { ...chain, tx: { ...chain.tx, to: other } },
    { ...chain, tx: { ...chain.tx, nonce: 8 } },
    { ...chain, tx: { ...chain.tx, input: "0x" as const } },
    { ...chain, canonicalBlockHash: hash },
    { ...chain, finalizedBlock: 98n },
    { ...chain, recipientCode: "0x60" as const },
    { ...chain, recipientCode: null as unknown as AnchorEvidence["recipientCode"] },
    { ...chain, receipt: { ...chain.receipt, status: "reverted" } },
  ]) assert.throws(() => verifyReportAnchor(report, expected, wrong))
})

test("closed campaign anchors are immutable and reserve one sender nonce across SQLite restarts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "humansignal-anchor-"))
  const file = join(dir, "anchors.sqlite")
  const f = new DatabaseSync(file)
  try {
    const campaigns = openCampaigns(f)
    const rewards = openRewards(f)
    const spec = { objective: "Rice quality", questions: ["How was it?"], target: 1, reward: 1, budget: 1 }
    const id = campaigns.create(spec)
    const second = campaigns.create(spec)
    const store = openReportAnchors(f)
    assert.throws(() => store.reserve({ ...report, campaignId: id }, sender, 7))
    for (const campaign of [id, second]) {
      rewards.openCampaign(campaign, { wallet: other, balance: 2n, block: 1n })
      campaigns.submit(campaign, "1", other, randomUUID(), ["Good"])
      campaigns.transition(campaign, "closed")
    }
    const closed = campaigns.report(id)!
    const opened = store.reserve(closed, sender, 7)
    assert.equal(opened.created, true)
    const parallel = new DatabaseSync(file)
    try {
      const contender = openReportAnchors(parallel)
      assert.equal(contender.reserve(closed, sender, 8).created, false)
      assert.throws(() => contender.reserve(campaigns.report(second)!, sender, 8))
      assert.throws(() => contender.reserve({ ...closed, objective: "Changed" }, sender, 7))
      assert.throws(() => contender.reserve(closed, other, 7))
    } finally {
      parallel.close()
    }
    f.close()
    const reopened = new DatabaseSync(file)
    try {
      const recovered = openReportAnchors(reopened)
      assert.deepEqual(recovered.reserve(closed, sender, 9), { intent: opened.intent, created: false })
      assert.equal((await recovered.reconcile(closed, async () => assert.fail("reservation has no hash"))).status, "reserved")
      assert.equal(recovered.recordHash(id, hash).status, "recorded")
      assert.equal(recovered.recordHash(id, hash).transaction, hash)
      assert.throws(() => recovered.recordHash(id, blockHash))
      assert.equal((await recovered.reconcile(closed, async () => { throw new Error("Receipt unavailable") })).status, "held")
      assert.equal(recovered.recordHash(id, hash).status, "held")
      const confirmed = await recovered.reconcile(closed, async (value, expected) =>
        verifyReportAnchor(value, expected, evidence(opened.intent.commitment)))
      assert.equal(confirmed.status, "confirmed")
      assert.equal(confirmed.confirmedBlock, "99")
      assert.equal(confirmed.salt, opened.intent.salt)
      await assert.rejects(recovered.reconcile({ ...closed, objective: "Changed" }, async () => assert.fail()))
      const next = openCampaigns(reopened).report(second)!
      assert.throws(() => recovered.reserve(next, sender, 7))
      assert.equal(recovered.reserve(next, sender, 8).created, true)
      assert.throws(() => recovered.recordHash(second, hash))
    } finally {
      reopened.close()
    }
  } finally {
    if (f.isOpen) f.close()
    rmSync(file, { force: true })
    rmdirSync(dir)
  }
})
