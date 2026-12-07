import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { mkdtempSync, rmSync, rmdirSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fromDataSuffix } from "@celo/attribution-tags"
import { encodeAbiParameters, encodeEventTopics, parseAbi, serializeTransaction, type TransactionReceipt } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { validateSignedReward, rewardWireTransaction, unsignedReward } from "../src/reward-signing.js"
import { openCampaigns } from "../src/campaign.js"
import { matchesRewardReceipt, rewardCalldata, REWARD_ATTRIBUTION } from "../src/reward-chain.js"
import { openRewards, reconcileReward, submitReward } from "../src/rewards.js"
import { PRICE } from "../src/service.js"

const wallet = "0x1111111111111111111111111111111111111111"
const recipient = "0x2222222222222222222222222222222222222222"
const spec = { objective: "Rice quality", questions: ["How was the rice?"], target: 3, reward: 100_000, budget: 300_000 }
const funded = { wallet, balance: 300_000n, block: 100n } as const
const hash = `0x${"a".repeat(64)}` as const
const blockHash = `0x${"b".repeat(64)}` as const
const sign = async () => ({ raw: "0x1234" as const, hash })

function fixture(db: DatabaseSync) {
  const campaigns = openCampaigns(db)
  const rewards = openRewards(db)
  const campaignId = campaigns.create(spec)
  const responseId = randomUUID()
  rewards.openCampaign(campaignId, funded)
  campaigns.submit(campaignId, "123", recipient, responseId, ["Good"])
  return { campaigns, rewards, campaignId, responseId, get: () => rewards.get(campaignId, responseId)! }
}

test("reward funding gates campaign opening and cannot be allocated twice", () => {
  const db = new DatabaseSync(":memory:")
  const campaigns = openCampaigns(db)
  const rewards = openRewards(db)
  const a = campaigns.create(spec)
  const b = campaigns.create(spec)
  assert.equal(rewards.openCampaign(a, { ...funded, balance: 299_999n }), "insufficient_reward_funds")
  assert.equal(campaigns.get(a)?.state, "draft")
  assert.equal(rewards.openCampaign(a, funded), "opened")
  assert.equal(rewards.openCampaign(b, funded), "insufficient_reward_funds")
  const responseId = randomUUID()
  campaigns.submit(a, "123", recipient, responseId, ["Good"])
  assert.equal(rewards.get(a, responseId)?.status, "accrued")
  campaigns.transition(a, "closed")
  assert.equal(rewards.get(a, responseId)?.status, "eligible")
  assert.equal(rewards.openCampaign(b, { ...funded, balance: 400_000n }), "opened")
  db.close()
})

test("only a closed, funded reward can reserve a payout and its recipient comes from the accepted response", async () => {
  const db = new DatabaseSync(":memory:")
  try {
    const f = fixture(db)
    let broadcasts = 0
    const broadcast = async () => { broadcasts++; return hash }
    await assert.rejects(submitReward(f.rewards, f.get(), 2, sign, broadcast))
    assert.equal(f.campaigns.submit(f.campaignId, "123", wallet, randomUUID(), ["Another"]).status, "duplicate_human")
    assert.equal(f.rewards.ledger(f.campaignId).length, 1)
    f.campaigns.transition(f.campaignId, "closed")
    const result = await submitReward(f.rewards, f.get(), 2, sign, broadcast)
    assert.equal(result.recipient, recipient)
    assert.equal(result.amount, 100_000)
    assert.equal(result.status, "submitted")
    assert.equal(result.transaction, hash)
    assert.equal(broadcasts, 1)
    await assert.rejects(submitReward(f.rewards, result, 3, sign, broadcast))
    assert.equal(broadcasts, 1)
  } finally {
    db.close()
  }
})

