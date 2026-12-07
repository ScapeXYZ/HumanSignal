# HumanSignal architecture

The [production app](https://humansignal.isholadigital.tech/) runs one Node 24 seller with a durable SQLite database behind a named Cloudflare Tunnel. The [README diagram](README.md#architecture) shows the campaign flow. [Eligibility evidence](ELIGIBILITY.md) distinguishes the tagged mainnet registration, earlier team-controlled paid snapshot probe, and unpaid production proof from the tested campaign workflow.

## Campaigns and identity

- An operator signs in to Workspace or uses the authorized campaign API. The browser session is memory-only. The API token stays on the server when using Workspace. Restarting the seller invalidates the session.
- A draft records the objective, ordered questions, target, per-person reward and budget. Opening requires a dedicated reward wallet with sufficient finalized Celo USDC. SQLite reserves budget against that wallet and accounts for overlapping commitments and transfers newer than the funding snapshot.
- Both the Celo snapshot probe and campaign routes use `.sybilLimit(0)`. Self still verifies the raw signed method, path and UTF-8 body, the recovered address, timestamp, replay state, registry registration, proof freshness and Self provider. The server persists accepted signatures across restarts for their validity window. Failed identity checks return `401` before x402.
- For a campaign response, the seller independently resolves `getHumanNullifier(agentId)` on the Celo Self registry and rejects a missing or zero value. SQLite atomically enforces uniqueness on the campaign UUID and a hash scoped to that campaign. It records the accepted response and reward together, binding the recipient to the submitting agent. An exact accepted retry returns the original response reference. [Verifier settings](src/seller.ts#L47) · [Submission handler](src/campaign-http.ts#L76) · [SQLite constraints](src/campaign.ts#L49)

## Reports and settlement

Closing freezes the accepted responses, releases unused budget and makes accrued rewards eligible. The deterministic report groups exact trimmed answers in question order with counts and response UUIDs. It discloses verbatim answers and sample limitations. It omits participant wallet addresses and human nullifiers.

1. The seller verifies Self identity before building an x402 v2 exact quote for 0.01 Celo mainnet USDC. An unpaid authenticated request receives `402`. The legacy `/research` route is a Celo snapshot integration probe.
2. The paid request's EIP-3009 payer and facilitator-verified payer must match the recovered Self signer. For campaign purchases, the authorization nonce is bound to the campaign path, purchase UUID, payer, PayTo and fixed asset terms. SQLite durably reserves the purchase and payment nonce before settlement. It rejects changed content for an existing campaign purchase.
3. Campaign settlement calls the hosted facilitator client directly so a returned pending transaction hash can be recorded. Once submission may have happened, unknown outcomes remain held. A known hash permits confirmation without submitting a new authorization. An exact completed retry returns the stored report and receipt.
4. A separate Celo RPC checks a successful mined receipt and the matching USDC `AuthorizationUsed` and adjacent `Transfer` logs before report delivery. The receipt check verifies the transaction and transfer, while reward payouts separately require finalized canonical receipts. [Payment flow](src/service.ts#L120) · [Campaign authorization binding](src/campaign-payment.ts) · [Receipt validation](src/celo.ts#L12)

## Operational limits

- Back up with a SQLite-consistent online backup that captures committed WAL data. Keep the same database when rolling back the binary. Replacing it can lose replay, purchase and reward reconciliation state.
- A reward payout is a separate approved operator action after campaign closure. The payout tool checks funding, nonce, exact ERC-8021-tagged transfer calldata and fee ceiling. It reserves before signing and records the computed hash before a single broadcast. If interrupted before hash persistence, the reservation blocks another payout and requires operator investigation. With a hash, use reconciliation only. Keep the reward signing key outside the repository and seller environment. [Payout command](scripts/reward-payout.ts) · [Reservation and reconciliation](src/rewards.ts#L129)
- Report commitments and their independent verifier are implemented. A live anchor requires separate approval. Private report openings and salts stay with authorized holders. [Report integrity protocol](REPORT_INTEGRITY.md)
- The browser serves public instructions and proof, handles the operator workspace, and displays a saved report locally. Participants can use a browser wallet, the official Self QR or mobile handoff, and the existing signed response API. The wallet retains the agent key. Buyers use the existing local signed agent client for purchase authorization. Offline tests use simulated external registry, facilitator and receipt data where identified. [Test evidence](test/RESULTS.md)
