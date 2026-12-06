import { toDataSuffix } from "@celo/attribution-tags"
import {
  concat, createPublicClient, decodeFunctionResult, encodeFunctionData, http, parseAbi, parseEventLogs,
  type Address, type Hex, type Transaction, type TransactionReceipt,
} from "viem"
import { celo } from "viem/chains"
import { estimateL1Fee } from "viem/op-stack"
import { PRICE } from "./service.js"
import type { Reward, RewardConfirmation } from "./rewards.js"

export const REWARD_ATTRIBUTION = "celo_7a91fd2c3632"
const usdc = PRICE.asset
const gasPriceOracle = "0x420000000000000000000000000000000000000F"
const operatorFeeAbi = parseAbi(["function getOperatorFee(uint256 gasUsed) view returns (uint256)"])
const abi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function transfer(address to, uint256 value) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
])

export function rewardCalldata(reward: Pick<Reward, "recipient" | "amount">) {
  return concat([
    encodeFunctionData({ abi, functionName: "transfer", args: [reward.recipient, BigInt(reward.amount)] }),
    toDataSuffix(REWARD_ATTRIBUTION),
  ])
}

const sameAddress = (left?: string | null, right?: string | null) =>
  Boolean(left && right && left.toLowerCase() === right.toLowerCase())

type RewardTransaction = Pick<Transaction, "hash" | "from" | "to" | "nonce" | "value" | "input" | "blockHash">
type RewardReceipt = Pick<TransactionReceipt, "transactionHash" | "status" | "blockHash" | "blockNumber" | "logs">

function matchesRewardTransaction(
  reward: Reward,
  tx: RewardTransaction,
  receipt: RewardReceipt,
) {
  return !!reward.transaction && receipt.transactionHash === reward.transaction && tx.hash === reward.transaction &&
    tx.blockHash === receipt.blockHash && sameAddress(tx.from, reward.wallet) && sameAddress(tx.to, usdc) &&
    tx.nonce === reward.nonce && tx.value === 0n && tx.input.toLowerCase() === rewardCalldata(reward).toLowerCase()
}

export function matchesRewardReceipt(reward: Reward, tx: RewardTransaction, receipt: RewardReceipt) {
  if (receipt.status !== "success" || !matchesRewardTransaction(reward, tx, receipt)) return false
  const logs = receipt.logs.filter((log) => !log.removed && sameAddress(log.address, usdc) &&
    log.transactionHash === receipt.transactionHash && log.blockHash === receipt.blockHash && log.blockNumber === receipt.blockNumber)
  const events = parseEventLogs({ abi, eventName: "Transfer", logs })
  return events.filter(({ args }) => sameAddress(args.from, reward.wallet) &&
    sameAddress(args.to, reward.recipient) && args.value === BigInt(reward.amount)).length === 1
}

export function createRewardChain(rpc: string) {
  const client = createPublicClient({ chain: celo, transport: http(rpc, { retryCount: 0, timeout: 15_000 }) })
  async function checkChain() {
    if (await client.getChainId() !== celo.id) throw new Error("Reward RPC is not Celo mainnet")
  }
  return {
    async funding(wallet: Address) {
      await checkChain()
      const block = await client.getBlock({ blockTag: "finalized", includeTransactions: false })
      if (block.number === null) throw new Error("Reward funding block unavailable")
      const [balance, decimals] = await Promise.all([
        client.readContract({ address: usdc, abi, functionName: "balanceOf", args: [wallet], blockNumber: block.number }),
        client.readContract({ address: usdc, abi, functionName: "decimals", blockNumber: block.number }),
      ])
      if (decimals !== 6) throw new Error("Unexpected reward token decimals")
      return { wallet, block: block.number, balance }
    },
    async prepare(reward: Reward, wallet: Address, maxFee: bigint) {
      await checkChain()
      if (reward.campaignState !== "closed" || reward.status !== "eligible" || !sameAddress(reward.wallet, wallet) ||
          sameAddress(reward.recipient, wallet)) throw new Error("Reward is not payable from this wallet")
      const request = { account: wallet, to: usdc, value: 0n, data: rewardCalldata(reward) } as const
      const [balance, celoBalance, pending, latest, simulation, gas, fees, l1] = await Promise.all([
        client.readContract({ address: usdc, abi, functionName: "balanceOf", args: [wallet] }),
        client.getBalance({ address: wallet }),
        client.getTransactionCount({ address: wallet, blockTag: "pending" }),
        client.getTransactionCount({ address: wallet, blockTag: "latest" }),
        client.call(request),
        client.estimateGas(request),
        client.estimateFeesPerGas(),
        estimateL1Fee(client, { ...request, gasPriceOracleAddress: gasPriceOracle }),
      ])
      if (balance < BigInt(reward.amount) || pending !== latest || !simulation.data ||
          !decodeFunctionResult({ abi, functionName: "transfer", data: simulation.data })) {
        throw new Error("Reward funding, wallet nonce, or transfer simulation failed")
      }
      const gasLimit = (gas * 110n + 99n) / 100n
      const operator = await client.readContract({
        address: gasPriceOracle, abi: operatorFeeAbi, functionName: "getOperatorFee", args: [gasLimit],
      })
      const feeCeiling = gasLimit * fees.maxFeePerGas
      if (l1 !== 0n || operator !== 0n || feeCeiling > maxFee || feeCeiling > celoBalance) {
        throw new Error("Reward fee ceiling could not be established within the approved fee and wallet balance")
      }
      return {
        chainId: celo.id, type: "eip1559", to: request.to, value: request.value, data: request.data,
        nonce: pending, gas: gasLimit, ...fees,
      } as const
    },
    broadcast(raw: Hex) {
      return client.request({ method: "eth_sendRawTransaction", params: [raw] }, { retryCount: 0 })
    },
    async confirm(reward: Reward): Promise<RewardConfirmation> {
      await checkChain()
      if (!reward.transaction) throw new Error("Reward has no transaction hash")
      const [tx, receipt, finalized] = await Promise.all([
        client.getTransaction({ hash: reward.transaction }),
        client.getTransactionReceipt({ hash: reward.transaction }),
        client.getBlock({ blockTag: "finalized", includeTransactions: false }),
      ])
      if (finalized.number === null || receipt.blockNumber > finalized.number ||
          !matchesRewardTransaction(reward, tx, receipt)) throw new Error("Reward receipt is unconfirmed or does not match")
      const canonical = await client.getBlock({ blockNumber: receipt.blockNumber, includeTransactions: false })
      if (canonical.hash !== receipt.blockHash) throw new Error("Reward receipt block is not canonical")
      if (receipt.status === "reverted") return { status: "failed", block: receipt.blockNumber }
      if (!matchesRewardReceipt(reward, tx, receipt)) throw new Error("Successful receipt lacks the exact reward transfer")
      return { status: "paid", block: receipt.blockNumber }
    },
  }
}
