const byId = (id) => document.getElementById(id)
const show = (id, visible) => { byId(id).hidden = !visible }
const connect = byId("account-connect")
const accessPanel = byId("business-access-panel")
const accessRequest = byId("business-access-request")
const accessForm = byId("business-access-form")
const provider = window.ethereum
const candidate = new URLSearchParams(location.search).get("campaign")
const destination = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate ?? "")
  ? `/participate?campaign=${encodeURIComponent(candidate)}` : null
if (destination) {
  byId("account-back").href = destination
  byId("account-feedback").href = destination
}

let attempt = 0
let timer
let refresh
let qrUrl
let wallet
let login
let walletClient
let walletLoadAttempts = 0
let approvedBusiness = false

async function deadline(promise, message) {
  let expiry
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { expiry = setTimeout(() => reject(new Error(message)), 8000) }),
    ])
  } finally {
    clearTimeout(expiry)
  }
}

async function loadWalletClient() {
  if (walletClient) return walletClient
  const suffix = walletLoadAttempts++ === 0 ? "" : `?retry=${Date.now()}`
  walletClient = await deadline(import("/assets/participant-self.js" + suffix),
    "The wallet tools took too long to load. Try Verify with Self again.").catch((error) => {
    if (error instanceof TypeError) throw new Error("Could not load the wallet tools. Try Verify with Self again.")
    throw error
  })
  return walletClient
}

function status(message, error = false) {
  byId("account-status").textContent = message
  byId("account-status").hidden = !message
  byId("account-status").dataset.kind = error ? "error" : "info"
}

async function api(path, init) {
  const response = await fetch(path, { ...init, cache: "no-store", signal: AbortSignal.timeout(20_000) })
  if (response.status === 401 && path === "/ui/account" && !init) return null
  if (!response.ok) throw new Error("Verification did not complete. Please try again.")
  return response.json()
}

function clearQr() {
  clearTimeout(timer)
  byId("account-qr-image").removeAttribute("src")
  byId("account-self-link").removeAttribute("href")
  show("account-qr", false)
  show("account-self-link", false)
  if (qrUrl) URL.revokeObjectURL(qrUrl)
  qrUrl = undefined
}

function clearAccount() {
  clearTimeout(refresh)
  wallet = undefined
  byId("account-wallet").textContent = ""
  byId("account-agent").textContent = ""
  byId("account-history").replaceChildren()
  accessRequest.open = false
  accessForm.reset()
  approvedBusiness = false
  delete byId("account-wallet").dataset.copyValue
  accessStatus("")
  show("business-access-request", false)
  show("business-access-dashboard", false)
  show("business-access-retry", false)
  document.body.classList.remove("account-signed-in")
  show("account-content", false)
  show("account-entry", true)
}

function reset() {
  attempt++
  clearQr()
  clearAccount()
  connect.disabled = false
  show("account-back", true)
  show("account-cancel", false)
}

async function disconnect(message) {
  reset()
  const current = attempt
  connect.disabled = true
  try {
    // Allow an in-flight login response to finish before clearing its cookie.
    await login?.catch(() => undefined)
    await api("/ui/account", { method: "DELETE" })
    if (current === attempt) status(message)
  } catch {
    if (current === attempt) status("Could not end the session. Try logging out again.", true)
  } finally {
    if (current === attempt) connect.disabled = false
  }
}

