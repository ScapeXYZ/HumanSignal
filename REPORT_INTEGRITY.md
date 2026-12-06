# H4.2 report integrity protocol

H4.2 anchors a commitment to the closed campaign report produced by the existing report generator. The report and the commitment opening stay in the private delivery workflow. The operator commands prepare an unsigned transaction, record its hash, and verify a receipt. Signing and submission require separate owner approval and external wallet handling.

## Canonical report v1

1. Take the report object itself, such as the `report` member of the paid response. Its `campaignId` is a lowercase UUID v4.
2. Wrap it in a JSON object with keys `report` and `version`, where `version` is the integer 1. Recursively sort object keys in ascending UTF-16 code-unit order. Retain array order. Serialize keys and values with ECMAScript JSON escaping and no insignificant whitespace or trailing newline.
3. Encode the JSON as UTF-8 without a BOM. Strings keep their exact contents without Unicode normalization. A lone UTF-16 surrogate accepted by the existing campaign API is preserved as a JSON `\uXXXX` escape with lowercase hex digits. Reject unsafe or non-integer numbers and values outside the supported JSON types. Integers use decimal JSON representation with negative zero serialized as zero.
4. The report digest is **Keccak-256** of those bytes. The version is part of the hashed data. Object key reordering and insignificant input whitespace have the same digest. Changes to values or array order change the digest.

## Celo commitment v1

Generate a fresh, cryptographically random 32-byte salt for each reservation. Compute the commitment as Keccak-256 of standard Solidity ABI encoding, with these types and values in this order:

| Type | Value |
|---|---|
| `string` | `HumanSignal:report-integrity:v1` |
| `uint256` | `42220` |
| `string` | Lowercase campaign UUID |
| `bytes32` | Canonical report digest |
| `bytes32` | Private salt |

The unsigned transaction is an EIP-1559 self-transaction on Celo mainnet with a zero CELO value, a reserved nonce, and the same code-free publisher account as sender and recipient. Calldata is the four-byte marker `0x48535201`, the 32-byte commitment, then the Schema 0 suffix from `toDataSuffix("celo_7a91fd2c3632")`. The suffix is `0x63656c6f5f376139316664326333363332110080218021802180218021802180218021`. Calldata carries only those three fields. The network still reveals the publisher address and timing through the transaction envelope. [Celo network information](https://docs.celo.org/learn/network/overview) · [Celo attribution SDK](https://github.com/celo-org/attribution-tags) · [ERC-8021 format](https://www.base.org/blog/builder-codes-and-erc-8021-fixing-onchain-attribution)

## Prepare, record and reconcile

Use the same durable `DATABASE_PATH` as the seller, on a host where SQLite can provide durable locking. Set `REPORT_ANCHOR_SENDER` to a separately approved public publisher address dedicated to anchoring. Share that expected address with verifiers through a trusted channel, such as the published ERC-8004 owner or a documented project delegate. Keep the restricted seller database and its SQLite-consistent backups private. They hold the salt, digest and campaign responses. Keep the anchor wallet's credentials in its external signing environment.

```powershell
node --env-file-if-exists=.env --import tsx scripts/report-integrity.ts prepare $campaignId
node --env-file-if-exists=.env --import tsx scripts/report-integrity.ts record-hash $campaignId $transactionHash
node --env-file-if-exists=.env --import tsx scripts/report-integrity.ts reconcile $campaignId
```

The first command reserves one closed report and one sender nonce. A repeat returns the existing status and hash. If later authorized to sign, have the signer compute the hash locally from the exact signed transaction and durably record that hash **before** any external broadcast. Confirm that the signer honors the fixed nonce, transaction type, value and calldata. A wallet that broadcasts as part of signing is unsuitable for this procedure.

If the process stops after reserving but before printing the intent, run `inspect-reserved $campaignId` with the same sender to read the exact unsigned transaction. That command takes no signing or broadcast action. If the process crashes after signing but before hash recording, the reservation and nonce remain locked. Investigate the original signer and saved transaction and use a separately approved recovery procedure if the signed hash cannot be recovered. Once a hash is recorded, reconcile only that hash. A missing, reverted, unfinalized or mismatching receipt remains held. An unresolved reservation blocks further anchors from that publisher. The module has no cancellation, rebroadcast, or replacement operation.

## Independent verification

After confirmation, the operator can produce an opening with `disclose $campaignId` using the same script. Deliver the opening and report through a private channel. Keep both outside Git. A disclosed salt permits holders to test guessed reports against the commitment, so restrict disclosure to authorized recipients. The verifier needs the expected campaign ID, publisher and transaction hash from trusted project evidence, plus a trusted Celo RPC supporting finalized blocks and historical code reads. The verification command needs no seller database or signer:

```powershell
node --import tsx scripts/report-integrity.ts verify $reportFile $openingFile $campaignId $expectedSender $transactionHash
```

Verification recomputes the report digest and commitment, compares the entire tagged calldata, and checks chain ID, expected sender, self-recipient, nonce, transaction hash, zero value, canonical block hash, and finalized successful receipt. It also checks the recipient code at the transaction block. The result proves that the expected publisher committed to the exact canonical content and campaign by that finalized block, assuming the verifier trusts its RPC and publisher identity. Response truthfulness, completeness, independence, consent, customer traction and reward payment require separate evidence. Multiple externally authored transactions can carry the same commitment, so use the designated transaction hash.
