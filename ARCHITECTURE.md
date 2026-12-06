# HumanSignal request and payment flow

The Celo integration probe accepts POST /research with a UUID v4 requestId and the topic celo-network-snapshot. The buyer's identity and payer must be the same secp256k1 address.

## Campaign uniqueness requirement

The probe uses the pinned Self verifier's default one-agent-per-human policy. Campaigns need an atomic uniqueness constraint over the campaign ID and a verified, nonzero Self human nullifier so that two registered agents for the same human resolve to the same participant in that campaign. Require a fresh Self proof and the Self provider check. To admit multiple agents under a campaign policy, resolve the nullifier from the verified agent ID against the trusted registry explicitly. The pinned verifier skips its nullifier lookup when the sybil limit is disabled. Campaign storage and enforcement are pending.

## Middleware order

1. **HTTP framing** checks the method and route and reads at most 4 KiB. The request body is kept as bytes.
2. **Self Agent ID** decodes strict UTF-8 and verifies the body before parsing JSON. The SDK checks the signature, timestamp, replay cache, on-chain registration, proof freshness, Self provider and default agent-per-human policy. The server compares the advertised and recovered addresses. SQLite also records the accepted signature digest for its validity window across restarts. Missing, invalid and replayed authentication receive 401. A verification infrastructure failure receives 503.
3. **Request and challenge** validates the signed request and builds official x402 v2 exact requirements. A valid unpaid request receives 402 with PAYMENT-REQUIRED. A paid attempt is decoded by the official SDK and matched to the seller's configured terms.
4. **Payer binding** requires the EIP-3009 authorization's claimed payer to equal the recovered Self signer. New purchases also require a valid facilitator verification with the same payer. Both checks precede settlement. Mismatches receive 403.
5. **Durable purchase reservation** atomically reserves the verified payer and request ID, and independently reserves that payer's USDC authorization nonce. An exact-body hash detects request ID reuse with changed content. Only the process that wins the reservation prepares a report and can submit settlement.
6. **Research and settlement** records finalized-block evidence before calling the facilitator. It writes the report and settling state to SQLite before submission. A valid success reply records the transaction hash and receipt before checking chain evidence.
7. **Independent confirmation and delivery** reads a successful receipt from the configured Celo RPC and checks the USDC AuthorizationUsed log and its immediately following Transfer for the nonce, payer, PayTo and amount. It then marks the purchase completed and returns 200 with PAYMENT-RESPONSE. A matching authenticated paid retry returns the stored report and original receipt, including when the official buyer has created a new authorization for that retry. The new authorization is never submitted.

## Trust boundaries

- Self authentication trusts the configured SDK and its Celo registry reads. Its signed envelope covers method, path and body. x402's EIP-3009 authorization is separate. The seller compares the underlying payer and recovered Self address before handing a new payment to settlement.
- The Celo facilitator verifies and submits the authorization. A separate RPC read checks the resulting token logs before delivery. The report cites finalized block data read from the chain. The confirmation check uses a mined receipt and matching logs. It does not certify irreversible L2 finality.
- The seller is trusted to keep its facilitator key and SQLite file private and intact. The buyer retains the Self and USDC signing key. The buyer only authorizes the configured PayTo, mainnet USDC, exact scheme and 0.01 USDC over the configured endpoint.
- All instances that can settle purchases for a PayTo must share one durable purchase database. This implementation targets one host and an SQLite-capable filesystem. Replacing the database discards the idempotency and replay history. Operational backup must include uncheckpointed WAL data via a SQLite-consistent backup.

## Recovery and evidence

A report-generation error before settlement releases the reservation. Once settlement can have been submitted, an exception, rejection or unknown outcome holds the request and nonce for review. There is no automatic resubmission with a new authorization. When a valid facilitator receipt or settlement_pending result with a transaction hash has been recorded, a repeated authenticated paid attempt can resume the independent confirmation without settling again. If the server stops in preparing, settling, or review, operators must inspect the database and reconcile against Celo using the stored payer, nonce, PayTo and available transaction hash before any administrative recovery. H1 provides no administrative web endpoint.

Completed production purchases persist the RPC report and settlement receipt. Offline tests simulate external registry, facilitator, report and receipt inputs and use real SDK signing, x402 encoding and SQLite where indicated. They transfer no funds.

## Source differences

The official HTTP example uses Hono middleware and a GET route. HumanSignal uses the same pinned x402 core, EVM and fetch libraries directly with Node HTTP and POST. This gives the seller explicit control over the Self gate, the verified payer check, the durable reservation and independent receipt confirmation. Self's replay protection remains on. Each underlying request from the official x402 fetch wrapper is signed separately.