function render(account) {
  wallet = account.wallet
  approvedBusiness = account.businessOwner === true
  byId("account-research").href = approvedBusiness ? "/business" : "#business-access-panel"
  byId("account-wallet").textContent = wallet.slice(0, 8) + "…" + wallet.slice(-6)
  byId("account-wallet").dataset.copyValue = wallet
  byId("account-agent").textContent = account.agentId
  const history = byId("account-history")
  history.replaceChildren()
  if (!account.history.length) {
    const empty = document.createElement("p")
    empty.className = "notice"
    empty.textContent = "No accepted responses for this wallet yet."
    history.append(empty)
  }
  for (const entry of account.history) {
    const row = document.createElement("article")
    row.className = "account-reward"
    const title = document.createElement("h3")
    title.textContent = entry.objective
    const details = document.createElement("p")
    details.className = "field-note"
    details.textContent = `Response ${entry.responseId}`
    const reward = document.createElement("p")
    reward.className = "account-reward-value"
    reward.textContent = `${entry.status} · ${entry.amount / 1_000_000} USDC`
    row.append(title, details, reward)
    if (entry.status === "Paid" && /^0x[0-9a-f]{64}$/i.test(entry.transaction ?? "")) {
      const link = document.createElement("a")
      link.href = "https://celoscan.io/tx/" + entry.transaction
      link.textContent = "View finalized receipt"
      row.append(link)
    }
    history.append(row)
  }
  if (destination) {
    location.replace(destination)
    return
  }
  show("account-entry", false)
  show("account-content", true)
  document.body.classList.add("account-signed-in")
  if (location.hash === "#business-access-panel") {
    accessPanel.scrollIntoView({ block: "nearest" })
  }
  void readAccessRequest(attempt)
  status("")
  clearTimeout(refresh)
  refresh = setTimeout(() => loadAccount(attempt), Math.max(0, account.expiresAt - Date.now()))
}

function accessStatus(message, kind = "info") {
  const node = byId("business-access-status")
  node.textContent = message
  node.dataset.kind = kind
  node.hidden = !message
}

function showAccessRequest(request) {
  show("business-access-request", !request && !approvedBusiness)
  if (request || approvedBusiness) accessRequest.open = false
  show("business-access-dashboard", approvedBusiness)
  const state = request?.status ?? (approvedBusiness ? "approved" : "")
  const messages = {
    pending: "Pending review. Check this page for your request status.",
    approved: "Approved. You can manage your campaigns in Research.",
    declined: "Declined. The platform operator has reviewed this request.",
  }
  accessStatus(messages[state] ?? "Not requested. Submit a request to manage your own campaigns.")
  if (!request && !approvedBusiness && location.hash === "#business-access-panel") accessRequest.open = true
}

async function readAccessRequest(current) {
  show("business-access-retry", false)
  accessStatus("Checking your business access…")
  try {
    const result = await api("/ui/account/business-access")
    if (current === attempt && wallet) {
      showAccessRequest(result.request)
      return result.request ?? null
    }
  } catch {
    if (current === attempt && wallet) {
      accessStatus("Could not load your business access status.", "error")
      show("business-access-retry", true)
    }
  }
}

byId("business-access-retry").addEventListener("click", () => {
  if (wallet) void readAccessRequest(attempt)
})
accessForm.addEventListener("submit", async (event) => {
  event.preventDefault()
  const current = attempt
  if (!wallet || approvedBusiness) return
  const button = accessForm.querySelector('button[type="submit"]')
  if (button.disabled) return
  button.disabled = true
  accessStatus("Sending your request…")
  const values = Object.fromEntries(new FormData(accessForm))
  try {
    const response = await fetch("/ui/account/business-access", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(values),
      cache: "no-store", signal: AbortSignal.timeout(20_000),
    })
    if (current !== attempt || !wallet) return
    if (response.status === 409) {
      const existing = await readAccessRequest(current)
      if (current === attempt && existing === null) {
        show("business-access-request", false)
        accessStatus("A request already matches this wallet or agent identity. Ask the platform operator to review it.", "error")
      }
      return
    }
    if (response.status === 400) throw new Error("Check the fields. Use a public website URL without a query or fragment.")
    if (!response.ok) throw new Error("Could not send your request. Check your session and try again.")
    const result = await response.json()
    if (current !== attempt || !wallet) return
    accessForm.reset()
    showAccessRequest(result.request)
  } catch (error) {
    if (current === attempt && wallet) accessStatus(error.message, "error")
  } finally {
    button.disabled = false
  }
})

