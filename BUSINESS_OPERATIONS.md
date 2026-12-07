# HumanSignal business operations

## Owner access

Research administration uses a separate role. The protected seller setting `BUSINESS_OWNER_IDENTITIES` is empty by default. Each approved entry is a comma-separated pair in the form `Celo-wallet:Self-Agent-ID`. Before adding one, verify wallet control, the current Self registry match and the person's authority to act for the business. Apply the change through the protected seller configuration and restart. Removing a pair and restarting revokes access and expires the process's sessions. Existing campaigns have no business ownership assigned; an approved business can only manage campaigns it creates through its own account. The protected platform operator retains existing access.

Approved owners open **Account → Research**. Private management reads require the account cookie, current eligible Self proof and the configured identity pair. Create, open and close additionally require an SDK-signed request covering the exact operation, origin, Celo mainnet and body, with a 60-second timestamp window and durable signature replay protection. Existing public invitation metadata stays accessible with its campaign link after opening. Report purchases continue through the separate signed x402 client.

## Automatic reward worker

Automatic payout is disabled in production. The worker has no web endpoint or seller dependency. Keep its signing key in a dedicated owner-only Unix file outside the repository, readable only by a separate restricted worker account. That account needs access to the authoritative database. Do not copy it into the seller environment or start a scheduler until the spending policy, funding and isolated signer have been approved.

The worker runs one payout or reconciliation action per invocation. The approval file is owner-only and outside Git. It names the Celo chain, the dedicated wallet, exact approved campaign UUIDs, an aggregate campaign cap and an aggregate wallet cap in USDC base units, and the maximum fee per transaction in wei. It uses these fields:

```json
{
  "chainId": 42220,
  "wallet": "<approved Celo reward wallet>",
  "campaigns": ["<approved campaign UUID>"],
  "campaignCapUSDCAtomic": "<positive integer string>",
  "totalCapUSDCAtomic": "<positive integer string>",
  "feeCapWei": "<positive integer string>"
}
```

After separate approval, the worker invocation uses `DATABASE_PATH`, `REWARD_WALLET_ADDRESS`, `REWARD_WORKER_APPROVAL_FILE`, `REWARD_WORKER_KEY_FILE` and an explicit `AUTO_REWARD_MODE=approved` in the isolated operator environment:

```sh
node --import tsx scripts/reward-worker.ts run-approved
```

An approved campaign adds durable jobs only after closure. Each accepted response can create one job and one payout reservation. The worker checks finalized funding against outstanding obligations, verifies the existing Celo USDC simulation and fee ceiling, then enforces both caps inside the nonce reservation transaction. Caps count prior attempts, including manual, held and failed payouts. This conservative accounting can require a fresh approval after a failed attempt. The exact recipient and amount come from the accepted-response ledger. The reward engine records the original signed hash before one broadcast attempt and marks Paid only after successful canonical finality and an exact USDC transfer.

Remove or change the approval file to disable further signing and submission. A network send already underway cannot be withdrawn by the kill switch. Disable the scheduler and clear `AUTO_REWARD_MODE` as part of stopping the worker. For recovery, run the same worker with only the wallet and database configuration:

```sh
node --import tsx scripts/reward-worker.ts reconcile-only
```

Reconciliation uses only the original hash. If a crash happened before hash persistence, the reserved nonce remains locked for investigation. If the worker recorded a hash but the receipt is missing or uncertain, it holds the job. Neither path creates a replacement or resends a transaction. A policy revocation may leave a queued job blocked until the operator reviews it. Keep SQLite-consistent backups and preserve the ledger through code rollbacks.
