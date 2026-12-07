# HumanSignal verification record

## Business operations release

Production release `8edd3fffe1c4f8df7c1fc6410b6848381fb8bdb6` served Home, Account, Business, Research administration, Participate, Reports and Proof over HTTPS. The team used its existing verified Celo Self Agent ID `280` to sign one off-chain account login. The production session returned the wallet-scoped empty history, denied business management with `403`, and denied platform operator access with `401`. A fresh Chrome profile resumed that live session with a browser provider fixture reporting the same wallet. Chrome reviewed all seven pages at 1440 px and 390 px. A simulated wallet change cleared the history and revoked the live session.

Business creation and lifecycle, cross-business isolation, role revocation, signed-write replay, the durable payout queue, restart and reconciliation, fee and spending caps, and the kill switch were checked using disposable SQLite and simulated external settlement. All 49 tests passed. No business role was assigned in production. Production has no automatic payout worker, signer configuration or job table. No campaign, participant or payment was created during the release. [Business operations](../BUSINESS_OPERATIONS.md)

## Self-first account release (H5.4 and H5.5)

**Deployed; live eligible-wallet login and participant verification pending.** Production release `e94276b1341938c8476329c65e5c51d88eb3c85e` served `/account` and all existing public pages. Chrome checked the entry screen at 1440 px and 390 px. Opening the account triggered neither a wallet connection nor a QR. Clicking **Verify with Self** with a disposable in-memory wallet generated a genuine QR and the official Self mobile link. The check stopped before opening Self or registering an identity. [Desktop entry](../docs/screenshots/account.webp) · [Mobile entry](../docs/screenshots/account-mobile.webp)

Production denied anonymous history, invalid login, cross-origin challenge requests, and anonymous campaign administration. Local Chrome checks used an isolated registry fixture and real wallet signatures for login, returning session, wallet switching, disconnect, cancel, expiry, retry, and invitation return. Deterministic server tests covered signature and nonce handling, session expiry, revocation, CSRF and wallet-specific history. All 45 tests passed. Live reward history and payouts were not exercised. The seller continues to require restricted operator authentication for campaign administration.

## Browser participant release (H5.2 and H5.3)

**DEPLOYED — LIVE TEST PENDING.** Release `121d1ea5f16dea9ab83b3fdbbbb98e61e7d38141` returned HTTP 200 over public HTTPS for `/`, `/workspace`, `/participate`, `/report`, `/proof` and the participant bundle. An unknown campaign invitation was rejected and production still held zero campaigns.

In fresh Chrome at a 390 px viewport, a campaign fixture supplied only within the browser and a disposable wallet provider exercised invitation loading, wallet connection and challenge signing. Self returned the QR and the page identified the official `https://redirect.self.xyz/` mobile handoff. The check ended before phone verification, agent registration or feedback submission. Type checking, build, all 41 local tests and secret scanning passed for the release.

## Production HTTPS and unpaid Self check

The five deployed pages loaded in a fresh Chromium profile without cookies. Header navigation worked, the participant setup disclosure opened, and the proof page was accessible without authentication. The browser blocked a Cloudflare analytics script under the site's content security policy, and the favicon request returned `404`. Neither affected the checked page workflows. [Production screenshots](../README.md#product-screenshots)

The production probe denied an unsigned request with `401` and no quote, returned `402` for verified Self Agent ID `280`, and rejected a deliberately invalid signature with `401 self_authentication_failed`. The proof stopped before payment authorization. [Production evidence](../ELIGIBILITY.md#unpaid-production-integration-proof)

The focused campaign tests passed for invalid identity rejection and concurrent responses from two agents mapped to one human. The tests used real SDK signing, a simulated Self registry and disposable SQLite. [Test source](campaign.test.ts#L240)

## E1 live mainnet integration probe

The team-controlled Celo snapshot probe returned unsigned `401` without a payment challenge, Self-verified `402`, and paid `200` with the report. The buyer was Self Agent ID `280`. HumanSignal's canonical ERC-8004 ID is `10301`. The purchase UUID was `e5f0978c-d2cf-482a-a1de-5631aab71e34`.

An independent Celo mainnet RPC verified the successful settlement in block `84680741`. USDC log `38` matched the EIP-3009 payer and authorization nonce. Adjacent log `39` showed a transfer of `0.01 USDC` (`10000` base units) from `0x6F028ad68C888845B06f70033d7797a186811F77` to `0x29EB3a22d8F95d70ce0f1dcbE2F7E8c82A59D815`. [Settlement receipt](https://celoscan.io/tx/0xff0ccf44d4dba0e673e7e4b0ff4382c6817eb1f6a80171d605e4d512018bef6e) · [Self verification call](https://github.com/ScapeXYZ/HumanSignal./blob/ab7c6f606100816ba7ceb6f4cdc0ccb1857f0180/src/service.ts#L74) · [Full eligibility evidence](../ELIGIBILITY.md#2-verified-mainnet-integration-probe)

Both wallets were team-controlled. The probe provides integration evidence only. Independent customer purchase and completed campaign evidence remain unverified. Final Loops PayTo enrollment remains pending.

## H1 verification record

### Offline and simulated

Node 24.14.1. TypeScript type checking passed. The offline suite completed with 11 passes, zero failures and zero skips. Node reported its experimental SQLite warning.

| Scenario | Observed result |
| --- | --- |
| Official Self signing and verifier, with a simulated registry and facilitator | Changing one body byte caused 401. A valid fresh signature reached 402. The official x402 buyer signed separately for each attempt and reached simulated 200. |
| Missing or invalid Self authentication | 401, with zero calls to payment verification or settlement. |
| Verified request without payment | 402 carrying v2 exact Celo mainnet USDC requirements for 10,000 base units. |
| Authorization payer or facilitator-verified payer differs from Self signer | 403, with zero settlement calls. |
| Repeated Self signature | 401 before payment verification. |
| SQLite database reopen | Accepted signatures, the request reservation and authorization nonce persisted. |
| Concurrent and subsequent retries | A single simulated settlement and report. Reuse of the nonce or a changed body was rejected. |
| Simulated failed settlement | 502 without a report or payment response header. A retry could not settle again. |
| Simulated independent confirmation outage | 503 without delivery, then 200 on confirmation retry with the original receipt and no second settlement. |
| Simulated facilitator pending with known hash | 503 while awaiting the receipt. A subsequent read-only confirmation returned 200 using that hash and did not call settlement again. |
| Simulated token logs | Confirmed the exact receipt and rejected changes to nonce, payer, payee, amount and transaction status, including a matching transfer unrelated to the authorization. |

### Real mainnet data, read-only

The production report function checked the Celo chain ID and read finalized block [84670696](https://celoscan.io/block/84670696) from the public Forno RPC. This read used no wallet or facilitator credentials and did not go through the paid endpoint.

| Field | Observed value |
| --- | --- |
| Evidence mode | celo-mainnet-rpc |
| Topic | celo-network-snapshot |
| Block hash | 0xea52a40f197aa21b6f5ee01f4a8b4bec9cb8fd5548afb57c1b816fe1de1e6d3b |
| Block time | 2026-12-06 15:37:34 UTC |
| Transactions | 11 |
| Base fee per gas | 200000000000 wei |
| Gas used / limit | 3580540 / 30000000 |
| Gas utilization | 1193 basis points |

No live Self registration, canonical ERC-8004 registration, x402 settlement or independent on-chain payment verification ran in H1.
