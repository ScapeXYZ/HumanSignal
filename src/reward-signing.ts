import { keccak256, parseTransaction, recoverTransactionAddress, type Address, type Hex } from "viem"
import type { Readable } from "node:stream"
import { PRICE } from "./service.js"
import { rewardCalldata } from "./reward-chain.js"
import type { Reward } from "./rewards.js"

export function rewardWireTransaction(value: unknown) {
  if (typeof value !== "string" || !/^0x02(?:[0-9a-f]{2}){1,512}$/i.test(value)) throw new Error("Invalid reward transaction")
  return value as `0x02${string}`
}

export function unsignedReward(raw: `0x02${string}`, reward: Pick<Reward, "recipient" | "amount">, feeCap: bigint) {
  const tx = parseTransaction(raw)
  if (tx.chainId !== 42220 || tx.to?.toLowerCase() !== PRICE.asset.toLowerCase() ||
      (tx.value ?? 0n) !== 0n || tx.data?.toLowerCase() !== rewardCalldata(reward).toLowerCase() ||
      !Number.isSafeInteger(tx.nonce) || tx.nonce! < 0 || !tx.gas || !tx.maxFeePerGas ||
      tx.maxPriorityFeePerGas === undefined || tx.maxPriorityFeePerGas > tx.maxFeePerGas ||
      tx.gas * tx.maxFeePerGas > feeCap || tx.accessList?.length) throw new Error("Unexpected reward transaction terms")
  return tx
}

export async function validateSignedReward(
  raw: `0x02${string}`, expected: `0x02${string}`, wallet: Address,
  reward: Pick<Reward, "recipient" | "amount">, feeCap: bigint,
) {
  const plan = unsignedReward(expected, reward, feeCap)
  const tx = unsignedReward(raw, reward, feeCap)
  if (!tx.r || !tx.s || tx.nonce !== plan.nonce || tx.gas !== plan.gas ||
      tx.maxFeePerGas !== plan.maxFeePerGas || tx.maxPriorityFeePerGas !== plan.maxPriorityFeePerGas ||
      (await recoverTransactionAddress({ serializedTransaction: raw })).toLowerCase() !== wallet.toLowerCase()) {
    throw new Error("Signature or reserved transaction parameters do not match")
  }
  return { raw: raw as Hex, hash: keccak256(raw) }
}

export async function* rewardMessages(input: Readable) {
  let pending = ""
  for await (const chunk of input) {
    pending += String(chunk)
    let end: number
    while ((end = pending.indexOf("\n")) !== -1) {
      if (end > 4096) throw new Error("Reward signer message too large")
      const message: unknown = JSON.parse(pending.slice(0, end))
      pending = pending.slice(end + 1)
      yield message
    }
    if (pending.length > 4096) throw new Error("Reward signer message too large")
  }
  if (pending) throw new Error("Incomplete reward signer message")
}
