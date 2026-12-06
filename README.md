# HumanSignal

HumanSignal runs research campaigns with Self-verified participation, campaign-level human uniqueness and paid reports. The H1 `/research` endpoint remains a Celo integration probe. It sells a finalized network snapshot to exercise identity verification, x402 settlement and onchain receipt confirmation.

## Local checks

Use Node 24 or newer. This app uses Node's built-in SQLite module.

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd test
```

Tests label their simulated registry, facilitator, research and settlement evidence. They use ephemeral keys and never submit payments. [Verification record](test/RESULTS.md)

## H2 campaign workflow

Use the seller's existing `X402_API_KEY`, `SELLER_PAY_TO`, `RESEARCH_URL` and durable `DATABASE_PATH` settings. Set `REWARD_WALLET_ADDRESS` to the public Celo address dedicated to rewards. Generate an operator token in the seller terminal and keep it in the seller secret store for subsequent runs. Without this token, the operator endpoints are disabled.

```powershell
$env:CAMPAIGN_ADMIN_TOKEN = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
npm.cmd run seller
```

In the operator terminal, load the same token from the secret store into `CAMPAIGN_ADMIN_TOKEN`. The operator creates a draft and opens it. Creation requires an objective, one to twenty distinct questions, a participant target from one to 1,000, and integer USDC amounts in base units. The budget must cover the target times the per-participant reward. This records a budget commitment in SQLite.

```powershell
$base = 'http://127.0.0.1:3000'
$operator = @{ Authorization = "Bearer $env:CAMPAIGN_ADMIN_TOKEN" }
$spec = Read-Host 'Path to your campaign JSON file'
$campaign = Invoke-RestMethod "$base/campaigns" -Method Post -Headers $operator -ContentType 'application/json' -InFile $spec
$campaignId = $campaign.id
Invoke-RestMethod "$base/campaigns/$campaignId/state" -Method Post -Headers $operator -ContentType 'application/json' -Body '{"state":"open"}'
```

The campaign JSON uses `objective`, `questions` (an array of strings), `target`, `reward`, and `budget`. For Temi Van's rice quality pilot, use `target` 3, `reward` 100000 and `budget` 300000. Opening checks finalized Celo USDC funding and reserves that budget against the configured wallet in SQLite. Use loopback locally and HTTPS for remote operator and participant traffic.

Share `GET /campaigns/{campaignId}` with participants so they can read the questions. Each participant sets `RESEARCH_URL` to the seller's probe URL and `BUYER_KEY_FILE` to their own protected Self key file. They save their answers as a JSON array of strings in question order, then submit with the command below. Use the same response UUID and answers if the first request needs a retry. Tell participants that reports include verbatim answer text with response references, and ask them to omit identifying information from answers.

```powershell
$responseId = [guid]::NewGuid().ToString()
$answersFile = Read-Host 'Path to your answers JSON file'
npm.cmd run participate -- $campaignId $responseId $answersFile
```

Once responses are collected, the operator closes the campaign. Closing freezes the response set, makes accrued rewards eligible for later payout, and makes the report available for purchase. The operator-only rewards endpoint shows response IDs, recipient addresses, amounts, and payout states. Transfers require a separate operator command and owner approval. Funds remain in the reward wallet until paid.

```powershell
Invoke-RestMethod "$base/campaigns/$campaignId/state" -Method Post -Headers $operator -ContentType 'application/json' -Body '{"state":"closed"}'
Invoke-RestMethod "$base/campaigns/$campaignId/rewards" -Headers $operator
```

An approved live report purchase uses the buyer's Self key, the expected seller PayTo, and 0.01 USDC on Celo. The H2 buyer signs a campaign-bound EIP-3009 authorization. Save the purchase UUID and reuse it for follow-up attempts, including a held settlement.

```powershell
$purchaseId = [guid]::NewGuid().ToString()
npm.cmd run buyer -- $purchaseId $campaignId
```

The response contains a deterministic report and the payment receipt after independent chain confirmation. Use [Architecture](ARCHITECTURE.md) for purchase recovery and campaign limitations.

## H4.1 reward payout review

Use one dedicated reward wallet and the same durable SQLite file for the seller and payout operator. The pilot requires at least **0.30 Celo USDC** in that wallet at a finalized block, plus CELO for transfer fees. Keep all other spending from that wallet out of the pilot. The independent report purchase is a separate **0.01 USDC** x402 payment funded by Temi Van.

Set `REWARD_WALLET_ADDRESS` and `DATABASE_PATH` in the payout operator's environment. Only the operator process needs `REWARD_KEY_FILE`, a path to a restricted, securely provisioned secp256k1 key file outside the repository. Keep the key outside the seller's environment and logs. The payout command verifies that the key derives the campaign's funding wallet. A draft created before H4.1 can use funded opening. Already open or closed legacy campaigns remain readable and can close normally, and require reconciliation outside this payout command because they have no funding reservation.

Use the accepted response ID from the operator ledger and a CELO fee cap. These commands show the sequence. Run the broadcast command only with separate owner approval for that payout.

```powershell
node --env-file-if-exists=.env --import tsx scripts/reward-payout.ts quote $campaignId $responseId $feeCapCELO
node --env-file-if-exists=.env --import tsx scripts/reward-payout.ts broadcast-approved $campaignId $responseId $feeCapCELO
node --env-file-if-exists=.env --import tsx scripts/reward-payout.ts reconcile $campaignId $responseId
```

The command checks the exact tagged transfer and fee ceiling before signing. It reserves the reward and wallet nonce, records the locally computed hash before the single broadcast, and marks a reward paid only after checking the finalized Celo receipt. On uncertainty, use `reconcile` for the original hash. An unresolved reservation blocks further payouts from that wallet. If the process stopped before broadcast, operator investigation and an approved recovery procedure are required to release it. A finalized revert is recorded as `failed` without rearming that reward. The command has no resend or replacement operation. [Celo USDC configuration](https://docs.celo.org/build/agents/x402#supported-payment-tokens-on-celo) · [ERC-20 transfer](https://eips.ethereum.org/EIPS/eip-20#transfer) · [Celo attribution SDK](https://github.com/celo-org/attribution-tags)

## Roadmap

**H4.2 source review.** Versioned canonical report serialization, a salted Keccak-256 commitment in tagged Celo calldata, durable intent and receipt reconciliation, and independent verification are implemented. Live anchoring requires separate approval. [Protocol and operator procedure](REPORT_INTEGRITY.md)

**H5 browser interface.** Open the seller origin (for local use, `http://127.0.0.1:3000`). The browser uses the existing campaign API. It serves the landing page, operator workspace, participant guide, report viewer, and public evidence. Use `npm.cmd run build` to compile the seller and copy the web assets to `dist`. Run the built server with `node --env-file-if-exists=.env dist/src/seller.js`.

