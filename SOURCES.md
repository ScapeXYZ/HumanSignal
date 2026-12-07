# HumanSignal integration references

The [production app](https://humansignal.isholadigital.tech/) uses Node.js 24+ and built-in SQLite. The dependency lockfile pins Self Agent SDK `0.3.1` and x402 core, EVM and fetch packages `2.33.0`. [Manifest](package.json) · [Lockfile](package-lock.json)

## Self Agent ID onboarding

Participants should start with the [browser wallet and Self QR guide](README.md#join-a-campaign-in-your-browser). The CLI below is for the buyer probe and optional technical participation.

Use a fresh, linked secp256k1 agent on Celo mainnet `42220`. If you have a verified agent you control, use its protected key and public Agent ID. Otherwise you need a supported identity document, the Self mobile app, and a human wallet address for linked mode. The CLI generates the agent key locally. Complete the QR proof in the Self app and wait for the mainnet registry to show the registration. [Self CLI source for 0.3.1](https://github.com/selfxyz/self-agent-id/blob/f7005953c0acfdc3cbc40f5e54a274a58c7e8711/typescript-sdk/src/cli.ts) · [Self onboarding](https://docs.self.xyz/docs/agent-id/cli/) · [Supported documents](https://docs.self.xyz/docs/self-enterprise/reference/supported-countries/)

In PowerShell, use an owner-restricted directory outside the repository. Run the following only for an authorized new registration. Capture the public Agent ID and agent address from status. The export option writes a sensitive file. Keep it private and omit this step from recordings.

```powershell
$privateDir = Read-Host 'Path to your existing restricted directory outside the repo'
$humanWallet = Read-Host 'Your public human wallet address'
$session = Join-Path $privateDir 'session.json'
$agentKey = Join-Path $privateDir 'agent.key'
npx.cmd -p @selfxyz/agent-sdk@0.3.1 self-agent register init --mode linked --human-address $humanWallet --network mainnet --out $session
npx.cmd -p @selfxyz/agent-sdk@0.3.1 self-agent register open --session $session
npx.cmd -p @selfxyz/agent-sdk@0.3.1 self-agent register wait --session $session
npx.cmd -p @selfxyz/agent-sdk@0.3.1 self-agent register status --session $session
npx.cmd -p @selfxyz/agent-sdk@0.3.1 self-agent register export --session $session --unsafe --out-key $agentKey
$env:BUYER_KEY_FILE = $agentKey
```

Self requests sign the actual method, path and unchanged body. The deployed probe and campaign verifiers both override the SDK's default agent-count cap with `.sybilLimit(0)`. Freshness, Self-provider and replay checks still apply. Campaign submissions resolve the registry nullifier separately because the pinned verifier does not fetch it with the cap disabled. [Pinned SDK verifier](https://github.com/selfxyz/self-agent-id/blob/f7005953c0acfdc3cbc40f5e54a274a58c7e8711/typescript-sdk/src/SelfAgentVerifier.ts) · [HumanSignal configuration](src/seller.ts#L47)

### Browser participant flow (H5.2 and H5.3)

The flow uses a participant-controlled browser wallet. For an unregistered wallet, it reads the current registry nonce, requests the pinned SDK's wallet-free EIP-191 registration signature, and sends the public handoff payload to Self's official PNG route. The browser uses the universal link embedded in that QR for mobile handoff. The hosted REST registration alternative generates a secp256k1 key on the Self service in wallet-free mode, so HumanSignal uses the locally signed handoff. An already registered wallet can connect directly if its Self proof is fresh. The wallet also signs the unchanged feedback request body. HumanSignal never receives its key or identity document. Genuine participant verification is pending. [Official QR route](https://github.com/selfxyz/self-agent-id/blob/f7005953c0acfdc3cbc40f5e54a274a58c7e8711/app/app/cli/register/route.ts) · [Official REST implementation](https://github.com/selfxyz/self-agent-id/blob/f7005953c0acfdc3cbc40f5e54a274a58c7e8711/app/app/api/agent/register/route.ts) · [Browser client](web/participant-self.ts)

## Celo, x402 and project identity

- **Network:** Celo mainnet `42220` (`eip155:42220`). HumanSignal uses v2 exact and Celo USDC `0xcebA9300f2b948710d2653dD7B07f33A8B32118C`, six decimals. The 0.01 USDC quote is 10,000 base units. Keep testnet and mainnet balances separate. [Celo x402 documentation](https://docs.celo.org/build/agents/x402) · [Application terms](src/service.ts#L9)
- **Facilitator:** the seller uses `https://api.x402.celo.org` and supplies its server-only API key for settlement. It verifies Self before emitting a quote or accepting payment, and verifies chain receipt logs independently. [Seller configuration](src/seller.ts#L28) · [Celo facilitator](https://x402.celo.org/) · [Supported schemes](https://api.x402.celo.org/supported)
- **Registries:** the Self mainnet registry is `0xaC3DF9ABf80d0F5c020C06B04Cced27763355944`. The canonical ERC-8004 registry is `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`. HumanSignal's registered ERC-8004 identity is `10301`, with tag `celo_7a91fd2c3632` on its registration transaction. The facilitator submits x402 transactions, while Loops uses the seller's PayTo for attribution. Final PayTo enrollment remains pending. [Self release constants](https://github.com/selfxyz/self-agent-id/blob/f7005953c0acfdc3cbc40f5e54a274a58c7e8711/typescript-sdk/src/constants.ts) · [ERC-8004 metadata](agent.json) · [Attribution SDK](https://github.com/celo-org/attribution-tags) · [Loops rules](https://www.loops.house/agents-open-for-business)

See [How to test](README.md#live-application-and-how-to-test) for the non-spending production proof and [Eligibility](ELIGIBILITY.md) for the earlier team-controlled settlement and public receipts.
