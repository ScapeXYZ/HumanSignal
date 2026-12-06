import { createPublicClient, http, type Address, type Hash } from "viem"
import { celo } from "viem/chains"
import { REPORT_CHAIN_ID, verifyReportAnchor, type AnchorExpectation } from "./report-integrity.js"

export function createReportAnchorChain(rpc: string) {
  const client = createPublicClient({ chain: celo, transport: http(rpc, { retryCount: 0, timeout: 15_000 }) })
  async function checkChain() {
    const chain = await client.getChainId()
    if (chain !== REPORT_CHAIN_ID) throw new Error("Anchor RPC must be Celo mainnet")
    return chain
  }
  return {
    async prepareNonce(sender: Address) {
      await checkChain()
      const [code, confirmed, pending] = await Promise.all([
        client.getCode({ address: sender }),
        client.getTransactionCount({ address: sender, blockTag: "latest" }),
        client.getTransactionCount({ address: sender, blockTag: "pending" }),
      ])
      if ((code !== undefined && code !== "0x") || confirmed !== pending) {
        throw new Error("Use a code-free anchor sender with no pending transactions")
      }
      return confirmed
    },
    async verify(report: unknown, expected: AnchorExpectation) {
      const chainId = await checkChain()
      const hash: Hash = expected.transaction
      const [tx, receipt, finalized] = await Promise.all([
        client.getTransaction({ hash }),
        client.getTransactionReceipt({ hash }),
        client.getBlock({ blockTag: "finalized", includeTransactions: false }),
      ])
      const [block, recipientCode] = await Promise.all([
        client.getBlock({ blockNumber: receipt.blockNumber, includeTransactions: false }),
        client.getCode({ address: expected.sender, blockNumber: receipt.blockNumber }),
      ])
      return verifyReportAnchor(report, expected, {
        chainId, tx, receipt, finalizedBlock: finalized.number, canonicalBlockHash: block.hash, recipientCode,
      })
    },
  }
}
