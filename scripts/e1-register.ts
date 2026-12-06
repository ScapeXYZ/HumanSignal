import { fromDataSuffix, toDataSuffix, verifyTx } from "@celo/attribution-tags"
import { concat, createPublicClient, encodeFunctionData, formatEther, getAddress, http, isHash, parseAbi, parseEventLogs, zeroAddress } from "viem"
import { celo } from "viem/chains"
import { estimateL1Fee, estimateOperatorFee } from "viem/op-stack"

const [mode, hash] = process.argv.slice(2)
const registry = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432"
const abi = parseAbi([
  "function register(string agentURI) returns (uint256)",
  "function ownerOf(uint256 agentId) view returns (address)",
  "function tokenURI(uint256 agentId) view returns (string)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
])

function https(value: string | undefined, name: string) {
  if (!value) throw new Error(`Set ${name}`)
  const url = new URL(value)
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error(`${name} must be a public HTTPS URL`)
  return url.href
}

if (!["metadata", "prepare", "verify"].includes(mode)) throw new Error("Use metadata, prepare or verify <tx hash>")
const metadata = {
  type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
  name: "HumanSignal",
  description: "Self-verified research campaigns with human uniqueness, traceable results and x402 report purchases.",
  image: https(process.env.HS_IMAGE_URL, "HS_IMAGE_URL"),
  services: [{ name: "web", endpoint: https(process.env.HS_SERVICE_URL, "HS_SERVICE_URL") }],
  x402Support: true,
  active: true,
}
if (mode === "metadata") {
  console.log(JSON.stringify(metadata, null, 2))
} else {
  const owner = getAddress(process.env.HS_OWNER ?? "")
  const enrolledOwner = getAddress(process.env.LOOPS_OWNER ?? "")
  if (owner === zeroAddress || owner !== enrolledOwner) throw new Error("HS_OWNER must match the agent wallet on the HumanSignal Loops entry")
  const code = process.env.HS_ATTRIBUTION_CODE
  if (!code || !/^[a-z0-9_]{1,32}$/.test(code)) throw new Error("Set HS_ATTRIBUTION_CODE to the issued HumanSignal Loops code")
  const uri = https(process.env.HS_METADATA_URL, "HS_METADATA_URL")
  const hosted = await fetch(uri, { redirect: "error", signal: AbortSignal.timeout(10_000) })
  if (!hosted.ok) throw new Error(`Registration metadata returned HTTP ${hosted.status}`)
  const published = await hosted.json() as Record<string, unknown>
  if (!published || Object.entries(metadata).some(([key, value]) =>
    key === "services"
      ? !Array.isArray(published.services) || published.services.length !== 1 ||
        published.services[0]?.name !== "web" || published.services[0]?.endpoint !== metadata.services[0].endpoint
      : published[key] !== value)) throw new Error("Hosted metadata does not match the generated HumanSignal fields")

  const data = concat([encodeFunctionData({ abi, functionName: "register", args: [uri] }), toDataSuffix(code)])
  if (fromDataSuffix(data)?.codes.join() !== code) throw new Error("Attribution tag round-trip failed")
  const client = createPublicClient({ chain: celo, transport: http(process.env.E1_EVIDENCE_RPC_URL) })
  if (await client.getChainId() !== celo.id || !(await client.getCode({ address: registry }))) throw new Error("Celo mainnet registry unavailable")

  if (mode === "prepare") {
    const tx = { account: owner, to: registry, data, value: 0n } as const
    const [gas, price, l1, operator, balance] = await Promise.all([
      client.estimateGas(tx),
      client.getGasPrice(),
      estimateL1Fee(client, { ...tx, gasPriceOracleAddress: "0x420000000000000000000000000000000000000F" }),
      estimateOperatorFee(client, tx),
      client.getBalance({ address: owner }),
    ])
    const total = gas * price + l1 + operator
    console.log(JSON.stringify({
      chainId: celo.id, from: owner, to: registry, value: "0", data, metadata: uri, attribution: code,
      gas: gas.toString(), weiPerGas: price.toString(), l1CELO: formatEther(l1), estimatedOperatorCELO: formatEther(operator),
      estimatedTotalCELO: formatEther(total), ownerBalanceCELO: formatEther(balance), balanceCoversEstimate: balance >= total,
    }, null, 2))
    if (balance < total) process.exitCode = 1
  } else {
    if (!hash || !isHash(hash)) throw new Error("Supply the mined registration transaction hash")
    const [transaction, receipt, tag] = await Promise.all([
      client.getTransaction({ hash }), client.getTransactionReceipt({ hash }), verifyTx({ client, hash }),
    ])
    const registered = parseEventLogs({ abi, eventName: "Registered", logs: receipt.logs }).find((event) =>
      getAddress(event.address) === registry && getAddress(event.args.owner) === owner && event.args.agentURI === uri)
    if (!registered || receipt.status !== "success" || getAddress(transaction.from) !== owner ||
        !transaction.to || getAddress(transaction.to) !== registry || transaction.value !== 0n ||
        transaction.input.toLowerCase() !== data.toLowerCase() || tag?.codes.join() !== code) {
      throw new Error("Receipt, sender, calldata, attribution or Registered event does not match")
    }
    const agentId = registered.args.agentId
    const [currentOwner, currentUri] = await Promise.all([
      client.readContract({ address: registry, abi, functionName: "ownerOf", args: [agentId] }),
      client.readContract({ address: registry, abi, functionName: "tokenURI", args: [agentId] }),
    ])
    if (getAddress(currentOwner) !== owner || currentUri !== uri) throw new Error("Current ERC-8004 owner or URI does not match")
    console.log(JSON.stringify({
      agentId: agentId.toString(), owner, uri, attribution: code,
      agentRegistry: `eip155:42220:${registry}`, explorer: `https://celoscan.io/tx/${hash}`,
    }, null, 2))
  }
}
