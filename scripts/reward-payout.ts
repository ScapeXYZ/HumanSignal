import { existsSync, readFileSync, realpathSync } from "node:fs"
import { isAbsolute, relative, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { formatEther, isAddress, keccak256, parseEther, zeroAddress, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { createRewardChain, REWARD_ATTRIBUTION } from "../src/reward-chain.js"
import { openRewards, reconcileReward, submitReward } from "../src/rewards.js"
import { UUID } from "../src/service.js"

async function main() {
  const [mode, campaignId, responseId, fee, ...extra] = process.argv.slice(2)
  if (!["quote", "broadcast-approved", "reconcile"].includes(mode) || !UUID.test(campaignId ?? "") ||
      !UUID.test(responseId ?? "") || extra.length || (mode === "reconcile" ? fee !== undefined :
        !/^\d+(?:\.\d{1,18})?$/.test(fee ?? "") || parseEther(fee) <= 0n)) {
    console.error("Usage: reward-payout.ts <quote|broadcast-approved|reconcile> <campaign UUID> <response UUID> [approved CELO fee cap]")
    process.exitCode = 1
    return
  }
  const file = process.env.DATABASE_PATH ?? "data/humansignal.sqlite"
  if (!existsSync(file)) throw new Error("Missing seller database")
  const db = new DatabaseSync(file)
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL")
    const store = openRewards(db)
    const reward = store.get(campaignId.toLowerCase(), responseId.toLowerCase())
    if (!reward) throw new Error("Reward not found")
    const chain = createRewardChain(process.env.CELO_RPC_URL ?? "https://forno.celo.org")
    if (mode === "reconcile") {
      const result = await reconcileReward(store, reward, chain.confirm)
      console.log(JSON.stringify(result, null, 2))
      if (result.status !== "paid") process.exitCode = 1
      return
    }
    const wallet = process.env.REWARD_WALLET_ADDRESS
    if (!wallet || !isAddress(wallet) || wallet === zeroAddress) throw new Error("Set REWARD_WALLET_ADDRESS")
    const request = await chain.prepare(reward, wallet, parseEther(fee))
    console.log(JSON.stringify({
      campaignId: reward.campaignId, responseId: reward.responseId, from: wallet, recipient: reward.recipient,
      amountUSDCAtomic: reward.amount, chainId: request.chainId, token: request.to, nonce: request.nonce,
      attribution: REWARD_ATTRIBUTION, feeCeilingCELO: formatEther(request.gas * request.maxFeePerGas),
    }))
    if (mode === "quote") return

    const keyPath = process.env.REWARD_KEY_FILE
    if (!keyPath) throw new Error("Missing key file")
    const resolved = realpathSync(keyPath)
    const pathFromRepo = relative(realpathSync(new URL("..", import.meta.url)), resolved)
    if (!isAbsolute(pathFromRepo) && pathFromRepo !== ".." && !pathFromRepo.startsWith(`..${sep}`)) throw new Error()
    const key = readFileSync(resolved, "utf8").trim()
    if (!/^0x[0-9a-f]{64}$/i.test(key)) throw new Error()
    const account = privateKeyToAccount(key as Hex)
    if (account.address.toLowerCase() !== wallet.toLowerCase()) throw new Error()
    const result = await submitReward(store, reward, request.nonce, async () => {
      const raw = await account.signTransaction(request)
      return { raw, hash: keccak256(raw) }
    }, chain.broadcast)
    console.log(JSON.stringify(result, null, 2))
    if (result.status !== "submitted") process.exitCode = 1
  } finally {
    db.close()
  }
}

try {
  await main()
} catch {
  // RPC errors can contain a signed transaction or a credential-bearing URL.
  console.error("Reward operation stopped. Check configuration and the reward ledger before further action.")
  process.exitCode = 1
}