test("concurrent payout attempts and SQLite reopen preserve one broadcast and reconcile only the original hash", async () => {
  const dir = mkdtempSync(join(tmpdir(), "humansignal-rewards-"))
  const file = join(dir, "payout.sqlite")
  const db = new DatabaseSync(file)
  try {
    const f = fixture(db)
    const secondId = randomUUID()
    f.campaigns.submit(f.campaignId, "456", recipient, secondId, ["Another response"])
    f.campaigns.transition(f.campaignId, "closed")
    const secondConnection = new DatabaseSync(file)
    let broadcasts = 0
    const uncertain = async () => { broadcasts++; throw new Error("Simulated transport timeout") }
    try {
      const other = openRewards(secondConnection)
      const attempts = await Promise.allSettled([
        submitReward(f.rewards, f.get(), 2, sign, uncertain),
        submitReward(other, f.get(), 2, sign, uncertain),
        submitReward(other, other.get(f.campaignId, secondId)!, 3, sign, uncertain),
      ])
      assert.deepEqual(attempts.map((result) => result.status), ["fulfilled", "rejected", "rejected"])
      assert.equal(f.get().status, "held")
      assert.equal(f.get().transaction, hash)
    } finally {
      secondConnection.close()
    }
    const reopened = new DatabaseSync(file)
    try {
      const store = openRewards(reopened)
      const held = store.get(f.campaignId, f.responseId)!
      await assert.rejects(submitReward(store, held, 3, sign, uncertain))
      assert.equal((await reconcileReward(store, held, async () => { throw new Error("Receipt unavailable") })).status, "held")
      const paid = await reconcileReward(store, held, async (reward) => {
        assert.equal(reward.transaction, hash)
        return { status: "paid", block: 101n }
      })
      assert.equal(paid.status, "paid")
      assert.equal(paid.paidBlock, "101")
      assert.equal(broadcasts, 1)
      await assert.rejects(submitReward(store, paid, 3, sign, uncertain))
      const nextCampaign = f.campaigns.create(spec)
      // The stale balance still includes the paid 100k, so that reward remains reserved in this snapshot.
      assert.equal(store.openCampaign(nextCampaign, { ...funded, balance: 400_000n }), "insufficient_reward_funds")
      assert.equal(store.openCampaign(nextCampaign, { ...funded, balance: 400_000n, block: 101n }), "opened")
    } finally {
      reopened.close()
    }
  } finally {
    db.close()
    rmSync(file, { force: true })
    rmdirSync(dir)
  }
})

test("a reservation without a persisted hash survives interruption and never signs or sends again", async () => {
  const db = new DatabaseSync(":memory:")
  try {
    const f = fixture(db)
    f.campaigns.transition(f.campaignId, "closed")
    assert.equal(f.rewards.reserve(f.get(), 2), true)
    await assert.rejects(submitReward(f.rewards, f.get(), 2, sign, async () => assert.fail("must not broadcast")))
    assert.equal((await reconcileReward(f.rewards, f.get(), async () => assert.fail("must not reconcile without hash"))).status, "reserved")
  } finally {
    db.close()
  }
})

test("finalized revert is recorded as failed and never rearms the original reward", async () => {
  const db = new DatabaseSync(":memory:")
  try {
    const f = fixture(db)
    const nextId = randomUUID()
    f.campaigns.submit(f.campaignId, "456", recipient, nextId, ["Another response"])
    f.campaigns.transition(f.campaignId, "closed")
    const submitted = await submitReward(f.rewards, f.get(), 2, sign, async () => hash)
    const failed = await reconcileReward(f.rewards, submitted, async () => ({ status: "failed", block: 101n }))
    assert.equal(failed.status, "failed")
    assert.equal(failed.transaction, hash)
    await assert.rejects(submitReward(f.rewards, failed, 3, sign, async () => assert.fail("must not rebroadcast")))
    assert.equal(f.rewards.reserve(f.rewards.get(f.campaignId, nextId)!, 3), true)
  } finally {
    db.close()
  }
})

test("an existing unfunded campaign can close and report but cannot disburse", async () => {
  const db = new DatabaseSync(":memory:")
  try {
    const campaigns = openCampaigns(db)
    const campaignId = campaigns.create(spec)
    db.prepare("UPDATE campaigns SET state='open' WHERE id=?").run(campaignId)
    const id = randomUUID()
    campaigns.submit(campaignId, "123", recipient, id, ["Legacy response"])
    campaigns.transition(campaignId, "closed")
    const rewards = openRewards(db)
    assert.equal(campaigns.report(campaignId)?.responseCount, 1)
    const reward = rewards.get(campaignId, id)!
    assert.equal(reward.status, "eligible")
    assert.equal(reward.wallet, null)
    await assert.rejects(submitReward(rewards, reward, 2, sign, async () => assert.fail("must not broadcast")))
  } finally {
    db.close()
  }
})

