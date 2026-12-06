import { toDataSuffix } from "@celo/attribution-tags"
import {
  concat, encodeAbiParameters, isHash, keccak256,
  type Address, type Hash, type Hex,
} from "viem"
import { UUID } from "./service.js"

export const REPORT_CHAIN_ID = 42220
export const REPORT_ATTRIBUTION = "celo_7a91fd2c3632"
const domain = "HumanSignal:report-integrity:v1"
const marker = "0x48535201"

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean") return JSON.stringify(value)
  if (typeof value === "string") return JSON.stringify(value)
  if (typeof value === "number" && Number.isSafeInteger(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return "[" + Array.from(value, canonicalJson).join(",") + "]"
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>
    return "{" + Object.keys(record).sort().map((key) =>
      canonicalJson(key) + ":" + canonicalJson(record[key])).join(",") + "}"
  }
  throw new Error("Report contains a value outside the canonical JSON format")
}

export function reportCampaignId(report: unknown) {
  const id = (report as { campaignId?: unknown } | null)?.campaignId
  if (typeof id !== "string" || !UUID.test(id) || id !== id.toLowerCase()) {
    throw new Error("Report campaign ID must be a lowercase UUID v4")
  }
  return id
}

export function canonicalReportBytes(report: unknown) {
  reportCampaignId(report)
  return new TextEncoder().encode(canonicalJson({ report, version: 1 }))
}

export function reportDigest(report: unknown) {
  return keccak256(canonicalReportBytes(report))
}

export function reportCommitment(campaignId: string, digest: Hash, salt: Hex) {
  reportCampaignId({ campaignId })
  if (!isHash(digest) || !isHash(salt)) throw new Error("Report digest and salt must each be 32 bytes")
  return keccak256(encodeAbiParameters(
    [{ type: "string" }, { type: "uint256" }, { type: "string" }, { type: "bytes32" }, { type: "bytes32" }],
    [domain, BigInt(REPORT_CHAIN_ID), campaignId, digest, salt],
  ))
}

export function anchorCalldata(commitment: Hash) {
  return concat([marker, commitment, toDataSuffix(REPORT_ATTRIBUTION)])
}

export interface AnchorExpectation {
  campaignId: string
  sender: Address
  transaction: Hash
  salt: Hex
  nonce?: number
}

export interface AnchorEvidence {
  chainId: number
  finalizedBlock: bigint | null
  canonicalBlockHash: Hash | null
  recipientCode: Hex | undefined
  tx: {
    hash: Hash; chainId?: number; type: string; from: Address; to: Address | null
    nonce: number; value: bigint; input: Hex; blockHash: Hash | null; blockNumber: bigint | null
  }
  receipt: { transactionHash: Hash; status: string; blockHash: Hash; blockNumber: bigint }
}

export function verifyReportAnchor(report: unknown, expected: AnchorExpectation, evidence: AnchorEvidence) {
  if (reportCampaignId(report) !== expected.campaignId) throw new Error("Report campaign mismatch")
  const digest = reportDigest(report)
  const commitment = reportCommitment(expected.campaignId, digest, expected.salt)
  const { tx, receipt } = evidence
  const sender = expected.sender.toLowerCase()
  if (evidence.chainId !== REPORT_CHAIN_ID || tx.chainId !== REPORT_CHAIN_ID || tx.type !== "eip1559" ||
      tx.hash.toLowerCase() !== expected.transaction.toLowerCase() ||
      receipt.transactionHash.toLowerCase() !== expected.transaction.toLowerCase() ||
      tx.from.toLowerCase() !== sender || tx.to?.toLowerCase() !== sender || tx.value !== 0n ||
      (expected.nonce !== undefined && tx.nonce !== expected.nonce) ||
      tx.input.toLowerCase() !== anchorCalldata(commitment).toLowerCase()) {
    throw new Error("Anchor transaction does not match the expected report, chain, sender or hash")
  }
  if (receipt.status !== "success" || tx.blockHash !== receipt.blockHash || tx.blockNumber !== receipt.blockNumber ||
      evidence.canonicalBlockHash !== receipt.blockHash || evidence.finalizedBlock === null ||
      receipt.blockNumber > evidence.finalizedBlock ||
      (evidence.recipientCode !== undefined && evidence.recipientCode !== "0x")) {
    throw new Error("Anchor receipt is unsuccessful, noncanonical, unfinalized, or targets a contract")
  }
  return { digest, commitment, block: receipt.blockNumber }
}
