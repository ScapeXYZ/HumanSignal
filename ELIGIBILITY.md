# HumanSignal E1 eligibility

Use the [copy-ready Loops submission and screenshot checklist](docs/SUBMISSION.md) for the current entry. The [production business release evidence](test/RESULTS.md#business-operations-release) records the team-controlled off-chain Self login. The registration and settlement receipts below document separate mainnet integration events.

**Current status: E1 mainnet integration probe passed. Final Loops PayTo enrollment is pending.** The tagged ERC-8004 registration and team-controlled x402 settlement are verified. Self Agent ID 280 was independently checked on the Celo Self registry. The event requires Celo mainnet and a public repo. Its Verified Agent Payments track requires Self Agent ID and x402. Loops requires canonical ERC-8004 registration from the enrolled agent wallet, the issued ERC-8021 code on eligible app-sent transactions and the exact enrolled PayTo for x402 attribution. The published deadline is December 7 at 09:00 GMT (10:00 WAT). [Loops rules and FAQ](https://www.loops.house/agents-open-for-business) · [Celo ERC-8004](https://docs.celo.org/build/agents/8004) · [Attribution](https://docs.celo.org/build/agents/attribution-tags) · [Celo x402](https://docs.celo.org/build/agents/x402)

## 1. Verified ERC-8004 registration

| Field | Verified result |
|---|---|
| Canonical agent ID | `10301` |
| Agent registry | `eip155:42220:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` |
| Registered owner | `0x6F028ad68C888845B06f70033d7797a186811F77` |
| Transaction | [`0x8a135319a1f3ffa0f883461f2348ce084fa5a0495d197482debe15c4186113ff`](https://celoscan.io/tx/0x8a135319a1f3ffa0f883461f2348ce084fa5a0495d197482debe15c4186113ff) |
| Block | `84677845` |
| Actual network fee | `0.040756365 CELO` |
| Decoded ERC-8021 tag | `celo_7a91fd2c3632` |
| Metadata URI | [agent.json](https://raw.githubusercontent.com/ScapeXYZ/HumanSignal./main/agent.json) |

### Registration procedure used

From the HumanSignal Loops entry, copy the enrolled agent wallet and the exact issued attribution code. Confirm control of the intended owner in its wallet. Enter the public HumanSignal service and image URLs. Publish the emitted JSON at a stable public HTTPS URL.

```powershell
$env:LOOPS_OWNER = Read-Host 'Enrolled HumanSignal agent wallet'
$env:HS_OWNER = Read-Host 'Intended ERC-8004 owner wallet'
$env:HS_ATTRIBUTION_CODE = Read-Host 'Issued HumanSignal attribution code'
$env:HS_SERVICE_URL = Read-Host 'Public HumanSignal service URL'
$env:HS_IMAGE_URL = Read-Host 'Public HumanSignal icon URL'
node --import tsx scripts/e1-register.ts metadata
$env:HS_METADATA_URL = Read-Host 'Published registration JSON URL'
node --import tsx scripts/e1-register.ts prepare
```

The preparation command verifies the published metadata, checks the configured owner against the enrolled wallet, and simulates the exact tagged calldata on Celo mainnet from that owner. It prints the owner CELO balance and a total estimate covering L2 execution, L1 data and the estimated operator fee. Compare the result with the wallet's current fee quote. The registry is `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`, chain ID is `42220`, and value is zero. The script has no signing or broadcast path. The final tag and ownership must be matched against the Loops entry and owner wallet.

**Owner approval gate.** In the owner wallet's contract transaction interface, select Celo mainnet and enter the printed `to`, `data` and zero CELO value exactly. Confirm the active account equals the printed `from`. After an approved broadcast and mining, run:

```powershell
$registrationTx = Read-Host 'Mined ERC-8004 transaction hash'
node --import tsx scripts/e1-register.ts verify $registrationTx
```

Verification checks the successful receipt, sender, registry, exact calldata, decoded attribution, `Registered` event, current owner and current URI. Save its output and the transaction link. Add the emitted numeric agent ID and `agentRegistry` to `registrations` in the hosted JSON at the same URL. Record the registry ID and evidence in Loops. [Celo registration guide](https://docs.celo.org/build/agents/8004#register-a-service)

## 2. Verified mainnet integration probe

The team controlled both wallets for this paid Celo snapshot probe. This evidence covers the mainnet integration. It provides no independent customer purchase or completed research campaign evidence.

| Field | Verified result |
|---|---|
| Identity | Self Agent ID `280`; canonical HumanSignal ERC-8004 ID `10301` |
| HTTP sequence | Unsigned `401` with no payment challenge → Self-verified `402` → paid `200` with the snapshot report |
| Purchase UUID | `e5f0978c-d2cf-482a-a1de-5631aab71e34` |
| Settlement | [`0xff0ccf44d4dba0e673e7e4b0ff4382c6817eb1f6a80171d605e4d512018bef6e`](https://celoscan.io/tx/0xff0ccf44d4dba0e673e7e4b0ff4382c6817eb1f6a80171d605e4d512018bef6e) |
| Network and block | Celo mainnet `42220`, [block `84680741`](https://celoscan.io/block/84680741) |
| Payer | `0x6F028ad68C888845B06f70033d7797a186811F77` |
| PayTo | `0x29EB3a22d8F95d70ce0f1dcbE2F7E8c82A59D815`, matching the Loops draft |
| Amount and token | `0.01 USDC` (`10000` base units) at `0xcebA9300f2b948710d2653dD7B07f33A8B32118C` |
| Receipt | Independent Celo RPC confirmed success. USDC log `38` emitted `AuthorizationUsed` for the payer and nonce `0xd87e4204072273c89b588a2160fd21d78719da0e26868d315524bec72642cb44`. The adjacent USDC log `39` emitted `Transfer` from that payer to the listed PayTo for `10000` base units. |
| Self identity verification | The probe invokes Self Agent ID verification for the signed HTTP request before x402. [Request verification, src/service.ts line 74](https://github.com/ScapeXYZ/HumanSignal./blob/ab7c6f606100816ba7ceb6f4cdc0ccb1857f0180/src/service.ts#L74) · [Mainnet Self verifier call, src/seller.ts line 58](https://github.com/ScapeXYZ/HumanSignal./blob/ab7c6f606100816ba7ceb6f4cdc0ccb1857f0180/src/seller.ts#L58) |

### Unpaid production integration proof

The deployed Celo snapshot probe accepted a Self-signed request from the team-controlled Agent ID `280` after the probe adopted the campaign verifier's agent-count setting, `.sybilLimit(0)`. The probe retains signature freshness, Self proof-provider verification and replay protection. Campaign participation still enforces one accepted response per verified human per campaign.

| Field | Verified result |
|---|---|
| Public resource | [HumanSignal integration probe](https://humansignal.isholadigital.tech/research) |
| HTTP sequence | Unsigned `401` with no payment challenge, then Self-verified `402` with an x402 v2 quote |
| Probe request UUID | `f987bdbe-da2b-4308-8e02-1e86a71a717f` |
| Buyer | Self Agent ID `280`, wallet `0x6F028ad68C888845B06f70033d7797a186811F77` |
| Quoted network and amount | Celo mainnet `eip155:42220`, `0.01 USDC` (`10000` base units) at `0xcebA9300f2b948710d2653dD7B07f33A8B32118C` |
| Quoted PayTo | `0x29EB3a22d8F95d70ce0f1dcbE2F7E8c82A59D815`, matching the Loops draft |

The proof stopped at the quote. It created no payment authorization or settlement and provides no evidence of an independent customer purchase or a completed research campaign. Final Loops PayTo enrollment remains pending.

### Proof procedure

Register/confirm the exact intended PayTo in the Loops HumanSignal entry and copy it from the dashboard. Set the same `SELLER_PAY_TO` in the deployed seller and buyer environments. The proof compares both addresses and verifies the amount, token and PayTo in the signed-path challenge. Keep the facilitator key server-only. One paid report needs 0.01 mainnet USDC in the Self agent wallet and one facilitator credit. The facilitator pays settlement gas. [Celo facilitator guide](https://docs.celo.org/build/agents/x402#get-started-with-the-celo-facilitator)

Start the seller with its existing protected configuration. Use a real closed H2 campaign for product evidence. Use the literal argument `probe` only for evidence from the snapshot integration probe.

```powershell
# Seller terminal
npm.cmd run seller

# Buyer terminal
$env:LOOPS_PAY_TO = Read-Host 'PayTo shown on the HumanSignal Loops entry'
$env:SELLER_PAY_TO = Read-Host 'PayTo configured on the seller'
$env:BUYER_KEY_FILE = Read-Host 'Path to the protected Self Agent ID 280 key file'
$env:RESEARCH_URL = Read-Host 'Seller /research URL, including HTTPS or loopback HTTP'
$campaignId = Read-Host 'Closed H2 campaign UUID, or probe for integration evidence'
$purchaseId = [guid]::NewGuid().ToString()
node --import tsx scripts/e1-proof.ts $purchaseId $campaignId
```

The first invocation verifies the buyer's Self registry status and USDC balance, checks an unsigned 401 with no quote, and checks the Self-signed 402. It creates no payment authorization. Preserve the purchase UUID.

**Payment approval gate.** After confirming the PayTo, balance, facilitator credit and owner approval for the 0.01 USDC payment, run:

```powershell
node --import tsx scripts/e1-proof.ts $purchaseId $campaignId --pay
```

The command repeats 401 and 402, then submits one freshly Self-signed, payer-bound authorization for that purchase. It expects a paid 200 and verifies USDC `AuthorizationUsed` and the adjacent `Transfer` through a public Celo RPC independently of the facilitator. Keep the purchase UUID, authorization nonce, settlement hash, CeloScan link and status sequence. For stronger endpoint separation, set `E1_EVIDENCE_RPC_URL` to an independent Celo mainnet RPC. On an uncertain result, hold the purchase and reconcile its original authorization and chain evidence before further payment. Use the original purchase UUID for recovery. Keep the key, raw authorization header and any confidential report contents private.
