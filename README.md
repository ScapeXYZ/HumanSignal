# HumanSignal

**Real people. Real insights. Verifiable participation.**

Teams need to know whether feedback came from distinct people before they act on it. HumanSignal is a general-purpose platform for verified feedback and research. It is designed for traditional businesses and services, restaurants, retailers and e-commerce brands, SaaS and fintech products, Web3 apps and exchanges, and AI products and autonomous research agents.

HumanSignal accepts one response per verified human per campaign, even if the same person controls multiple agents. That person can participate in another campaign. Self verifies eligibility and wallet control. Truthfulness and independence require separate evidence.

## Live application and how to test

[Home](https://humansignal.isholadigital.tech/) · [Open app](https://humansignal.isholadigital.tech/account) · [Participate](https://humansignal.isholadigital.tech/participate) · [Reports](https://humansignal.isholadigital.tech/report) · [Public proof](https://humansignal.isholadigital.tech/proof)

**Start here for free.** Open a public page or choose **Open app → Verify with Self** in a browser with a wallet. An eligible wallet signs a fresh login challenge. If registration is needed, the official Self QR or phone link appears only after you choose to verify. The account shows this wallet’s accepted response references and recorded reward status. Public proof is available without an account. Research administration uses separate operator authentication.

### Join a campaign in your browser

1. Open the operator’s invitation in a browser with a wallet. On a phone, use your wallet’s built-in browser. Use the wallet you want associated with your response and any reward.
2. Connect your wallet on Celo mainnet (chain ID `42220`). If your wallet already has a fresh Self Agent ID, HumanSignal checks it automatically.
3. If prompted, select **Prepare Self verification** and sign the registration message in your wallet. On mobile, select **Open Self**. On desktop, scan the QR with your phone. Complete the identity check in the official Self app, return to HumanSignal, and wait for the verified state. You need the Self app and a [supported identity document](https://docs.self.xyz/docs/self-enterprise/reference/supported-countries/) for new verification.
4. Answer the question, review what you are about to share, then sign and submit using your wallet. Save the accepted response reference. HumanSignal never asks for your wallet key or identity document.

A live campaign invitation is needed to submit feedback. The browser handoff was checked with an isolated fixture and disposable wallet. A real participant’s phone verification and submitted response are pending. [Release verification](test/RESULTS.md#browser-participant-release-h52-and-h53)

**Run the unpaid production check.** Install Git and Node.js 24+ with npm. The first request needs no wallet or account and should return HTTP `401` with no `payment-required` header (PowerShell):

```powershell
curl.exe -i -X POST -H 'Content-Type: application/json' --data '{}' https://humansignal.isholadigital.tech/research
```

To test the signed **buyer probe**, use your own existing, fresh **Self Agent ID on Celo mainnet (chain ID 42220)** and a secp256k1 agent key that you control. Use a separately managed CLI agent and keep its key in a restricted file outside this repository. Browser participants can use the flow above without exporting a wallet key. [CLI onboarding and verification](SOURCES.md#self-agent-id-onboarding)

```powershell
git clone https://github.com/ScapeXYZ/HumanSignal..git humansignal
cd humansignal
npm.cmd ci
$env:RESEARCH_URL = 'https://humansignal.isholadigital.tech/research'
$env:SELLER_PAY_TO = '0x29EB3a22d8F95d70ce0f1dcbE2F7E8c82A59D815'
$env:LOOPS_PAY_TO = $env:SELLER_PAY_TO
$env:BUYER_KEY_FILE = Read-Host 'Path to your protected Self agent key file'
$env:E1_BUYER_ADDRESS = Read-Host 'Your public Self agent wallet address'
$env:E1_SELF_AGENT_ID = Read-Host 'Your numeric Self Agent ID'
$env:E1_EVIDENCE_RPC_URL = 'https://forno.celo.org'
$requestId = [guid]::NewGuid().ToString()
node --import tsx scripts/e1-proof.ts $requestId probe
```

The proof verifies your registry status and prints `401 unsigned; no payment quote` followed by `402 Self verified`. It checks that the quote is bound to the public HTTPS resource, Celo mainnet, **0.01 USDC** and the configured PayTo. The command above needs no USDC balance and creates no payment authorization. `LOOPS_PAY_TO` here supplies the expected address for quote verification. Final Loops enrollment is unconfirmed.

For an explicitly approved paid report test, use at least **0.01 Celo mainnet USDC** in the buyer's Self agent wallet. Confirm the token address and chain before funding. Testnet faucet balances cannot fund a mainnet payment. The Celo facilitator submits the settlement and pays its gas. [Celo x402 token and funding guide](https://docs.celo.org/build/agents/x402)

## Product screenshots

The Home, Account, Participate, and Proof screenshots show the current production business release. Account shows the team wallet’s empty reward history. Participate shows the public invitation entry before a campaign is loaded. The Reports screenshot shows the public lookup flow.

| | |
| --- | --- |
| [![HumanSignal landing page](docs/screenshots/landing.webp)](docs/screenshots/landing.webp) **Home.** Product overview and entry points. | [![HumanSignal verified account](docs/screenshots/account.webp)](docs/screenshots/account.webp) **Account.** Team-controlled Self Agent ID 280 and its empty reward history. |
| [![Participant interface](docs/screenshots/participate.webp)](docs/screenshots/participate.webp) **Participate.** Open an invitation to reach the wallet and Self verification steps. | [![Report interface](docs/screenshots/report.webp)](docs/screenshots/report.webp) **Reports.** Closed-campaign lookup and local report verification. |

[Mobile account entry](docs/screenshots/account-mobile.webp)

[![Public proof page](docs/screenshots/proof.webp)](docs/screenshots/proof.webp)

**Proof.** Public receipts and verification links, available without signing in.

## Core workflow

1. **Create.** An approved business owner uses [Your research](https://humansignal.isholadigital.tech/business), or the platform operator uses [Research administration](https://humansignal.isholadigital.tech/workspace). Set an objective, meaningful text questions, a participant target, a fixed USDC reward per accepted response, and a total USDC budget. For example, 10 participants at 0.20 USDC each require 2 USDC. This is illustrative.
2. **Open and collect.** Opening checks and reserves finalized USDC reward funding. The operator shares the campaign invitation. Participants open it in a browser with a wallet and connect their account. A new Self user opens the official QR or phone link, completes verification in the Self app and returns to the invitation.
3. **Verify once per human.** Participants type answers in a simple browser form and sign the feedback with their verified Self Agent ID wallet. The seller checks the signature and uses a campaign-scoped human identifier to reject a second response. Campaigns support text questions and answers. Rating scales, multiple-choice schemas, and AI-generated recommendations remain unimplemented.
4. **Close and report.** Closing freezes the accepted responses. The report groups answers by exact text and includes counts, response references and limitations.
5. **Purchase.** An eligible buyer loads the closed campaign. After approval to spend, the buyer uses their own Self agent and Celo mainnet USDC to purchase the report for 0.01 USDC.
6. **Check evidence.** The seller checks the onchain payment before releasing the report. The buyer can open their saved JSON in Reports and verify the receipt reference.

```powershell
# Optional participant CLI. Set BUYER_KEY_FILE and RESEARCH_URL as above.
npm.cmd run participate -- $campaignId $responseId $answersFile

# Buyer. Set BUYER_KEY_FILE, RESEARCH_URL and SELLER_PAY_TO as above.
# Run only after approving the 0.01 USDC payment.
npm.cmd run buyer -- $purchaseId $campaignId
```

Use the UUIDs displayed or generated for each operation. Retain the original response UUID and answer file for a response retry. Retain the original purchase UUID when reconciling an uncertain settlement. The participant succeeds on HTTP `200` with an accepted response UUID. A paid buyer receives HTTP `200` with a report and a payment receipt. This campaign workflow is implemented and covered by deterministic tests. A full customer campaign has yet to run on mainnet.

## Architecture

```mermaid
flowchart TD
    O["Business owner or research operator"] --> C["HumanSignal campaign: draft, funded open, close"]
    P["Self-verified participant"] --> S["Self Agent ID signature and Celo registry verification"]
    C --> U["SQLite: one accepted response per campaign and human"]
    S --> U
    U --> R["Accepted research responses"]
    R --> D["Closed campaign: deterministic report"]
    B["Eligible report buyer"] --> S
    S --> X["x402 quote and buyer-bound authorization"]
    D --> X
    X --> F["Celo facilitator: USDC settlement on mainnet"]
    F --> V["Independent receipt check and report delivery"]
    E["Verified project evidence: ERC-8004 ID 10301 and ERC-8021 tag"] -.-> C
```

The diagram shows the implemented campaign flow. The Self/x402 path and project registration have verified mainnet **integration probe** evidence. The live customer campaign, reward payouts and report anchoring remain pending. [Technical architecture](ARCHITECTURE.md)

## Sponsor integrations

| Integration | What HumanSignal verifies |
| --- | --- |
| Self Agent ID | Signature, freshness, registry proof, Self provider and replay protection precede access. Unsigned and invalid signatures received `401` in production. Both deployed routes set `.sybilLimit(0)` to allow multiple agent identities per human. Campaign submissions independently resolve the registry nullifier and enforce per-campaign uniqueness. [Request gate](src/service.ts#L56) · [Deployed verifier settings](src/seller.ts#L47) · [Nullifier check](src/campaign-http.ts#L90) · [Uniqueness tests](test/campaign.test.ts#L254) |
| Celo x402 | Valid Self requests can receive an exact USDC quote on Celo mainnet. Payment authorization must match the authenticated payer and purchase. The seller confirms the USDC receipt independently of the facilitator before delivery. [Seller](src/service.ts#L143) · [Receipt checks](src/celo.ts#L12) |
| ERC-8004 and ERC-8021 | Canonical Celo agent ID `10301` is recorded in the public registration metadata. The registration transaction used HumanSignal's attribution code `celo_7a91fd2c3632`. Celo's x402 facilitator settlement is attributed through the Loops PayTo enrollment process, which remains unconfirmed. [Agent metadata](agent.json) · [Eligibility evidence](ELIGIBILITY.md) |

## Verified onchain and production evidence

| Evidence | Verified result |
| --- | --- |
| Production HTTPS, unpaid | Agent `280` received `402` for 0.01 Celo USDC after an unsigned `401`. Quote PayTo was `0x29EB3a22d8F95d70ce0f1dcbE2F7E8c82A59D815`. The run stopped at the quote. [Verification record](ELIGIBILITY.md#unpaid-production-integration-proof) |
| Earlier team-controlled mainnet payment | The integration probe returned paid `200` and unlocked the snapshot report. Independent receipt checks matched USDC `AuthorizationUsed` and `Transfer` at block `84680741`. [Celo receipt](https://celoscan.io/tx/0xff0ccf44d4dba0e673e7e4b0ff4382c6817eb1f6a80171d605e4d512018bef6e) |
| ERC-8004 registration | ID `10301`, owner `0x6F028ad68C888845B06f70033d7797a186811F77`, tagged with `celo_7a91fd2c3632`. [Celo receipt](https://celoscan.io/tx/0x8a135319a1f3ffa0f883461f2348ce084fa5a0495d197482debe15c4186113ff) |
| Same-human limit | Deterministic test with real SDK signing, a simulated registry and disposable SQLite. One response was accepted, the other returned `409 duplicate_human`, and one reward ledger entry accrued. [Test](test/campaign.test.ts#L254) |

## Local installation and testing

After cloning, run the commands below with Node.js 24+ and npm. On macOS or Linux, use `npm` in place of `npm.cmd`. Tests use fixtures and require no wallet keys or payments.

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
```

For a local seller, use [.env.example](.env.example) to configure your own credentials. The seller needs a Celo facilitator API key and a seller PayTo. Enable Workspace with separate operator credentials. Keep secrets out of Git. Run `npm.cmd run seller` and open `http://127.0.0.1:3000`. See the [dependency and mainnet references](SOURCES.md) and [operator and recovery notes](ARCHITECTURE.md).

## Current implementation and pilot status

- **Live:** production business release [`8edd3ff`](https://github.com/ScapeXYZ/HumanSignal./commit/8edd3fffe1c4f8df7c1fc6410b6848381fb8bdb6), including an off-chain login by the team-controlled Self Agent ID 280, its empty wallet-scoped reward history, and the unpaid production Self/x402 integration probe.
- **Mainnet integration demonstrated:** earlier team-controlled snapshot payment and tagged ERC-8004 registration.
- **H5.2 and H5.3:** browser Self onboarding and feedback are deployed. A genuine phone registration and a live participant response are pending. [Verification record](test/RESULTS.md#browser-participant-release-h52-and-h53)
- **Implemented and tested:** business authorization, cross-business isolation and revocation, plus campaign funding, human uniqueness, report purchases, reward safeguards, and report integrity. Production has no enrolled business owners. The protected operator fallback remains in place. The automatic payout worker passed fixture tests and remains disabled. [Production and test evidence](test/RESULTS.md#business-operations-release)
- **Deferred until after submission:** independent participant testing, the one-person usability pilot, and live research execution. Independent purchases, rewards, and report anchoring remain unverified. Final Loops PayTo enrollment is unconfirmed. [Submission brief](docs/SUBMISSION.md)

## Security and privacy

Self and wallet keys stay with their owners. Operator, facilitator and reward credentials stay in protected storage. Browser operator sessions are single-process and memory-only. Production uses one seller process with durable SQLite. Reports can include verbatim answers and response references, so participants should be told who can purchase them and asked to omit identifying details. Public pages expose no report openings or participant credentials.

Account sessions last one hour and are memory-only. The server rechecks Self eligibility before returning wallet-scoped history. Account access does not authorize campaign administration or report purchases. Reward references stay bound to the wallet that signed the accepted response. Only a finalized settlement already recorded by the payout verifier appears as Paid.

Business owners can manage their own campaigns after the platform approves the exact wallet and Self Agent ID pair. Campaign changes require fresh wallet authorization. Platform administration remains separate. Automatic payouts require an approved spending policy and isolated signer; the worker is disabled in production. [Business operations and payout worker](BUSINESS_OPERATIONS.md)

A paid report is released after matching payment evidence. Uncertain settlements are held for reconciliation. Live reward transfers and report anchors require separate approval. [Architecture and recovery](ARCHITECTURE.md) · [Report integrity protocol](REPORT_INTEGRITY.md)

## License

HumanSignal is released under the [MIT License](LICENSE). The bundled Geist font retains its [SIL Open Font License](web/geist-LICENSE.txt).
