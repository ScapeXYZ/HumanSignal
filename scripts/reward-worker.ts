import { readFileSync, realpathSync, statSync } from "node:fs"
import { isAbsolute, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { DatabaseSync } from "node:sqlite"
import { isAddress, keccak256, zeroAddress, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { createRewardChain } from "../src/reward-chain.js"
import { openRewards } from "../src/rewards.js"
import { openRewardJobs, runRewardJob } from "../src/reward-worker.js"
import { UUID } from "../src/service.js"

const repo = realpathSync(fileURLToPath(new URL("..", import.meta.url)))

function protectedFile(path: string | undefined) {
  if (!path || !isAbsolute(path) || process.platform === "win32") throw new Error("Use a protected Unix signer host")
  const resolved = realpathSync(path)
  const fromRepo = relative(repo, resolved)
  if (!isAbsolute(fromRepo) && fromRepo !== ".." && !fromRepo.startsWith(`..${sep}`)) throw new Error("Use external storage")
  const info = statSync(resolved)
  if (!info.isFile() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) {
    throw new Error("Worker files require owner-only access")
  }
  return resolved
}

function positive(value: unknown) {
  if (typeof value !== "string" || !/^[1-9]\d{0,29}$/.test(value)) throw new Error("Invalid spending cap")
  return BigInt(value)
}

async function main() {
  const [mode, ...extra] = process.argv.slice(2)
  if (extra.length || (mode !== "run-approved" && mode !== "reconcile-only")) {
    throw new Error("Specify run-approved or reconcile-only")
  }
  const wallet = process.env.REWARD_WALLET_ADDRESS
  const database = process.env.DATABASE_PATH
  if (!wallet || !isAddress(wallet) || wallet.toLowerCase() === zeroAddress || !database || !isAbsolute(database)) {
    throw new Error("Set a dedicated reward wallet and absolute database path")
  }
  const db = new DatabaseSync(realpathSync(database))
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL")
    const rewards = openRewards(db)
    const jobs = openRewardJobs(db, rewards)
    const chain = createRewardChain(process.env.CELO_RPC_URL ?? "https://forno.celo.org")
    if (mode === "reconcile-only") {
      console.log(await runRewardJob({
        jobs, rewards, chain, policy: { wallet, campaignCap: 0n, totalCap: 0n, feeCap: 0n },
        reconcileOnly: true, enabled: () => false,
      }))
      return
    }
    if (process.env.AUTO_REWARD_MODE !== "approved") throw new Error("Automatic payouts are disabled")
    const approval = protectedFile(process.env.REWARD_WORKER_APPROVAL_FILE)
    const original = readFileSync(approval, "utf8")
    const document = JSON.parse(original) as { chainId?: unknown; wallet?: string; campaigns?: unknown;
      campaignCapUSDCAtomic?: unknown; totalCapUSDCAtomic?: unknown; feeCapWei?: unknown }
    if (document.chainId !== 42220 || document.wallet?.toLowerCase() !== wallet.toLowerCase() ||
        !Array.isArray(document.campaigns) || document.campaigns.length < 1 || document.campaigns.length > 100 ||
        !document.campaigns.every((id) => typeof id === "string" && UUID.test(id))) {
      throw new Error("Malformed worker approval")
    }
    const policy = { wallet, campaignCap: positive(document.campaignCapUSDCAtomic),
      totalCap: positive(document.totalCapUSDCAtomic), feeCap: positive(document.feeCapWei) }
    if (policy.campaignCap > policy.totalCap) throw new Error("Campaign cap exceeds aggregate cap")
    const approved = new Set(document.campaigns.map((id: string) => id.toLowerCase()))
    const enabled = () => {
      try {
        // Removing or replacing the explicitly reviewed policy disables this invocation.
        return protectedFile(process.env.REWARD_WORKER_APPROVAL_FILE) === approval && readFileSync(approval, "utf8") === original
      } catch { return false }
    }
    if (!enabled()) throw new Error("Automatic payouts are disabled")
    const key = readFileSync(protectedFile(process.env.REWARD_WORKER_KEY_FILE), "utf8").trim()
    if (!/^0x[0-9a-f]{64}$/i.test(key)) throw new Error("Invalid protected signer")
    const account = privateKeyToAccount(key as Hex)
    if (account.address.toLowerCase() !== wallet.toLowerCase()) throw new Error("Signer does not match approval")
    for (const id of approved) jobs.enqueue(id, wallet)
    console.log(await runRewardJob({
      jobs, rewards, chain, policy, enabled, campaignApproved: (id) => approved.has(id),
      async signer(request) {
        const raw = await account.signTransaction(request)
        return { raw, hash: keccak256(raw) }
      },
    }))
  } finally {
    db.close()
  }
}

try {
  await main()
} catch {
  console.error("Reward worker stopped. Check policy and durable payout state.")
  process.exitCode = 1
}