test("verified reward receipt requires exact tagged calldata, token, nonce, successful status and Transfer event", () => {
  const db = new DatabaseSync(":memory:")
  try {
    const f = fixture(db)
    f.campaigns.transition(f.campaignId, "closed")
    assert.equal(f.rewards.reserve(f.get(), 2), true)
    assert.equal(f.rewards.recordSigned(f.get(), hash), true)
    const reward = f.get()
    const input = rewardCalldata(reward)
    assert.deepEqual(fromDataSuffix(input)?.codes, [REWARD_ATTRIBUTION])
    const tx = { hash, nonce: 2, value: 0n, input, from: wallet, to: PRICE.asset, blockHash } as const
    const transfer = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"])
    const log = {
      address: PRICE.asset, topics: encodeEventTopics({ abi: transfer, eventName: "Transfer", args: { from: wallet, to: recipient } }),
      data: encodeAbiParameters([{ type: "uint256" }], [100_000n]),
      blockHash, blockNumber: 101n, logIndex: 1, transactionHash: hash, transactionIndex: 0, removed: false,
    } as TransactionReceipt["logs"][number]
    const receipt = { status: "success", transactionHash: hash, blockHash, blockNumber: 101n, logs: [log] } as const
    const success = { ...receipt, logs: [...receipt.logs] }
    assert.equal(matchesRewardReceipt(reward, tx, success), true)
    assert.equal(matchesRewardReceipt(reward, { ...tx, nonce: 3 }, success), false)
    assert.equal(matchesRewardReceipt(reward, { ...tx, input: "0x" }, success), false)
    assert.equal(matchesRewardReceipt(reward, tx, { ...success, status: "reverted" }), false)
    assert.equal(matchesRewardReceipt(reward, tx, { ...success, logs: [{ ...log, removed: true }] }), false)
    assert.equal(matchesRewardReceipt(reward, tx, { ...success, logs: [{ ...log, transactionHash: blockHash }] }), false)
    assert.equal(matchesRewardReceipt(reward, tx, { ...success, logs: [{ ...log, blockNumber: 102n }] }), false)
    assert.equal(matchesRewardReceipt(reward, tx, { ...success, logs: [{ ...log, address: recipient }] }), false)
    assert.equal(matchesRewardReceipt(reward, tx, { ...success, logs: [{ ...log, data: encodeAbiParameters([{ type: "uint256" }], [99_999n]) }] }), false)
  } finally {
    db.close()
  }
})


test("external reward signing binds the sender, exact transfer, nonce and approved fees", async () => {
  const account = privateKeyToAccount(generatePrivateKey())
  const wrong = privateKeyToAccount(generatePrivateKey())
  const reward = { recipient, amount: 100_000 } as const
  const request = { type: "eip1559", chainId: 42220, to: PRICE.asset, value: 0n,
    nonce: 0, gas: 50_000n, maxFeePerGas: 2n, maxPriorityFeePerGas: 1n,
    data: rewardCalldata(reward) } as const
  const cap = 100_000n
  const plan = serializeTransaction(request)
  const raw = rewardWireTransaction(await account.signTransaction(request))
  assert.equal((await validateSignedReward(raw, plan, account.address, reward, cap)).raw, raw)
  assert.throws(() => unsignedReward(plan, reward, cap - 1n))
  await assert.rejects(validateSignedReward(
    rewardWireTransaction(await wrong.signTransaction(request)), plan, account.address, reward, cap,
  ))
  for (const mutation of [{ nonce: 1 }, { chainId: 1 }, { to: account.address }, { value: 1n },
    { gas: 50_001n }, { maxPriorityFeePerGas: 2n }, { data: rewardCalldata({ recipient: wallet, amount: 100_000 }) },
    { data: rewardCalldata({ recipient, amount: 1 }) }, { data: "0x" as const }]) {
    const altered = rewardWireTransaction(await account.signTransaction({ ...request, ...mutation }))
    await assert.rejects(validateSignedReward(altered, plan, account.address, reward, cap))
  }
})