- **Operator.** Configure a separate 32-byte random hex `WEB_OPERATOR_PASSWORD` in the seller environment alongside `CAMPAIGN_ADMIN_TOKEN`. Use only loopback HTTP or the configured HTTPS origin. Enter the web password on the workspace page. The browser receives an expiring HttpOnly session cookie. The campaign bearer token stays on the server. A new sign-in replaces the prior browser session. Campaign creation, opening and closing use the existing authorized routes and funding checks.
- **Production session.** Run one seller instance with one Node process and its durable SQLite database. The web session and sign-in attempt budget live only in that process. A restart invalidates the active session and clears the attempt budget. Each process accepts up to five sign-in attempts in a rolling minute across all clients. Once exhausted, further attempts receive the same generic failure as a wrong password. Existing signed-in operators can continue using their session. Use HTTPS in production and omit request bodies and credential headers from proxy logs.
- **Participant.** Open the campaign invitation, enter answers and download the answers JSON. Use Self Agent ID onboarding, including the Self mobile app for the passport check, and configure `BUYER_KEY_FILE` locally. Run the displayed submission command from this repository. The local client signs and submits. The browser never collects passport data or signing keys.
- **Buyer.** Load a closed campaign, review the 0.01 USDC price, and prepare the local purchase command. Use a verified Self agent, your protected buyer configuration, and the confirmed seller PayTo. The command spends funds when approved and run. Reuse its purchase ID for reconciliation. Open the buyer's saved JSON on the Reports page. The browser keeps the report text local and sends only the receipt reference to the seller. The seller checks the completed campaign purchase and its USDC receipt independently. H4.2 verifies report contents separately.
- **Report integrity.** The Reports page links to the existing H4.2 local verifier. Give that verifier the extracted report object, the private opening file, and the expected campaign, publisher, and transaction from trusted evidence. The browser page accepts no salts or opening files.

## Mainnet preparation

See [E1 eligibility](ELIGIBILITY.md) for the current read-only ERC-8004 preflight, independent payment evidence command and approval gates.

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
