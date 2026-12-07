import { createPublicClient, getAddress, http, pad, parseAbi, verifyMessage, type Address, type Hex } from "viem"
import { celo } from "viem/chains"
import { CHAIN_IDS, HEADERS, NETWORKS } from "@selfxyz/agent-sdk/dist/constants.js"
import { buildWalletFreeRegisterUserDataAscii, computeRegistrationChallengeHash } from "@selfxyz/agent-sdk/dist/registration.js"
import { computeSigningMessage } from "@selfxyz/agent-sdk/dist/signing.js"
import jsQR from "jsqr"

// The published CommonJS entry exports the function directly.
const decodeQr = jsQR as unknown as typeof jsQR.default

const network = NETWORKS.mainnet
const chainId = CHAIN_IDS.mainnet
const registryAddress = getAddress(network.registryAddress)
const registry = {
  address: registryAddress,
  abi: parseAbi([
    "function getAgentId(bytes32) view returns (uint256)",
    "function isVerifiedAgent(bytes32) view returns (bool)",
    "function isProofFresh(uint256) view returns (bool)",
    "function getProofProvider(uint256) view returns (address)",
    "function selfProofProvider() view returns (address)",
    "function agentNonces(address) view returns (uint256)",
  ]),
}
const client = createPublicClient({ chain: celo, transport: http(network.rpcUrl, { retryCount: 0, timeout: 10_000 }) })
type WalletProvider = { request(input: { method: string; params?: string[] }): Promise<unknown> }
type RegistryReader = Pick<typeof client, "readContract">

export async function connectAgent(provider: WalletProvider | undefined) {
  if (typeof provider?.request !== "function") {
    throw new Error("Open this page in a browser with a wallet, then try again.")
  }
  const authorized = await provider.request({ method: "eth_accounts" }).catch(() => undefined)
  const accounts = Array.isArray(authorized) && authorized.length
    ? authorized : await provider.request({ method: "eth_requestAccounts" })
  if (!Array.isArray(accounts) || typeof accounts[0] !== "string") throw new Error("Select your agent account in your wallet.")
  return getAddress(accounts[0])
}

async function sign(provider: WalletProvider, address: Address, message: Hex) {
  const accounts = await provider.request({ method: "eth_accounts" })
  if (!Array.isArray(accounts) || typeof accounts[0] !== "string" || getAddress(accounts[0]) !== address) {
    throw new Error("Your wallet account changed. Reconnect it first.")
  }
  const signature = await provider.request({ method: "personal_sign", params: [message, address] })
  if (typeof signature !== "string" || !/^0x[0-9a-f]{130}$/i.test(signature) ||
      !await verifyMessage({ address, message: { raw: message }, signature: signature as Hex })) {
    throw new Error("The selected wallet account did not sign this request.")
  }
  return signature
}

export async function agentStatus(address: Address, chain: RegistryReader = client) {
  const key = pad(address)
  const id = await chain.readContract({ ...registry, functionName: "getAgentId", args: [key] })
  if (id === 0n) return { state: "unregistered" }
  const [verified, fresh, provider, self] = await Promise.all([
    chain.readContract({ ...registry, functionName: "isVerifiedAgent", args: [key] }),
    chain.readContract({ ...registry, functionName: "isProofFresh", args: [id] }),
    chain.readContract({ ...registry, functionName: "getProofProvider", args: [id] }),
    chain.readContract({ ...registry, functionName: "selfProofProvider" }),
  ])
  return { state: verified && fresh && getAddress(provider) === getAddress(self) ? "verified" : "ineligible", id: String(id) }
}

export async function registrationLink(provider: WalletProvider, address: Address, chain: RegistryReader = client) {
  if ((await agentStatus(address, chain)).state !== "unregistered") {
    throw new Error("This wallet already has a Self registration. Check its status.")
  }
  const nonce = await chain.readContract({ ...registry, functionName: "agentNonces", args: [address] })
  const message = computeRegistrationChallengeHash({ humanIdentifier: address, chainId, registryAddress, nonce })
  const signature = await sign(provider, address, message as Hex)
  const expiresAt = Date.now() + 30 * 60_000
  // Mirror the pinned Self CLI handoff. Self generates the PNG with its universal link.
  const payload = {
    version: 1, operation: "register", mode: "wallet-free", chainId, registryAddress,
    endpointType: "celo", appName: "Self Agent ID", scope: "self-agent-id",
    humanIdentifier: address, disclosures: {},
    userDefinedData: buildWalletFreeRegisterUserDataAscii({ agentAddress: address, signature }),
    expiresAt,
  }
  const encoded = btoa(JSON.stringify(payload)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  return { url: "https://agent-api.self.xyz/cli/register?payload=" + encoded, expiresAt }
}

export async function loadSelfQr(url: string) {
  const source = new URL(url)
  if (source.origin !== "https://agent-api.self.xyz" || source.pathname !== "/cli/register") {
    throw new Error("Self QR source was unexpected.")
  }
  const response = await fetch(source, {
    credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "image/png") {
    throw new Error("Self did not return a QR image.")
  }
  const png = await response.blob()
  if (png.size > 1024 * 1024) throw new Error("Self QR image was too large.")
  const bitmap = await createImageBitmap(png)
  try {
    if (bitmap.width > 1536 || bitmap.height > 1536) throw new Error("Self QR dimensions were unexpected.")
    const canvas = document.createElement("canvas")
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext("2d")
    if (!context) throw new Error("This browser cannot read the Self QR.")
    context.drawImage(bitmap, 0, 0)
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height)
    const qr = decodeQr(pixels.data, pixels.width, pixels.height, { inversionAttempts: "dontInvert" })
    if (!qr) throw new Error("Could not read the link in Self's QR.")
    const deepLink = new URL(qr.data)
    if (deepLink.origin !== "https://redirect.self.xyz" || deepLink.pathname !== "/" ||
        deepLink.username || deepLink.password || !deepLink.searchParams.get("selfApp")) {
      throw new Error("Unexpected Self app link format at " + deepLink.origin + deepLink.pathname + ".")
    }
    return { png, deepLink: deepLink.href }
  } finally {
    bitmap.close()
  }
}

export async function signedResponse(provider: WalletProvider, address: Address, url: string, body: string): Promise<RequestInit> {
  const timestamp = Date.now().toString()
  const message = computeSigningMessage(timestamp, "POST", url, body)
  const signature = await sign(provider, address, message as Hex)
  return {
    method: "POST", body, redirect: "error",
    headers: {
      "content-type": "application/json",
      [HEADERS.ADDRESS]: address,
      [HEADERS.TIMESTAMP]: timestamp,
      [HEADERS.SIGNATURE]: signature,
    },
  }
}
