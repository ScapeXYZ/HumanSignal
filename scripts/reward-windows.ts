import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { join, resolve } from "node:path"
import { isAddress, parseEther, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { rewardMessages, rewardWireTransaction, unsignedReward, validateSignedReward } from "../src/reward-signing.js"
import { UUID } from "../src/service.js"

function recoverAccount() {
  if (process.platform !== "win32" || !process.env.SystemRoot) throw new Error("Windows required")
  const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  // Only the child stdout pipe receives plaintext. Never inherit stdout or include the key in a command.
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $path = Join-Path $env:LOCALAPPDATA 'HumanSignal\\Reward\\reward-key.dpapi'
    $file = Get-Item -LiteralPath $path
    if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint -or $file.Length -gt 4096) { throw 'Invalid key file' }
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $rules = ([IO.File]::GetAccessControl($path)).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
    if (-not $rules.Count -or @($rules | Where-Object {
      $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -ne $user
    }).Count) { throw 'Key file permissions are too broad' }
    $blob = [IO.File]::ReadAllBytes($path)
    $key = [Security.Cryptography.ProtectedData]::Unprotect($blob,$null,'CurrentUser')
    try { [Console]::OpenStandardOutput().Write($key,0,$key.Length) }
    finally { [Array]::Clear($key,0,$key.Length) }
  `
  const key = execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 4096, timeout: 10_000 })
  try {
    const text = key.toString("utf8").trim()
    if (!/^0x[0-9a-f]{64}$/i.test(text)) throw new Error("Unexpected recovered encoding")
    return privateKeyToAccount(text as Hex)
  } finally { key.fill(0) }
}

async function main() {
  const [mode, wallet, revision, campaignId, responseId, recipient, amount, fee, ...extra] = process.argv.slice(2)
  if (!wallet || !isAddress(wallet)) throw new Error("Approved wallet is required")
  if (mode === "verify-key" && revision === undefined) {
    const account = recoverAccount()
    if (wallet.toLowerCase() !== account.address.toLowerCase()) throw new Error("Signer does not match")
    console.log("Recovered and matched reward wallet " + account.address)
    return
  }
  if (mode !== "broadcast-approved" || extra.length || !/^[0-9a-f]{40}$/.test(revision ?? "") ||
      !UUID.test(campaignId ?? "") || !UUID.test(responseId ?? "") || !recipient || !isAddress(recipient) ||
      !/^[1-9]\d{0,14}$/.test(amount ?? "") || !/^\d+(?:\.\d{1,18})?$/.test(fee ?? "") ||
      parseEther(fee) <= 0n || !process.env.USERPROFILE) throw new Error("Invalid explicit payout terms")
  const account = recoverAccount()
  if (account.address.toLowerCase() !== wallet.toLowerCase()) throw new Error("Wrong signer")

  const command = 'cd "$HOME/humansignal/reward-tools/' + revision + '" && ' +
    'node=$(readlink -f "/proc/$(systemctl --user show humansignal.service -p MainPID --value)/exe") && ' +
    'DATABASE_PATH="$HOME/humansignal/data/humansignal.sqlite" REWARD_WALLET_ADDRESS=' + wallet +
    ' "$node" --import tsx scripts/reward-payout.ts windows-signer-approved ' + [campaignId, responseId, fee].join(" ")
  const ssh = spawn(join(process.env.SystemRoot!, "System32", "OpenSSH", "ssh.exe"), [
    "-T", "-i", resolve(process.env.USERPROFILE, ".ssh", "sewrelay_vps"), "-o", "BatchMode=yes",
    "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=10", "sewrelay@185.7.81.139", command,
  ], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] })
  const closed = once(ssh, "close")
  void closed.catch(() => {})
  ssh.stdin.on("error", () => {})
  const timer = setTimeout(() => ssh.kill(), 120_000)
  try {
    const messages = rewardMessages(ssh.stdout)
    const plan = (await messages.next()).value as Record<string, unknown> | undefined
    const reward = { recipient, amount: Number(amount) }
    if (!plan || plan.campaignId !== campaignId || plan.responseId !== responseId ||
        plan.from !== wallet || String(plan.recipient).toLowerCase() !== recipient.toLowerCase() ||
        plan.amountUSDCAtomic !== reward.amount) throw new Error("Ledger terms do not match approval")
    const unsigned = rewardWireTransaction(plan.unsigned)
    const tx = unsignedReward(unsigned, reward, parseEther(fee))
    if (tx.r || tx.s || tx.yParity !== undefined || tx.v !== undefined) throw new Error("Expected unsigned plan")
    const signed = await validateSignedReward(
      rewardWireTransaction(await account.signTransaction(tx)), unsigned, wallet, reward, parseEther(fee),
    )
    ssh.stdin.end(JSON.stringify(signed.raw) + "\n")
    const outcome = (await messages.next()).value as Record<string, unknown> | undefined
    const [exit] = await closed
    if (exit !== 0 || outcome?.status !== "submitted" || outcome.transaction !== signed.hash) throw new Error("Uncertain payout")
    console.log("Submitted " + signed.hash + ". Reconcile this transaction before any further action.")
  } finally {
    clearTimeout(timer)
    ssh.stdin.destroy()
    if (ssh.exitCode === null) ssh.kill()
  }
}

try { await main() }
catch { console.error("Reward signer stopped. Check the authoritative ledger before further action."); process.exitCode = 1 }
