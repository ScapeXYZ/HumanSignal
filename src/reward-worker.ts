import type { DatabaseSync } from "node:sqlite"
import type { Address, Hash, Hex } from "viem"
import { reconcileReward, submitReward, type FundingSnapshot, type Reward, type RewardConfirmation, type openRewards } from "./rewards.js"

type Rewards = ReturnType<typeof openRewards>
type Job = { campaignId: string; responseId: string }

export function openRewardJobs(db: DatabaseSync, rewards: Rewards) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS automatic_reward_jobs (
      campaign_id TEXT NOT NULL, response_id TEXT NOT NULL, wallet TEXT NOT NULL,
      PRIMARY KEY(campaign_id,response_id),
      FOREIGN KEY(campaign_id,response_id) REFERENCES campaign_rewards(campaign_id,response_id)
    ) STRICT
  `)
  const enqueue = db.prepare(`
    INSERT INTO automatic_reward_jobs
    SELECT r.campaign_id,r.response_id,f.wallet FROM campaign_rewards r
    JOIN campaigns c ON c.id=r.campaign_id JOIN campaign_funding f ON f.campaign_id=c.id
    WHERE c.id=? AND c.state='closed' AND r.status='eligible' AND f.wallet=?
    ON CONFLICT DO NOTHING
  `)
  const columns = "SELECT j.campaign_id AS campaignId, j.response_id AS responseId FROM automatic_reward_jobs j"
  const pending = db.prepare(columns + `
    LEFT JOIN reward_payouts p ON p.campaign_id=j.campaign_id AND p.response_id=j.response_id
    WHERE j.wallet=? AND p.state IS NULL ORDER BY j.rowid LIMIT 1`)
  const reviewing = db.prepare(columns + `
    JOIN reward_payouts p ON p.campaign_id=j.campaign_id AND p.response_id=j.response_id
    WHERE j.wallet=? AND p.state IN ('reserved','broadcasting','submitted','held') ORDER BY j.rowid LIMIT 1`)
  const exposure = db.prepare(`
    SELECT r.campaign_id AS campaignId,r.amount FROM reward_payouts p
    JOIN campaign_rewards r ON r.campaign_id=p.campaign_id AND r.response_id=p.response_id
    WHERE p.wallet=?`)
  function reward(statement: typeof pending, wallet: Address) {
    const job = statement.get(wallet.toLowerCase()) as Job | undefined
    return job && rewards.get(job.campaignId, job.responseId)
  }
  return {
    enqueue: (id: string, wallet: Address) => Number(enqueue.run(id, wallet.toLowerCase()).changes),
    next: (wallet: Address) => reward(pending, wallet),
    reviewing: (wallet: Address) => reward(reviewing, wallet),
    capsAllow(reward: Reward, wallet: Address, campaignCap: bigint, totalCap: bigint) {
      let campaign = BigInt(reward.amount)
      let total = campaign
      // Count every recorded attempt, including manual, held and failed payouts.
      for (const row of exposure.iterate(wallet.toLowerCase())) {
        const amount = BigInt(String(row.amount))
        total += amount
        if (row.campaignId === reward.campaignId) campaign += amount
        if (total > totalCap || campaign > campaignCap) return false
      }
      return total <= totalCap && campaign <= campaignCap
    },
  }
}

export interface RewardWorkerPolicy {
  wallet: Address
  campaignCap: bigint
  totalCap: bigint
  feeCap: bigint
}

type Quote = { nonce: number; gas: bigint; maxFeePerGas: bigint }
type WorkerOptions<T extends Quote> = {
  jobs: ReturnType<typeof openRewardJobs>
  rewards: Rewards
  policy: RewardWorkerPolicy
  enabled(): boolean
  reconcileOnly?: boolean
  campaignApproved?(campaignId: string): boolean
  chain: {
    funding(wallet: Address): Promise<FundingSnapshot>
    prepare(reward: Reward, wallet: Address, cap: bigint): Promise<T>
    confirm(reward: Reward): Promise<RewardConfirmation>
    broadcast(raw: Hex): Promise<Hash>
  }
  signer?(request: T): Promise<{ raw: Hex; hash: Hash }>
}

export async function runRewardJob<T extends Quote>(options: WorkerOptions<T>) {
  const { policy, jobs, rewards, chain, signer } = options
  const reviewing = jobs.reviewing(policy.wallet)
  if (reviewing) {
    if (!reviewing.transaction) return "held"
    return (await reconcileReward(rewards, reviewing, chain.confirm)).status
  }
  if (options.reconcileOnly || !options.enabled() || !signer) return "disabled"
  const allowed = (reward: Reward) => options.enabled() && options.campaignApproved?.(reward.campaignId) === true
  const reward = jobs.next(policy.wallet)
  if (!reward) return "idle"
  if (!allowed(reward) || policy.campaignCap <= 0n || policy.totalCap < policy.campaignCap || policy.feeCap <= 0n) return "blocked"
  try {
    const funding = await chain.funding(policy.wallet)
    if (funding.wallet.toLowerCase() !== policy.wallet.toLowerCase() || !rewards.fundingCovers(funding)) return "blocked"
    const transaction = await chain.prepare(reward, policy.wallet, policy.feeCap)
    if (transaction.gas <= 0n || transaction.maxFeePerGas <= 0n ||
        transaction.gas * transaction.maxFeePerGas > policy.feeCap) return "blocked"
    const check = () => {
      if (!allowed(reward)) throw new Error("Automatic payouts disabled")
    }
    const result = await submitReward(rewards, reward, transaction.nonce, () => {
      check()
      return signer(transaction)
    }, (raw) => {
      check()
      return chain.broadcast(raw)
    }, (fresh) => allowed(fresh) && fresh.recipient === reward.recipient && fresh.amount === reward.amount &&
      fresh.wallet === policy.wallet.toLowerCase() && rewards.fundingCovers(funding) &&
      jobs.capsAllow(fresh, policy.wallet, policy.campaignCap, policy.totalCap))
    return result.status
  } catch {
    return "blocked"
  }
}