async function loadAccount(current) {
  try {
    const account = await api("/ui/account")
    if (current !== attempt) return
    show("account-reload", false)
    if (!account) { reset(); status(""); return }
    if (typeof provider?.request === "function") {
      const accounts = await deadline(provider.request({ method: "eth_accounts" }), "Could not check your connected wallet.")
      if (current !== attempt) return
      if (accounts?.[0]?.toLowerCase() !== account.wallet) {
        await disconnect("Your wallet changed. Verify with Self to continue.")
        return
      }
    }
    render(account)
  } catch {
    if (current === attempt) {
      reset()
      status("Could not check your account right now. Try again.", true)
      show("account-reload", true)
    }
  }
}

async function authenticate(current, account) {
  clearQr()
  status("Approve the sign-in message in your wallet.")
  const { body } = await api("/ui/account/challenge", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: account }),
  })
  if (current !== attempt) return
  const endpoint = "/ui/account/login"
  const request = await walletClient.signedResponse(provider, account, endpoint, body)
  if (current !== attempt) return
  login = api(endpoint, request)
  try {
    await login
    if (current === attempt) await loadAccount(current)
  } finally { login = undefined }
}

function poll(current, account, expiresAt) {
  timer = setTimeout(async () => {
    if (current !== attempt) return
    if (Date.now() >= expiresAt) {
      reset()
      status("The Self link expired. Choose Verify with Self to try again.", true)
      return
    }
    let result
    try { result = await walletClient.agentStatus(account) } catch {}
    if (current !== attempt) return
    if (result?.state === "verified") {
      try { await authenticate(current, account) }
      catch {
        if (current === attempt) { reset(); status("Sign-in did not finish. Try again.", true) }
      }
    } else if (result?.state === "ineligible") {
      reset()
      status("This Self proof is not eligible. Check it in the Self app.", true)
    } else poll(current, account, expiresAt)
  }, 4000)
}

connect.addEventListener("click", async () => {
  const current = ++attempt
  connect.disabled = true
  show("account-back", false)
  show("account-cancel", true)
  status("Connect your wallet to check Self verification.")
  try {
    if (typeof provider?.request !== "function") throw new Error("Open this page in your mobile wallet browser.")
    const client = await loadWalletClient()
    if (current !== attempt) return
    const account = await client.connectAgent(provider)
    if (current !== attempt) return
    wallet = account.toLowerCase()
    const result = await client.agentStatus(account)
    if (current !== attempt) return
    if (result.state === "verified") {
      await authenticate(current, account)
      return
    }
    if (result.state !== "unregistered") throw new Error("This Self proof is not eligible. Check it in the Self app.")
    status("Approve the Self registration message in your wallet.")
    const handoff = await client.registrationLink(provider, account)
    if (current !== attempt) return
    const qr = await client.loadSelfQr(handoff.url)
    if (current !== attempt) return
    if (Date.now() >= handoff.expiresAt) throw new Error("The Self link expired. Try again.")
    qrUrl = URL.createObjectURL(qr.png)
    byId("account-qr-image").src = qrUrl
    byId("account-self-link").href = qr.deepLink
    show("account-qr", true)
    show("account-self-link", true)
    status("Finish verification in Self. This page will check automatically.")
    poll(current, account, handoff.expiresAt)
  } catch (error) {
    if (current === attempt) {
      reset()
      status(typeof provider?.request === "function" ? error.message : "Open this page in your mobile wallet browser.", true)
    }
  }
})

byId("account-logout").addEventListener("click", () => void disconnect("Logged out."))
byId("account-cancel").addEventListener("click", () => {
  if (login) void disconnect("Verification canceled.")
  else { reset(); status("Verification canceled.") }
})
provider?.on?.("accountsChanged", (accounts) => {
  if (wallet && accounts?.[0]?.toLowerCase() !== wallet) void disconnect("Your wallet changed. Verify with Self to continue.")
})
provider?.on?.("disconnect", () => { if (wallet) void disconnect("Wallet disconnected.") })
void loadAccount(attempt)
