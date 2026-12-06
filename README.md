# HumanSignal

The H1 `/research` endpoint is a Celo integration probe. It sells a finalized network snapshot to a Self-verified buyer for 0.01 USDC to exercise identity verification, x402 settlement and onchain receipt confirmation. The report records a block hash, UTC timestamp, transaction count, base fee and gas utilization, with a CeloScan evidence link. Campaign-level human uniqueness is a separate HumanSignal product requirement.

## Local checks

Use Node 24 or newer. This app uses Node's built-in SQLite module.

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd test
```

Tests label their simulated registry, facilitator, research and settlement evidence. They use ephemeral keys and never submit payments. [Verification record](test/RESULTS.md)

## Mainnet preparation

1. Enroll the new HumanSignal project in the Verified Agent Payments track and use its issued ERC-8021 attribution code. Confirm the required ERC-8004 registry with the organizer. Register the x402 seller's exact PayTo address under the HumanSignal entry before collecting payment. The official facilitator submits x402 settlements, and the event FAQ uses PayTo for attribution. [Event rules and FAQ](https://www.loops.house/agents-open-for-business) · [Attribution SDK](https://github.com/celo-org/attribution-tags)
2. Prepare a canonical ERC-8004 registration JSON with the research agent's name, description and service URL, and set `x402Support` to true. After authorization, publish that metadata at a stable URL, then call `register(agentURI)` on Celo mainnet Identity Registry `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` from the project's designated agent wallet. Use `toDataSuffix(issuedCode)` from `@celo/attribution-tags` and Viem's `concat([encodedRegisterCalldata, suffix])` as the transaction data. Read the ID from the mined `Registered` event, check the tag with `verifyTx({ client, hash })`, and add the chain, registry and ID to the registration metadata. [Canonical registration guide](https://docs.celo.org/build/agents/8004) · [Celo attribution guide](https://docs.celo.org/build/agents/attribution-tags)
3. After authorization, register a fresh linked Self buyer using the pinned `self-agent` steps in SOURCES.md. The approval flow includes scanning a supported document in the Self app. Export the secp256k1 key to a restricted file outside the repository. The same key signs requests and authorizes USDC. Ensure the Self proof is current and the buyer meets the SDK's default one-agent policy. Confirm with the organizer how the Self registration's sponsored transaction is attributed before relying on it for judging. [Exact commands](SOURCES.md#self-agent-id) · [Self CLI](https://docs.self.xyz/docs/agent-id/cli/)
4. Prepare a mainnet facilitator API key via the Celo x402 dashboard and ensure the seller has settlement credits. Copy `.env.example` to `.env` locally and populate the seller and buyer values on their respective machines. Keep the buyer key file separate and out of the seller environment. Fund the buyer with mainnet USDC only after authorization. [Facilitator setup](https://docs.celo.org/build/agents/x402#getting-an-api-key)

## Approved mainnet proof

Run this procedure only once mainnet execution is approved and the setup above is complete. The seller uses the hosted mainnet facilitator. In PowerShell, start `npm.cmd run seller` and verify the unpaid denial with:

```powershell
curl.exe -i http://127.0.0.1:3000/research -H "Content-Type: application/json" --data "{}"
```

Expect `401` with no payment challenge. To send the first signed request and handle the ensuing `402` and paid retry:

```powershell
$purchaseId = [guid]::NewGuid().ToString()
npm.cmd run buyer -- $purchaseId
```

Keep the purchase ID and reuse it for retries. A successful response includes the report and decoded payment receipt. Record the request ID, proof and settlement transaction hashes and block evidence. Independently check the USDC transfer's payer, amount and registered PayTo in CeloScan. Never record private keys, Self session tokens or payment authorization headers in public evidence.

The seller listens on loopback by default. Keep the SQLite file on a durable local volume. Mainnet deployment and live settlement await approval. See [Architecture](ARCHITECTURE.md) for held purchases.
