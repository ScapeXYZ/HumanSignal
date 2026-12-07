# Windows reward signer

The operator runs this one-off command from the Windows account that holds the
reward key. The seller and automatic payout worker require no changes.

The existing file uses a binary Windows DPAPI envelope, CurrentUser scope,
no additional entropy, and UTF-8 prefixed hex inside the envelope. The launcher
checks that only the current user has file allow entries and verifies the recovered
public address. The decrypted key passes through a private local child-process pipe
and remains in process memory. Mutable key buffers are cleared, but the JavaScript
signing library and runtime manage their own in-memory copies.

## Stage and quote

On the existing VPS, substitute the reviewed signer commit for REVIEWED_SHA.
Stage the tools in a separate checkout with no service restart.

```sh
set -eu
umask 077
revision=REVIEWED_SHA
base="$HOME/humansignal"
running=$(systemctl --user show humansignal.service -p WorkingDirectory --value)
node=$(readlink -f "/proc/$(systemctl --user show humansignal.service -p MainPID --value)/exe")
export PATH="$(dirname "$node"):$PATH"
target="$base/reward-tools/$revision"
mkdir -p "$base/reward-tools" "$base/backups"
git clone --no-checkout https://github.com/ScapeXYZ/HumanSignal..git "$target"
cd "$target"
git checkout --detach "$revision"
cmp package-lock.json "$running/package-lock.json"
cp -a --reflink=auto "$running/node_modules" .
npm run build
backup="$base/backups/reward-preflight-$(date -u +%Y%m%dT%H%M%SZ).sqlite"
sqlite3 -readonly "$base/data/humansignal.sqlite" ".backup '$backup'"
test "$(sqlite3 -readonly "$backup" 'PRAGMA quick_check')" = ok
export DATABASE_PATH="$base/data/humansignal.sqlite"
export REWARD_WALLET_ADDRESS=0x1186FF64f7F4f247b823527e335C235c460cE1E8
"$node" --import tsx scripts/reward-payout.ts quote 00c8b246-49e9-4815-a3b5-5818bb1cfe72 d2620b85-3462-4093-9f18-9211fe2d087e 0.02
```

Review the fresh nonce, chain 42220, canonical Celo USDC, exact participant
recipient, amount of 100000 base units, attribution celo_7a91fd2c3632, and total fee
ceiling at or below 0.02 CELO. The signing session performs a fresh preflight with
the same cap. An earlier fee quote can change.

## Verify the key and execute only after owner approval

From the matching reviewed Windows checkout, verify recovery without signing.

```powershell
node --import tsx scripts/reward-windows.ts verify-key 0x1186FF64f7F4f247b823527e335C235c460cE1E8
```

After separate owner authorization to broadcast this one reward, substitute the
same reviewed revision and run once.

```powershell
$revision = 'REVIEWED_SHA'
node --import tsx scripts/reward-windows.ts broadcast-approved 0x1186FF64f7F4f247b823527e335C235c460cE1E8 $revision 00c8b246-49e9-4815-a3b5-5818bb1cfe72 d2620b85-3462-4093-9f18-9211fe2d087e 0x6F028ad68C888845B06f70033d7797a186811F77 100000 0.02
```

The SSH command reserves the reward and wallet nonce in the live SQLite ledger
before requesting a signature. Windows checks the explicit approval against the
ledger terms and validates the chain, token, tagged transfer, amount and fee cap.
The server checks the returned signature against the reserved transaction and
persists its computed hash before calling the broadcaster once. The SSH channel
carries the signed transaction. It carries no private key.

After broadcast, or if the connection or outcome is uncertain, reconcile on the VPS.

```sh
cd "$HOME/humansignal/reward-tools/REVIEWED_SHA"
node=$(readlink -f "/proc/$(systemctl --user show humansignal.service -p MainPID --value)/exe")
DATABASE_PATH="$HOME/humansignal/data/humansignal.sqlite" "$node" --import tsx scripts/reward-payout.ts reconcile 00c8b246-49e9-4815-a3b5-5818bb1cfe72 d2620b85-3462-4093-9f18-9211fe2d087e
```

A reservation with no hash stays held. A recorded hash is the only hash
reconciliation checks. Never run the broadcaster again to resolve an uncertain
result. A reward is paid only after the expected Celo transfer is canonical and
finalized. This reward belongs to a team-controlled participant.
