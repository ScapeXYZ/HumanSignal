import { existsSync, readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { getAddress, isHash, zeroAddress } from "viem"
import { openCampaigns } from "../src/campaign.js"
import { createReportAnchorChain } from "../src/report-anchor-chain.js"
import { openReportAnchors } from "../src/report-anchors.js"
import { REPORT_ATTRIBUTION, REPORT_CHAIN_ID, reportDigest } from "../src/report-integrity.js"
import { UUID } from "../src/service.js"

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""))
}

async function main() {
  const [mode, ...args] = process.argv.slice(2)
  const chain = createReportAnchorChain(process.env.E1_EVIDENCE_RPC_URL ?? process.env.CELO_RPC_URL ?? "https://forno.celo.org")
  if (mode === "verify") {
    const [reportPath, openingPath, campaignId, sender, transaction, ...extra] = args
    if (!reportPath || !openingPath || !UUID.test(campaignId ?? "") || !sender ||
        !transaction || !isHash(transaction) || extra.length) throw new Error("Invalid verification arguments")
    const anchorSender = getAddress(sender)
    if (anchorSender === zeroAddress) throw new Error("Invalid expected anchor sender")
    const opening = readJson(openingPath) as {
      version?: unknown; salt?: unknown; campaignId?: unknown; transaction?: unknown; nonce?: unknown
    } | null
    if (opening?.version !== 1 || opening.campaignId !== campaignId.toLowerCase() ||
        typeof opening.transaction !== "string" || opening.transaction.toLowerCase() !== transaction.toLowerCase() ||
        typeof opening.salt !== "string" || !isHash(opening.salt) ||
        typeof opening.nonce !== "number" || !Number.isSafeInteger(opening.nonce) || opening.nonce < 0) {
      throw new Error("Commitment opening does not match expected campaign or transaction")
    }
    const result = await chain.verify(readJson(reportPath), {
      campaignId: campaignId.toLowerCase(), sender: anchorSender, transaction, salt: opening.salt, nonce: opening.nonce,
    })
    console.log(JSON.stringify({ verified: true, campaignId, transaction, sender: anchorSender,
      reportDigest: result.digest, commitment: result.commitment, block: result.block.toString() }, null, 2))
    return
  }
  const [id, hash, ...extra] = args
  if (!["prepare", "inspect-reserved", "record-hash", "reconcile", "disclose"].includes(mode) || !UUID.test(id ?? "") ||
      extra.length || (mode === "record-hash" ? !hash || !isHash(hash) : hash !== undefined)) {
    throw new Error("Invalid anchor arguments")
  }
  const campaignId = id.toLowerCase()
  const file = process.env.DATABASE_PATH ?? "data/humansignal.sqlite"
  if (!existsSync(file)) throw new Error("Seller database not found")
  const db = new DatabaseSync(file)
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL")
    const report = openCampaigns(db).report(campaignId)
    if (!report) throw new Error("Only a closed campaign can be anchored")
    const store = openReportAnchors(db)
    const current = store.get(campaignId)
    if (current && current.digest !== reportDigest(report)) throw new Error("Reserved report has changed")
    if (mode === "prepare" || mode === "inspect-reserved") {
      const sender = getAddress(process.env.REPORT_ANCHOR_SENDER ?? "")
      if (sender === zeroAddress || sender.toLowerCase() === process.env.REWARD_WALLET_ADDRESS?.toLowerCase()) {
        throw new Error("Use a dedicated anchor wallet distinct from the reward wallet")
      }
      if (mode === "inspect-reserved" && (current?.status !== "reserved" || current.sender !== sender.toLowerCase())) {
        throw new Error("No matching unsigned reservation")
      }
      const { intent, created } = mode === "inspect-reserved" && current
        ? { intent: current, created: false }
        : store.reserve(report, sender, current?.nonce ?? await chain.prepareNonce(sender))
      console.log(JSON.stringify({
        campaignId, status: intent.status, transaction: intent.transaction,
        ...(created || mode === "inspect-reserved" ? { unsignedTransaction: {
          chainId: REPORT_CHAIN_ID, type: "eip1559", from: sender, to: sender, value: "0",
          nonce: intent.nonce, data: intent.calldata,
        }, commitment: intent.commitment, attribution: REPORT_ATTRIBUTION } : {}),
      }, null, 2))
    } else if (mode === "record-hash") {
      if (!isHash(hash)) throw new Error("Invalid transaction hash")
      const intent = store.recordHash(campaignId, hash)
      console.log(JSON.stringify({ campaignId, transaction: intent.transaction, status: intent.status }))
    } else if (mode === "reconcile") {
      const intent = await store.reconcile(report, chain.verify)
      console.log(JSON.stringify({ campaignId, transaction: intent.transaction, status: intent.status, block: intent.confirmedBlock }))
      if (intent.status !== "confirmed") process.exitCode = 1
    } else {
      if (current?.status !== "confirmed") throw new Error("Only a confirmed opening can be disclosed")
      console.log(JSON.stringify({ version: 1, campaignId, salt: current.salt,
        transaction: current.transaction, nonce: current.nonce }, null, 2))
    }
  } finally {
    db.close()
  }
}

try {
  await main()
} catch {
  // RPC errors can contain credential-bearing URLs. Keep failure output free of report data and salts.
  console.error("Report integrity operation failed. Check the command, supplied evidence and reservation before proceeding.")
  process.exitCode = 1
}
