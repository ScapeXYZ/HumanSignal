import { randomBytes } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import { getAddress, isHash, toHex, zeroAddress, type Address, type Hash, type Hex } from "viem"
import { anchorCalldata, reportCampaignId, reportCommitment, reportDigest, type AnchorExpectation } from "./report-integrity.js"
import { writeTransaction } from "./store.js"

interface AnchorIntent {
  campaignId: string
  sender: Address
  nonce: number
  digest: Hash
  salt: Hex
  commitment: Hash
  calldata: Hex
  transaction: Hash | null
  status: "reserved" | "recorded" | "held" | "confirmed"
  confirmedBlock: string | null
}

export function openReportAnchors(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS report_anchors (
      campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id),
      sender TEXT NOT NULL, nonce INTEGER NOT NULL CHECK(nonce >= 0),
      digest TEXT NOT NULL, salt TEXT NOT NULL, commitment TEXT NOT NULL UNIQUE, calldata TEXT NOT NULL,
      tx_hash TEXT UNIQUE, confirmed_block INTEGER,
      status TEXT NOT NULL CHECK(status IN ('reserved','recorded','held','confirmed')),
      UNIQUE(sender,nonce),
      CHECK((status='reserved' AND tx_hash IS NULL) OR (status!='reserved' AND tx_hash IS NOT NULL)),
      CHECK((status='confirmed') = (confirmed_block IS NOT NULL))
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_report_anchor_per_sender
      ON report_anchors(sender) WHERE status!='confirmed';
  `)
  const closed = db.prepare("SELECT 1 FROM campaigns WHERE id=? AND state='closed'")
  const getIntent = db.prepare(`
    SELECT campaign_id AS campaignId, sender, nonce, digest, salt, commitment, calldata,
      tx_hash AS "transaction", status, CAST(confirmed_block AS TEXT) AS confirmedBlock
    FROM report_anchors WHERE campaign_id=?
  `)
  const insert = db.prepare(`
    INSERT INTO report_anchors(campaign_id,sender,nonce,digest,salt,commitment,calldata,status)
    VALUES (?,?,?,?,?,?,?,'reserved') ON CONFLICT DO NOTHING
  `)
  const record = db.prepare("UPDATE report_anchors SET tx_hash=?, status='recorded' WHERE campaign_id=? AND status='reserved'")
  const hold = db.prepare("UPDATE report_anchors SET status='held' WHERE campaign_id=? AND tx_hash=? AND status='recorded'")
  const complete = db.prepare(`
    UPDATE report_anchors SET status='confirmed', confirmed_block=?
    WHERE campaign_id=? AND tx_hash=? AND status IN ('recorded','held')
  `)

  function get(id: string) {
    return getIntent.get(id) as unknown as AnchorIntent | undefined
  }
  return {
    get,
    reserve(report: unknown, sender: Address, nonce: number) {
      const campaignId = reportCampaignId(report)
      const digest = reportDigest(report)
      const address = getAddress(sender).toLowerCase() as Address
      if (address === zeroAddress || !Number.isSafeInteger(nonce) || nonce < 0) throw new Error("Invalid anchor account or nonce")
      return writeTransaction(db, () => {
        if (!closed.get(campaignId)) throw new Error("An anchor requires a closed campaign")
        const prior = get(campaignId)
        if (prior) {
          if (prior.sender !== address || prior.digest !== digest) throw new Error("Existing report anchor differs")
          return { intent: prior, created: false }
        }
        const salt = toHex(randomBytes(32))
        const commitment = reportCommitment(campaignId, digest, salt)
        if (!insert.run(campaignId, address, nonce, digest, salt, commitment, anchorCalldata(commitment)).changes) {
          throw new Error("Anchor sender has an unresolved reservation or the nonce is already reserved")
        }
        return { intent: get(campaignId)!, created: true }
      })
    },
    recordHash(campaignId: string, hash: Hash) {
      if (!isHash(hash)) throw new Error("Invalid transaction hash")
      const transaction = hash.toLowerCase()
      return writeTransaction(db, () => {
        const intent = get(campaignId)
        if (!intent || (intent.transaction && intent.transaction !== transaction)) throw new Error("Anchor reservation does not match hash")
        if (!intent.transaction) record.run(transaction, campaignId)
        return get(campaignId)!
      })
    },
    async reconcile(
      report: unknown, check: (report: unknown, expected: AnchorExpectation) => Promise<{ block: bigint }>,
    ) {
      const campaignId = reportCampaignId(report)
      const intent = get(campaignId)
      if (!intent || intent.digest !== reportDigest(report)) throw new Error("Report does not match the reserved anchor")
      if (!intent.transaction || intent.status === "confirmed") return intent
      const expected = { campaignId, transaction: intent.transaction, nonce: intent.nonce, sender: intent.sender, salt: intent.salt }
      let evidence
      try {
        evidence = await check(report, expected)
      } catch {
        hold.run(campaignId, intent.transaction)
        return get(campaignId)!
      }
      complete.run(evidence.block, campaignId, intent.transaction)
      return get(campaignId)!
    },
  }
}
