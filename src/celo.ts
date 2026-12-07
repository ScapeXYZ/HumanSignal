import { createPublicClient, getAddress, http, pad, parseAbi, parseEventLogs, type Address, type TransactionReceipt } from "viem"
import { celo } from "viem/chains"
import { NETWORKS } from "@selfxyz/agent-sdk"
import { PRICE, type TransferEvidence } from "./service.js"

export const paymentEvents = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
])
const selfNullifierAbi = parseAbi(["function getHumanNullifier(uint256 agentId) view returns (uint256)"])
const selfRegistry = getAddress(NETWORKS.mainnet.registryAddress)
const accountRegistry = {
  address: selfRegistry,
  abi: parseAbi([
    "function getAgentId(bytes32) view returns (uint256)",
    "function isVerifiedAgent(bytes32) view returns (bool)",
    "function isProofFresh(uint256) view returns (bool)",
    "function getProofProvider(uint256) view returns (address)",
    "function selfProofProvider() view returns (address)",
  ]),
}

export function matchesPaymentReceipt(
  receipt: Pick<TransactionReceipt, "status" | "transactionHash" | "logs">,
  { transaction, payer, payTo, nonce }: TransferEvidence,
) {
  if (receipt.status !== "success" || receipt.transactionHash.toLowerCase() !== transaction.toLowerCase()) return false
  const logs = receipt.logs.filter((log) => log.address.toLowerCase() === PRICE.asset.toLowerCase())
  const events = parseEventLogs({ abi: paymentEvents, logs })
  // Circle marks the authorization used immediately before emitting its transfer.
  return events.some((event, index) => {
    const transfer = events[index + 1]
    return event.eventName === "AuthorizationUsed" &&
      event.args.authorizer.toLowerCase() === payer.toLowerCase() &&
      event.args.nonce.toLowerCase() === nonce.toLowerCase() &&
      transfer?.eventName === "Transfer" && transfer.logIndex === event.logIndex + 1 &&
      transfer.args.from.toLowerCase() === payer.toLowerCase() &&
      transfer.args.to.toLowerCase() === payTo.toLowerCase() &&
      transfer.args.value === BigInt(PRICE.amount)
  })
}

export function createCeloEvidence(rpcUrl: string, timeout = 10_000) {
  const client = createPublicClient({
    chain: celo, transport: http(rpcUrl, { timeout, retryCount: 0 }),
  })

  async function checkChain() {
    if (await client.getChainId() !== celo.id) throw new Error("RPC is not Celo mainnet")
  }

  return {
    checkChain,
    async eligibleAccount(wallet: Address, expectedId: string) {
      const key = pad(wallet)
      const id = await client.readContract({ ...accountRegistry, functionName: "getAgentId", args: [key] })
      if (id === 0n || String(id) !== expectedId) return false
      const [valid, fresh, provider, self] = await Promise.all([
        client.readContract({ ...accountRegistry, functionName: "isVerifiedAgent", args: [key] }),
        client.readContract({ ...accountRegistry, functionName: "isProofFresh", args: [id] }),
        client.readContract({ ...accountRegistry, functionName: "getProofProvider", args: [id] }),
        client.readContract({ ...accountRegistry, functionName: "selfProofProvider" }),
      ])
      return valid && fresh && getAddress(provider) === getAddress(self)
    },
    resolveNullifier(agentId: bigint) {
      return client.readContract({
        address: selfRegistry,
        abi: selfNullifierAbi, functionName: "getHumanNullifier", args: [agentId],
      })
    },
    async research() {
      const block = await client.getBlock({ blockTag: "finalized" })
      if (!block.hash || block.number === null) throw new Error("Missing finalized block evidence")
      const utilizationBps = block.gasLimit > 0n ? block.gasUsed * 10_000n / block.gasLimit : null
      return {
        topic: "celo-network-snapshot",
        evidenceMode: "celo-mainnet-rpc",
        finalizedBlock: block.number.toString(),
        blockHash: block.hash,
        blockTimeUtc: new Date(Number(block.timestamp) * 1000).toISOString(),
        transactionCount: block.transactions.length,
        baseFeePerGasWei: block.baseFeePerGas?.toString() ?? null,
        gasUsed: block.gasUsed.toString(),
        gasLimit: block.gasLimit.toString(),
        gasUtilizationBps: utilizationBps === null ? null : Number(utilizationBps),
        observation: "Gas utilization describes block capacity used in this finalized block. It is a one-block observation.",
        evidenceUrl: `https://celoscan.io/block/${block.number}`,
      }
    },
    async confirm(evidence: TransferEvidence) {
      const receipt = await client.waitForTransactionReceipt({
        hash: evidence.transaction, timeout: 15_000, checkReplacement: false,
      })
      if (!matchesPaymentReceipt(receipt, evidence)) {
        throw new Error("Receipt lacks matching USDC authorization and transfer")
      }
    },
  }
}
