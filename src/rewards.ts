import type { DatabaseSync } from "node:sqlite"
import type { Address, Hash, Hex } from "viem"
import { writeTransaction } from "./store.js"

export interface FundingSnapshot {
  wallet: Address
  balance: bigint
  block: bigint
}

type PayoutState = "reserved" | "broadcasting" | "submitted" | "held" | "paid" | "failed"
export type RewardConfirmation = { status: "paid" | "failed"; block: bigint }
export interface Reward {
  campaignId: string
  responseId: string
  recipient: Address
  amount: number
  status: "accrued" | "eligible" | PayoutState
  campaignState: "draft" | "open" | "closed"
  wallet: Address | null
  nonce: number | null
  transaction: Hash | null
  paidBlock: string | null
}

export function openRewards(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS campaign_funding (
      campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id),
      wallet TEXT NOT NULL, funding_block INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS reward_payouts (
      campaign_id TEXT NOT NULL, response_id TEXT NOT NULL, wallet TEXT NOT NULL,
      nonce INTEGER NOT NULL CHECK(nonce >= 0), tx_hash TEXT UNIQUE, paid_block INTEGER,
      state TEXT NOT NULL CHECK(state IN ('reserved','broadcasting','submitted','held','paid','failed')),
      PRIMARY KEY (campaign_id,response_id), UNIQUE(wallet,nonce),
      FOREIGN KEY (campaign_id,response_id) REFERENCES campaign_rewards(campaign_id,response_id),
      CHECK(state != 'paid' OR (tx_hash IS NOT NULL AND paid_block IS NOT NULL))
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_reward_per_wallet
      ON reward_payouts(wallet) WHERE state IN ('reserved','broadcasting','submitted','held');
  `)
  const draft = db.prepare("SELECT budget FROM campaigns WHERE id=? AND state='draft'")
  const fund = db.prepare("INSERT INTO campaign_funding VALUES (?,?,?)")
  const open = db.prepare("UPDATE campaigns SET state='open' WHERE id=? AND state='draft'")
  const latestFunding = db.prepare("SELECT max(funding_block) AS block FROM campaign_funding WHERE wallet=?")
  const commitments = db.prepare(`
    SELECT c.budget AS amount FROM campaign_funding f JOIN campaigns c ON c.id=f.campaign_id
      WHERE f.wallet=? AND c.state='open'
    UNION ALL
    SELECT r.amount FROM campaign_funding f JOIN campaigns c ON c.id=f.campaign_id
      JOIN campaign_rewards r ON r.campaign_id=c.id
      LEFT JOIN reward_payouts p ON p.campaign_id=r.campaign_id AND p.response_id=r.response_id
      WHERE f.wallet=? AND c.state='closed' AND (p.paid_block IS NULL OR p.paid_block>?)
  `)
  const projection = `
    SELECT r.campaign_id AS campaignId, r.response_id AS responseId, r.recipient, r.amount, c.state AS campaignState,
      coalesce(p.state,r.status) AS status, f.wallet, p.nonce, p.tx_hash AS "transaction",
      CAST(p.paid_block AS TEXT) AS paidBlock
    FROM campaign_rewards r JOIN campaigns c ON c.id=r.campaign_id
      LEFT JOIN campaign_funding f ON f.campaign_id=r.campaign_id
      LEFT JOIN reward_payouts p ON p.campaign_id=r.campaign_id AND p.response_id=r.response_id
  `
  const single = db.prepare(projection + " WHERE r.campaign_id=? AND r.response_id=?")
  const list = db.prepare(projection + " WHERE r.campaign_id=? ORDER BY r.response_id")
  const accountHistory = db.prepare(`
    SELECT r.campaign_id AS campaignId, r.response_id AS responseId, c.objective, r.amount,
      CASE WHEN p.state='paid' AND p.paid_block IS NOT NULL THEN 'Paid'
        WHEN p.state IS NOT NULL THEN 'Under review'
        WHEN r.status='eligible' THEN 'Eligible' ELSE 'Pending' END AS status,
      CASE WHEN p.state='paid' AND p.paid_block IS NOT NULL THEN p.tx_hash END AS "transaction"
    FROM campaign_rewards r JOIN campaigns c ON c.id=r.campaign_id
    JOIN campaign_responses a ON a.campaign_id=r.campaign_id AND a.id=r.response_id
    LEFT JOIN reward_payouts p ON p.campaign_id=r.campaign_id AND p.response_id=r.response_id
    WHERE r.recipient=? AND a.agent=? ORDER BY r.rowid DESC LIMIT 100
  `)
  const claim = db.prepare(`
    INSERT INTO reward_payouts(campaign_id,response_id,wallet,nonce,state)
    VALUES (?,?,?,?,'reserved') ON CONFLICT DO NOTHING
  `)
  const signed = db.prepare(`
    UPDATE reward_payouts SET state='broadcasting', tx_hash=?
    WHERE campaign_id=? AND response_id=? AND state='reserved'
  `)
  const submitted = db.prepare(`
    UPDATE reward_payouts SET state='submitted'
    WHERE campaign_id=? AND response_id=? AND state='broadcasting'
  `)
  const hold = db.prepare("UPDATE reward_payouts SET state='held' WHERE campaign_id=? AND response_id=? AND state NOT IN ('paid','failed')")
  const finish = db.prepare(`
    UPDATE reward_payouts SET state=?, paid_block=?
    WHERE campaign_id=? AND response_id=? AND tx_hash=? AND state IN ('broadcasting','submitted','held')
  `)
  function get(campaignId: string, responseId: string) {
    return single.get(campaignId, responseId) as unknown as Reward | undefined
  }
  function reservedFunding(snapshot: FundingSnapshot) {
    return commitments.all(snapshot.wallet.toLowerCase(), snapshot.wallet.toLowerCase(), snapshot.block)
      .reduce((total, row) => total + BigInt(String(row.amount)), 0n)
  }
  return {
    get,
    fundingCovers(snapshot: FundingSnapshot) {
      const last = latestFunding.get(snapshot.wallet.toLowerCase())?.block
      return (last == null || snapshot.block >= BigInt(String(last))) && snapshot.balance >= reservedFunding(snapshot)
    },
    accountHistory(wallet: Address) {
      return accountHistory.all(wallet.toLowerCase(), wallet.toLowerCase())
    },
    ledger(campaignId: string) {
      return list.all(campaignId) as unknown as Reward[]
    },
    openCampaign(campaignId: string, snapshot: FundingSnapshot) {
      return writeTransaction(db, () => {
        const campaign = draft.get(campaignId)
        if (!campaign) return "invalid_campaign_transition"
        const wallet = snapshot.wallet.toLowerCase()
        const last = latestFunding.get(wallet)?.block
        if (last != null && snapshot.block < BigInt(String(last))) return "stale_reward_funding"
        const reserved = BigInt(String(campaign.budget)) + reservedFunding(snapshot)
        if (snapshot.balance < reserved) return "insufficient_reward_funds"
        fund.run(campaignId, wallet, snapshot.block)
        open.run(campaignId)
        return "opened"
      })
    },
    reserve(reward: Reward, nonce: number, guard?: (fresh: Reward) => boolean) {
      return writeTransaction(db, () => {
        const fresh = get(reward.campaignId, reward.responseId)
        if (!fresh || fresh.campaignState !== "closed" || fresh.status !== "eligible" || !fresh.wallet ||
            (guard && !guard(fresh))) return false
        return claim.run(fresh.campaignId, fresh.responseId, fresh.wallet, nonce).changes === 1
      })
    },
    recordSigned(reward: Reward, hash: Hash) {
      return signed.run(hash, reward.campaignId, reward.responseId).changes === 1
    },
    recordSubmitted(reward: Reward) {
      submitted.run(reward.campaignId, reward.responseId)
    },
    hold(reward: Reward) {
      hold.run(reward.campaignId, reward.responseId)
    },
    finish(reward: Reward, confirmation: RewardConfirmation) {
      finish.run(confirmation.status, confirmation.status === "paid" ? confirmation.block : null,
        reward.campaignId, reward.responseId, reward.transaction)
    },
  }
}

export async function reconcileReward(
  store: ReturnType<typeof openRewards>, reward: Reward, confirm: (reward: Reward) => Promise<RewardConfirmation>,
) {
  if (reward.status === "paid" || reward.status === "failed" || !reward.transaction) return reward
  try {
    const confirmation = await confirm(reward)
    store.finish(reward, confirmation)
  } catch {
    store.hold(reward)
  }
  return store.get(reward.campaignId, reward.responseId)!
}

export async function submitReward(
  store: ReturnType<typeof openRewards>, reward: Reward, nonce: number,
  sign: () => Promise<{ raw: Hex; hash: Hash }>, broadcast: (raw: Hex) => Promise<Hash>, guard?: (fresh: Reward) => boolean,
) {
  if (!store.reserve(reward, nonce, guard)) throw new Error("Reward unavailable, already reserved, or reward wallet has an unresolved payout")
  try {
    const { raw, hash } = await sign()
    if (!store.recordSigned(reward, hash)) throw new Error("Reservation changed")
    const sent = await broadcast(raw)
    if (sent.toLowerCase() !== hash.toLowerCase()) throw new Error("Unexpected broadcast hash")
    store.recordSubmitted(reward)
  } catch {
    store.hold(reward)
  }
  return store.get(reward.campaignId, reward.responseId)!
}
