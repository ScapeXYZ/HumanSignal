const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const address = /^0x[0-9a-f]{40}$/i
const hash = /^0x[0-9a-f]{64}$/i
const byId = (id) => document.getElementById(id)
const visible = (id, show = true) => { byId(id).hidden = !show }
const currentPage = window.location.pathname
const knownPage = [...document.querySelectorAll("[data-page]")].find((page) =>
  page.dataset.page === (currentPage === "/business" ? "/workspace" : currentPage))

for (const page of document.querySelectorAll("[data-page]")) page.hidden = page !== knownPage
for (const link of document.querySelectorAll("[data-nav]")) {
  if (link.pathname === currentPage) link.setAttribute("aria-current", "page")
}
const pageTitle = knownPage?.querySelector("h1")?.textContent
if (pageTitle && currentPage !== "/") document.title = pageTitle + " — HumanSignal"

const menu = document.querySelector(".nav-toggle")
const mobileNavigation = matchMedia("(max-width: 650px)")
function setMenu(expanded) {
  menu.setAttribute("aria-expanded", String(expanded))
  const navigation = byId("navigation")
  navigation.hidden = mobileNavigation.matches && !expanded
  navigation.classList.toggle("menu-open", expanded)
}
function resizeNavigation() {
  menu.hidden = !mobileNavigation.matches
  byId("mobile-open-app").hidden = !mobileNavigation.matches
  byId("header-open-app").hidden = mobileNavigation.matches
  setMenu(false)
}
mobileNavigation.addEventListener("change", resizeNavigation)
resizeNavigation()
menu.addEventListener("click", () => {
  setMenu(menu.getAttribute("aria-expanded") !== "true")
})
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && menu.getAttribute("aria-expanded") === "true") {
    setMenu(false)
    menu.focus()
  }
})

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className) node.className = className
  return node
}

function notice(id, text, kind = "info") {
  const node = byId(id)
  node.hidden = !text
  node.textContent = text
  node.dataset.kind = kind
}

const messages = {
  invalid_workspace_password: "That workspace password was not accepted.",
  business_allowlist_mismatch: "Update the protected business allowlist before recording this decision.",
  invalid_business_decision: "Confirm authority verification before recording approval.",
  workspace_unconfigured: "The operator has not enabled browser sign-in on this server.",
  workspace_sign_in_required: "Your session has ended. Reload the workspace to sign in again.",
  origin_required: "Use the seller’s configured address to continue.",
  invalid_structured_feedback: "Write at least 50 characters for each written answer and choose a rating from 1 to 5 for every rating question.",
  invalid_campaign: "Review the objective, questions, participant target, and reward budget.",
  not_found: "This campaign could not be found.",
  insufficient_reward_funds: "The reward wallet does not have enough confirmed USDC to open this campaign.",
  reward_wallet_unconfigured: "The server needs a reward wallet before this campaign can open.",
  reward_funding_unavailable: "The server could not check confirmed reward funds. Try again later.",
  stale_reward_funding: "The funding check is behind the last confirmed balance. Try again later.",
  invalid_campaign_transition: "The campaign can no longer make that change. Find it again to refresh its status.",
  duplicate_human: "You already sent feedback for this campaign.",
  self_authentication_failed: "Self could not verify this signature. Check your wallet and try again.",
  self_verification_unavailable: "Self verification is temporarily unavailable. Try again shortly.",
  self_registry_unavailable: "The Self registry is temporarily unavailable. Try again shortly.",
  unverified_human: "This wallet does not have an eligible Self proof.",
  full: "This campaign has enough responses.",
  not_open: "This campaign is no longer accepting responses.",
  receipt_not_found: "This seller could not match the receipt to a completed purchase for that campaign.",
  receipt_unavailable: "The seller could not check the receipt on Celo. You can try the read-only check again.",
  invalid_receipt_reference: "The saved file is missing a valid receipt reference.",
}

async function api(path, { method = "GET", data, signal } = {}) {
  let response
  try {
    response = await fetch(path, {
      method, signal, credentials: "same-origin",
      headers: data === undefined ? {} : { "content-type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
  } catch (error) {
    if (error.name === "AbortError") throw error
    throw new Error("The seller could not be reached. Check the address and try again.")
  }
  const body = await response.json().catch(() => null)
  if (!response.ok || !body) throw new Error(messages[body?.error] ?? "The seller could not complete this request.")
  return body
}

function loading(button, busy) {
  if (!button) return
  button.disabled = busy
  if (busy) button.setAttribute("aria-busy", "true")
  else button.removeAttribute("aria-busy")
}

function formAction(id, statusId, message, action) {
  byId(id).addEventListener("submit", async (event) => {
    event.preventDefault()
    const button = event.submitter ?? event.currentTarget.querySelector('button[type="submit"]')
    const values = new FormData(event.currentTarget)
    loading(button, true)
    notice(statusId, message)
    try {
      await action(values)
    } catch (error) {
      notice(statusId, error.message, "error")
    } finally {
      loading(button, false)
    }
  })
}

function campaignId(value) {
  const id = String(value ?? "").trim().toLowerCase()
  if (!uuid.test(id)) throw new Error("Enter a valid campaign ID from your invitation or workspace.")
  return id
}

function usdcAtomic(value) {
  const amount = String(value ?? "").trim()
  if (!/^\d{1,10}(?:\.\d{1,6})?$/.test(amount)) throw new Error("Enter USDC amounts with up to six decimal places.")
  const [whole, decimal = ""] = amount.split(".")
  const result = Number(whole) * 1_000_000 + Number(decimal.padEnd(6, "0"))
  if (!Number.isSafeInteger(result) || result <= 0) throw new Error("Rewards and budget must be positive supported amounts.")
  return result
}

function usdc(amount) {
  const atomic = BigInt(amount)
  const fraction = String(atomic % 1_000_000n).padStart(6, "0").replace(/0+$/, "")
  return `${atomic / 1_000_000n}${fraction ? "." + fraction : ""} USDC`
}

function summary(id, campaign, includeQuestions = false) {
  const state = element("span", { draft: "Draft", open: "Open", closed: "Closed" }[campaign.state], "state")
  state.dataset.state = campaign.state
  const objective = element("p", campaign.objective, "objective")
  const list = element("dl", undefined, "campaign-fields")
  for (const [key, value] of [
    ["Participant target", String(campaign.target)], ["Reward", usdc(campaign.reward)], ["Budget", usdc(campaign.budget)],
  ]) list.append(element("dt", key), element("dd", value))
  const target = byId(id)
  target.replaceChildren(state, objective, list)
  if (includeQuestions) {
    const questions = element("ol", undefined, "question-list")
    for (const question of [...campaign.questions, ...(campaign.ratingQuestions ?? [])]) questions.append(element("li", question))
    target.append(questions)
  }
}

function link(id, path, campaign) {
  byId(id).href = `${path}?campaign=${encodeURIComponent(campaign)}`
  visible(id)
}

function setupBusinessReview() {
  const review = byId("operator-business-review")
  const list = byId("business-review-list")
  const endpoint = "/ui/operator/business-access"
  let version = 0
  function reset() {
    version++
    review.open = false
    review.hidden = true
    list.replaceChildren()
    notice("business-review-status", "")
  }
  async function refresh() {
    const current = ++version
    list.replaceChildren()
    notice("business-review-status", "Loading access requests…")
    try {
      const { requests } = await api(endpoint)
      if (current !== version) return
      notice("business-review-status", requests.length ? "" : "No business access requests yet.")
      for (const request of requests) {
        const row = element("article", undefined, "access-review-item")
        const details = element("dl", undefined, "campaign-fields")
        for (const [label, value] of [
          ["Category", request.category], ["Research purpose", request.purpose], ["Website", request.website ?? "Not provided"],
          ["Wallet", request.wallet], ["Self Agent ID", request.agentId],
          ["Status", { pending: "Pending review", approved: "Approved", declined: "Declined" }[request.status]],
        ]) {
          const field = element("dd", value)
          if (label === "Wallet" && address.test(value)) {
            field.className = "review-wallet"
            const copy = element("button", "Copy address", "button button-outline")
            copy.type = "button"
            copy.addEventListener("click", () => void copyText(value, "Wallet address"))
            field.replaceChildren(element("code", value.slice(0, 8) + "…" + value.slice(-6)), copy)
          }
          details.append(element("dt", label), field)
        }
        row.append(element("h3", request.name), details)
        if (request.allowlistMatched ? request.decision !== "approved" : request.decision !== "declined") {
          const approve = request.allowlistMatched
          const controls = element("div", undefined, "actions")
          const decision = element("button", approve ? "Record approval" : "Decline request", "button button-outline")
          decision.type = "button"
          if (approve) {
            const label = element("label")
            const check = element("input")
            check.type = "checkbox"
            decision.disabled = true
            check.addEventListener("change", () => { decision.disabled = !check.checked })
            label.append(check, document.createTextNode("I verified business authority and wallet control."))
            controls.append(label)
          } else {
            row.append(element("p", "To approve, verify authority and add this exact identity to the protected allowlist.", "field-note"))
          }
          decision.addEventListener("click", async () => {
            if (!approve && !window.confirm("Decline this business access request?")) return
            loading(decision, true)
            try {
              await api(`${endpoint}/${request.id}`, { method: "POST", data: approve
                ? { decision: "approve", authorityVerified: true } : { decision: "decline" } })
              if (current === version) void refresh()
            } catch (error) {
              if (current === version) notice("business-review-status", error.message, "error")
            } finally {
              loading(decision, false)
            }
          })
          controls.append(decision)
          row.append(controls)
        }
        list.append(row)
      }
    } catch (error) {
      if (current === version) notice("business-review-status", error.message, "error")
    }
  }
  review.addEventListener("toggle", () => {
    if (review.open && !review.hidden) void refresh()
  })
  return {
    show(signedIn) {
      if (signedIn) review.hidden = false
      else reset()
    },
  }
}

function setupWorkspace(business = false) {
  let selected
  let listVersion = 0
  let businessAccount
  const businessReview = business ? undefined : setupBusinessReview()
  const campaignRoot = business ? "/ui/business/campaigns" : "/ui/operator/campaigns"
  async function writeCampaign(path, data) {
    if (!business) return api(path, { method: "POST", data })
    const wallet = window.ethereum
    const accounts = await wallet?.request({ method: "eth_accounts" })
    if (typeof accounts?.[0] !== "string" || accounts[0].toLowerCase() !== businessAccount?.wallet) {
      throw new Error("Use the same wallet you verified with Self, then try again.")
    }
    const { signedResponse } = await import("/assets/participant-self.js")
    const request = await signedResponse(wallet, accounts[0], path, JSON.stringify({
      origin: location.origin, chainId: 42220, data,
    }))
    const response = await fetch(path, { ...request, signal: AbortSignal.timeout(20_000) })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(messages[result.error] ?? "The campaign change was not authorized.")
    return result
  }
  function showBudget() {
    const count = byId("target").valueAsNumber
    const output = byId("budget-preview")
    let required
    try {
      if (Number.isInteger(count) && count >= 1 && count <= 1000) {
        required = BigInt(count) * BigInt(usdcAtomic(byId("reward").value))
      }
    } catch {}
    if (required === undefined) {
      output.textContent = "Enter the participant target and reward to calculate the required budget."
      return
    }
    let allocation
    try {
      allocation = BigInt(usdcAtomic(byId("budget").value))
    } catch {}
    const need = `Required budget: ${usdc(required)}.`
    if (allocation === undefined) {
      output.textContent = need + " Enter a total budget to see the amount left unallocated."
      return
    }
    output.textContent = allocation < required
      ? `${need} Budget shortfall: ${usdc(required - allocation)}.`
      : `${need} Unallocated in this budget: ${usdc(allocation - required)}.`
  }
  const campaignForm = byId("create-campaign")
  campaignForm.addEventListener("input", showBudget)
  async function refreshCampaigns() {
    const version = ++listVersion
    const list = byId("campaign-list")
    notice("campaign-list-status", "Loading campaigns…")
    try {
      const { campaigns } = await api(campaignRoot)
      if (version !== listVersion) return
      list.replaceChildren()
      notice("campaign-list-status", campaigns.length === 0 ? "No campaigns yet. Start with a draft." :
        campaigns.length === 100 ? "Showing the 100 newest campaigns. Use a campaign ID to find an older one." : "")
      for (const [state, label] of [["open", "Active"], ["draft", "Drafts"], ["closed", "Completed"]]) {
        const rows = campaigns.filter((campaign) => campaign.state === state)
        if (!rows.length) continue
        const group = element("section", undefined, "campaign-group")
        group.append(element("h3", label))
        for (const campaign of rows) {
          const button = element("button", undefined, "campaign-row")
          button.type = "button"
          button.append(element("strong", campaign.objective), element("span",
            `${campaign.responseCount} of ${campaign.target} responses · ${usdc(campaign.budget)} budget`))
          button.addEventListener("click", () => {
            byId("operator-campaign-id").value = campaign.id
            byId("operator-campaign-search").requestSubmit()
          })
          group.append(button)
        }
        list.append(group)
      }
    } catch (error) {
      if (version === listVersion) notice("campaign-list-status", error.message, "error")
    }
  }
  function showSession(state) {
    visible("login-form", state.enabled && !state.signedIn)
    visible("workspace-content", state.signedIn)
    businessReview?.show(state.signedIn)
    notice("workspace-status", !state.enabled ? messages.workspace_unconfigured :
      state.signedIn ? "" : "Sign in to manage campaigns.")
    if (state.signedIn) void refreshCampaigns()
  }
  function showCampaign(campaign) {
    if (business && !businessAccount) return
    selected = campaign
    byId("operator-campaign-id").value = campaign.id
    summary("operator-summary", campaign, true)
    visible("operator-selection")
    visible("operator-empty", false)
    visible("open-campaign", campaign.state === "draft")
    visible("close-campaign", campaign.state === "open")
    visible("participant-share", false)
    visible("report-share", false)
    if (campaign.state === "open") link("participant-share", "/participate", campaign.id)
    if (campaign.state === "closed") link("report-share", "/report", campaign.id)
  }
  if (business) {
    byId("research-admin-title").textContent = "Your research"
    document.title = "Your research — HumanSignal"
    api("/ui/account").then(async (account) => {
      if (window.ethereum?.request) {
        const accounts = await window.ethereum.request({ method: "eth_accounts" })
        if (accounts?.[0]?.toLowerCase() !== account.wallet) {
          await api("/ui/account", { method: "DELETE" })
          throw new Error("Wallet changed")
        }
      }
      businessAccount = account
      if (account.businessOwner) showSession({ enabled: true, signedIn: true })
      else {
        notice("workspace-status", "The platform operator must approve your business before you can create a campaign.")
        byId("business-account-link").textContent = "Request business access"
        byId("business-account-link").href = "/account#business-access-panel"
      }
      visible("business-account-link", !account.businessOwner)
    }).catch(() => {
      notice("workspace-status", "Open app and verify with Self to check your business access.")
      visible("business-account-link")
    })
    const lockBusiness = () => {
      if (!businessAccount) return
      businessAccount = undefined
      selected = undefined
      listVersion++
      visible("workspace-content", false)
      campaignForm.reset()
      showBudget()
      byId("campaign-list").replaceChildren()
      byId("operator-summary").replaceChildren()
      visible("business-account-link")
      notice("workspace-status", "Your wallet changed. Open app to continue.")
      void api("/ui/account", { method: "DELETE" }).catch(() => {})
    }
    window.ethereum?.on?.("accountsChanged", lockBusiness)
    window.ethereum?.on?.("disconnect", lockBusiness)
  } else api("/ui/session").then(showSession).catch((error) => notice("workspace-status", error.message, "error"))
  formAction("login-form", "workspace-status", "Signing in…", async (values) => {
    byId("login-form").reset()
    showSession(await api("/ui/session", { method: "POST", data: { password: values.get("password") } }))
    byId("objective").focus()
  })
  byId("logout").addEventListener("click", async () => {
    loading(byId("logout"), true)
    try {
      await api(business ? "/ui/account" : "/ui/session", { method: "DELETE" })
      listVersion++
      byId("campaign-list").replaceChildren()
      selected = undefined
      campaignForm.reset()
      showBudget()
      byId("operator-campaign-search").reset()
      byId("operator-summary").replaceChildren()
      visible("operator-selection", false)
      visible("operator-empty")
      if (business) location.assign("/account")
      else {
        showSession({ enabled: true, signedIn: false })
        byId("workspace-password").focus()
      }
    } catch (error) {
      notice("workspace-status", error.message, "error")
    } finally {
      loading(byId("logout"), false)
    }
  })
  const publish = campaignForm.elements.publish
  const updateListing = () => {
    visible("listing-fields", publish.checked)
    for (const input of byId("listing-fields").querySelectorAll("input")) {
      input.required = publish.checked && input.type !== "checkbox" && input.name !== "location"
    }
  }
  publish.addEventListener("change", updateListing)
  campaignForm.addEventListener("reset", () => queueMicrotask(updateListing))
  updateListing()
  formAction("create-campaign", "workspace-status", "Creating the campaign draft…", async (values) => {
    const prompts = (field) => String(values.get(field)).split(/\r?\n/).map((question) => question.trim()).filter(Boolean)
    const questions = prompts("questions")
    const ratingQuestions = prompts("ratings")
    if (questions.length !== 3 || ratingQuestions.length !== 3 ||
        new Set([...questions, ...ratingQuestions]).size !== 6 ||
        [...questions, ...ratingQuestions].some((question) => question.length > 500)) {
      throw new Error("Enter three different written questions and three different rating questions, up to 500 characters each.")
    }
    const listing = values.has("publish") ? Object.fromEntries(
      ["title", "business", "businessCategory", "projectCategory", "location"]
        .map((field) => [field, String(values.get(field)).trim()]).filter(([, value]) => value)
    ) : undefined
    if (listing && values.has("announceUpcoming")) listing.announceUpcoming = true
    const campaign = await writeCampaign(campaignRoot, {
      objective: String(values.get("objective")).trim(), questions, ratingQuestions, listing,
      target: Number(values.get("target")),
      reward: usdcAtomic(values.get("reward")), budget: usdcAtomic(values.get("budget")),
    })
    showCampaign(campaign)
    void refreshCampaigns()
    notice("workspace-status", "Draft created. Save the campaign ID to find it later.", "success")
  })
  formAction("operator-campaign-search", "workspace-status", "Looking up the campaign…", async (values) => {
    const campaign = await api(campaignRoot + "/" + campaignId(values.get("campaign")))
    showCampaign(campaign)
    notice("workspace-status", "Campaign found.", "success")
  })
  for (const [id, state] of [["open-campaign", "open"], ["close-campaign", "closed"]]) {
    byId(id).addEventListener("click", async (event) => {
      if (!selected || (state === "closed" && !window.confirm("Close this campaign? It will stop accepting responses."))) return
      const button = event.currentTarget
      const target = selected.id
      loading(button, true)
      notice("workspace-status", state === "open" ? "Checking reward funds and opening…" : "Closing the campaign…")
      try {
        const updated = await writeCampaign(`${campaignRoot}/${target}/state`, { state })
        if (selected?.id === target) showCampaign(updated)
        void refreshCampaigns()
        notice("workspace-status", state === "open" ? "Campaign opened. Share the participant link." :
          "Campaign closed. Its report is available to buy.", "success")
      } catch (error) {
        notice("workspace-status", error.message, "error")
      } finally {
        loading(button, false)
      }
    })
  }
}

const invitation = new URLSearchParams(window.location.search).get("campaign")

function autoLoad(inputId, formId) {
  if (!invitation) return
  byId(inputId).value = invitation
  byId(formId).requestSubmit()
}

function downloadJson(value, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + "\n"], { type: "application/json" }))
  const file = element("a")
  file.href = url
  file.download = name
  document.body.append(file)
  file.click()
  file.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

async function showDiscovery() {
  const discovery = byId("campaign-discovery")
  if (new URLSearchParams(location.search).has("campaign")) {
    discovery.hidden = true
    return
  }
  const fields = ["businessCategory", "projectCategory", "location"]
  const control = (name) => byId("discovery-" + name)
  try {
    const { campaigns } = await api("/campaigns/discover")
    for (const field of fields) {
      const entries = [...new Set(campaigns.map(({ listing }) => listing[field]).filter(Boolean))].sort()
      for (const value of entries) control(field).add(new Option(value, value))
    }
    visible("discovery-location-field", control("location").options.length > 1)
    const render = () => {
      const term = control("search").value.trim().toLowerCase()
      const state = control("status").value
      const filtered = campaigns.filter(({ listing, objective, state: current }) =>
        (!state || state === current) && fields.every((field) => !control(field).value ||
          control(field).value === listing[field]) &&
        [listing.title, listing.business, objective].some((value) => value.toLowerCase().includes(term)))
      const results = byId("discovery-results")
      results.replaceChildren()
      notice("discovery-notice", filtered.length ? "" : campaigns.length ?
        "No public campaigns match these filters." : "No campaigns are listed publicly yet. You can still open an invitation.")
      for (const { id, listing, objective, state, reward, available } of filtered) {
        const card = element("article", undefined, "card form-card discovery-card")
        const active = state === "open"
        card.append(element("p", listing.business, "field-note"), element("h3", listing.title),
          element("p", objective),
          element("p", [listing.businessCategory, listing.projectCategory, listing.location].filter(Boolean).join(" / "), "field-note"),
          element("p", (active ? "Active" : state === "upcoming" ? "Upcoming" : "Closed") + " | " + usdc(reward) + " per accepted response", "discovery-meta"),
          element("p", active ? available + " participant slots available" : state === "upcoming" ? "Responses have not opened" : "Responses closed", "field-note"))
        if (active && available > 0) {
          const link = element("a", "Participate", "button button-primary")
          link.href = "/participate?campaign=" + encodeURIComponent(id)
          card.append(link)
        }
        results.append(card)
      }
    }
    byId("discovery-filters").addEventListener("input", render)
    render()
  } catch {
    notice("discovery-notice", "Public campaigns could not be loaded. Reload to try again or open your invitation.", "error")
  }
}

function setupParticipant() {
  void showDiscovery()
  byId("participant-search").addEventListener("submit", () => visible("participant-invitation"))
  let selected
  let address
  let verified = false
  let proofSession
  let timer
  let qrImageUrl
  let provider
  let watchedProvider
  const self = () => import("/assets/participant-self.js")
  const preparedResponses = new Map()
  function clearProof() {
    clearTimeout(timer)
    proofSession = undefined
    const link = byId("participant-self-link")
    link.removeAttribute("href")
    visible("participant-self-link", false)
    byId("participant-qr-image").removeAttribute("src")
    visible("participant-qr", false)
    if (qrImageUrl) URL.revokeObjectURL(qrImageUrl)
    qrImageUrl = undefined
  }

  function resetIdentity() {
    clearProof()
    address = undefined
    verified = false
    visible("feedback-form", false)
    visible("participant-register", false)
    visible("participant-check", false)
    notice("participant-identity", "")
  }

  function walletChanged() {
    if (!address) return
    resetIdentity()
    notice("participant-identity", "Your wallet changed. Connect again to continue.")
  }

  async function checkIdentity() {
    const checking = address
    if (!checking) return
    try {
      const result = await (await self()).agentStatus(checking)
      if (address !== checking) return
      verified = result.state === "verified"
      visible("feedback-form", verified && Boolean(selected))
      visible("participant-check", !verified)
      visible("participant-register", result.state === "unregistered" && !proofSession)
      if (verified) {
        clearProof()
        notice("participant-identity", `Verified with Self. Rewards go to ${checking.slice(0, 6)}…${checking.slice(-4)}.`, "success")
      } else if (result.state === "ineligible") {
        clearProof()
        notice("participant-identity", "This wallet's Self proof is not eligible. Check it in Self or connect another wallet.", "error")
      } else if (!proofSession) {
        notice("participant-identity", "This wallet needs Self verification.")
      }
    } catch {
      if (address !== checking) return
      verified = false
      visible("feedback-form", false)
      visible("participant-check")
      notice("participant-identity", "Could not check Self right now. Try again.", "error")
    }
  }

  function pollProof(session) {
    timer = setTimeout(async () => {
      if (proofSession !== session) return
      if (Date.now() >= session.expiresAt) {
        clearProof()
        visible("participant-register")
        notice("participant-identity", "The Self link expired. Prepare a new one.", "error")
        return
      }
      await checkIdentity()
      if (proofSession === session) pollProof(session)
    }, 8000)
  }

  async function identityAction(button, action, fallback) {
    loading(button, true)
    try { await action() }
    catch { notice("participant-identity", fallback, "error") }
    finally { loading(button, false) }
  }

  byId("participant-connect").addEventListener("click", (event) => {
    const button = event.currentTarget
    const wallet = window.ethereum
    if (typeof wallet?.request !== "function") {
      notice("participant-identity", "Open this invitation in a browser with a wallet.", "error")
      return
    }
    identityAction(button, async () => {
      resetIdentity()
      provider = wallet
      if (watchedProvider !== wallet) {
        watchedProvider?.removeListener?.("accountsChanged", walletChanged)
        wallet.on?.("accountsChanged", walletChanged)
        watchedProvider = wallet
      }
      address = await (await self()).connectAgent(provider)
      notice("participant-identity", "Checking your Self proof…")
      await checkIdentity()
    }, "Wallet connection did not finish. Try again.")
  })

  byId("participant-register").addEventListener("click", (event) => {
    const button = event.currentTarget
    const account = address
    if (!account) return
    identityAction(button, async () => {
      notice("participant-identity", "Approve the registration message in your wallet.")
      const client = await self()
      const session = await client.registrationLink(provider, account)
      const qr = await client.loadSelfQr(session.url)
      if (address !== account) return
      proofSession = session
      qrImageUrl = URL.createObjectURL(qr.png)
      byId("participant-qr-image").src = qrImageUrl
      visible("participant-qr")
      byId("participant-self-link").href = qr.deepLink
      visible("participant-self-link")
      visible("participant-register", false)
      notice("participant-identity", "Finish verification in Self, then return here. We will check automatically.")
      pollProof(session)
    }, "Could not prepare Self verification. Check your wallet and try again.")
  })

  byId("participant-check").addEventListener("click", (event) => {
    identityAction(event.currentTarget, checkIdentity, "Could not check Self right now.")
  })

  formAction("participant-search", "participant-status", "Loading campaign questions…", async (values) => {
    selected = undefined
    visible("feedback-form", false)
    visible("participant-verification", false)
    visible("participant-preview", false)
    const campaign = await api("/campaigns/" + campaignId(values.get("campaign")))
    summary("participant-summary", campaign, true)
    visible("participant-preview")
    byId("participant-lookup").open = false
    if (campaign.state !== "open") {
      notice("participant-status", "This campaign is closed to responses.")
      return
    }
    selected = campaign
    const stack = byId("feedback-questions")
    stack.replaceChildren()
    campaign.questions.forEach((question, index) => {
      const id = "answer-" + index
      const label = element("label", (index + 1) + ". " + question)
      label.htmlFor = id
      const field = element("textarea")
      field.id = id
      field.name = "answer"
      field.required = true
      field.maxLength = 1000
      field.rows = 3
      stack.append(label, field)
      if (campaign.writtenMinimum) {
        const minimum = campaign.writtenMinimum
        const counter = element("p", undefined, "field-note")
        counter.id = id + "-counter"
        field.setAttribute("aria-describedby", counter.id)
        const update = () => {
          const length = field.value.trim().length
          counter.textContent = length + "/" + minimum + " minimum"
          field.setCustomValidity(length < minimum ? "Enter at least " + minimum +
            " characters, excluding spaces at the beginning or end." : "")
        }
        field.addEventListener("input", update)
        update()
        stack.append(counter)
      }
    })
    for (const [index, question] of (campaign.ratingQuestions ?? []).entries()) {
      const group = element("fieldset", undefined, "rating-question")
      const selectedValue = element("span", "Choose 1 to 5 stars", "field-note")
      const stars = element("div", undefined, "rating-stars")
      group.append(element("legend", (campaign.questions.length + index + 1) + ". " + question), stars, selectedValue)
      for (let score = 1; score <= 5; score++) {
        const label = element("label")
        const input = element("input")
        input.type = "radio"
        input.name = "rating-" + index
        input.value = String(score)
        input.required = true
        input.setAttribute("aria-label", score + (score === 1 ? " star" : " stars"))
        const star = element("span", "\u2605")
        star.setAttribute("aria-hidden", "true")
        label.append(input, star)
        stars.append(label)
      }
      group.addEventListener("change", (event) => {
        const score = Number(event.target.value)
        selectedValue.textContent = score + "/5 selected"
        for (const [i, label] of [...stars.children].entries()) label.classList.toggle("filled", i < score)
      })
      stack.append(group)
    }
    visible("participant-verification")
    visible("feedback-form", verified)
    notice("participant-status", campaign.objective + " · Reward: " + usdc(campaign.reward))
  })
  formAction("feedback-form", "participant-status", "Approve the request in your wallet…", async (values) => {
    if (!selected || !address || !verified) throw new Error("Verify your Self agent first.")
    if (!values.has("consent")) throw new Error("Confirm that you agree to take part.")
    const campaign = selected
    const account = address
    const answers = values.getAll("answer").map((value) => String(value).trim())
    if (answers.some((answer) => !answer)) throw new Error("Answer each question before sending.")
    for (const [index] of (campaign.ratingQuestions ?? []).entries()) {
      const score = Number(values.get("rating-" + index))
      if (!Number.isInteger(score) || score < 1 || score > 5) throw new Error("Choose a rating from 1 to 5 for each rating question.")
      answers.push(score)
    }
    const minimum = campaign.writtenMinimum ?? 1
    if (answers.slice(0, campaign.questions.length).some((answer) => answer.length < minimum)) {
      throw new Error("Write at least " + minimum + " characters for each written answer.")
    }
    const content = JSON.stringify([campaign.id, account, answers])
    const responseId = preparedResponses.get(content) ?? crypto.randomUUID()
    preparedResponses.set(content, responseId)
    const path = `/campaigns/${campaign.id}/responses`
    let request
    try {
      request = await (await self()).signedResponse(provider, account, path, JSON.stringify({ responseId, answers }))
    } catch {
      throw new Error("Your wallet did not sign the response. Try again.")
    }
    if (selected !== campaign || address !== account) throw new Error("The campaign or wallet changed. Please try again.")
    const response = await fetch(path, { ...request, signal: AbortSignal.timeout(20_000) })
      .catch(() => { throw new Error("We could not confirm delivery. Retry with the same answers.") })
    const result = await response.json().catch(() => null)
    if (!response.ok || result?.responseId !== responseId) {
      throw new Error(messages[result?.error] ?? "The seller could not accept this response.")
    }
    if (selected !== campaign || address !== account) return
    visible("feedback-form", false)
    notice("participant-status", "Feedback received. Reference: " + responseId +
      ". Reward recorded for review after the campaign closes.", "success")
  })
  autoLoad("participant-id", "participant-search")
}

const tabPurchases = new Map()

function purchaseId(campaign) {
  if (tabPurchases.has(campaign)) return tabPurchases.get(campaign)
  const key = `humansignal.purchase.${campaign}`
  let id = crypto.randomUUID()
  try {
    const saved = sessionStorage.getItem(key)
    if (saved && uuid.test(saved)) id = saved
    else sessionStorage.setItem(key, id)
  } catch {
    // Keep the ID in this tab if the browser disables session storage.
  }
  tabPurchases.set(campaign, id)
  return id
}

function parseReport(text) {
  const file = JSON.parse(text.replace(/^\uFEFF/, ""))
  const { requestId, report } = file?.body ?? {}
  const receipt = file?.receipt
  if (file?.status !== 200 || !uuid.test(requestId ?? "") || !uuid.test(report?.campaignId ?? "") ||
      !receipt?.success || receipt.network !== "eip155:42220" || receipt.amount !== "10000" ||
      !address.test(receipt.payer ?? "") || !hash.test(receipt.transaction ?? "") ||
      typeof report.objective !== "string" || !Number.isSafeInteger(report.responseCount) ||
      !Number.isSafeInteger(report.target) || !Array.isArray(report.questions) || !Array.isArray(report.limitations) ||
      !report.limitations.every((value) => typeof value === "string") ||
      !report.questions.every((item) => typeof item?.question === "string" && Array.isArray(item.answers) &&
        item.answers.every((answer) => typeof answer?.answer === "string" && Number.isSafeInteger(answer.count) &&
          Array.isArray(answer.responseIds) && answer.responseIds.every((ref) => typeof ref === "string" && uuid.test(ref))))) {
    throw new Error("Choose the JSON output of a successful campaign report purchase.")
  }
  if (report.ratings !== undefined && (!Array.isArray(report.ratings) || report.ratings.length !== 3 ||
      !report.ratings.every((rating) => typeof rating?.question === "string" &&
        (report.responseCount ? Number.isInteger(rating.averageHundredths) &&
          rating.averageHundredths >= 100 && rating.averageHundredths <= 500 : rating.averageHundredths === null) &&
        Array.isArray(rating.distribution) && rating.distribution.length === 5 &&
        rating.distribution.every((count) => Number.isSafeInteger(count) && count >= 0) &&
        rating.distribution.reduce((sum, count) => sum + count, 0) === report.responseCount))) {
    throw new Error("The report contains invalid rating results.")
  }
  return { requestId, report, receipt }
}

function renderReport(report, receipt) {
  const preview = byId("report-preview")
  const explorer = element("a", "View settlement on CeloScan ↗", "text-link")
  explorer.href = "https://celoscan.io/tx/" + receipt.transaction
  const save = element("button", "Save report for integrity verification", "button button-outline")
  save.type = "button"
  save.addEventListener("click", () => downloadJson(report, `humansignal-report-${report.campaignId}.json`))
  preview.replaceChildren(explorer,
    element("h3", report.objective), element("p", `${report.responseCount} of ${report.target} target responses`))
  for (const result of report.questions) {
    const block = element("article", undefined, "report-question")
    block.append(element("h4", result.question))
    for (const group of result.answers) {
      const refs = element("details", undefined, "response-refs")
      refs.append(element("summary", "Response references"), element("p", group.responseIds.join(", ")))
      block.append(element("p", `${group.answer} (${group.count})`), refs)
    }
    if (!result.answers.length) block.append(element("p", "No accepted answers."))
    preview.append(block)
  }
  for (const rating of report.ratings ?? []) {
    const block = element("article", undefined, "report-question")
    block.append(element("h4", rating.question),
      element("p", rating.averageHundredths === null ? "No accepted ratings." :
        (rating.averageHundredths / 100).toFixed(2) + " out of 5 average"))
    const distribution = element("ul")
    rating.distribution.forEach((count, index) =>
      distribution.append(element("li", (index + 1) + (index === 0 ? " star: " : " stars: ") + count)))
    block.append(distribution)
    preview.append(block)
  }
  const list = element("ul", undefined, "limitation-list")
  for (const limitation of report.limitations) list.append(element("li", limitation))
  preview.append(element("h4", "Limitations"), list, save)
  visible("report-preview")
}

function setupBuyer() {
  let selected
  let receiptCheck
  formAction("report-search", "report-status", "Loading campaign status…", async (values) => {
    selected = undefined
    receiptCheck?.abort()
    const input = byId("report-file")
    input.value = ""
    input.disabled = true
    byId("report-preview").replaceChildren()
    visible("report-preview", false)
    notice("receipt-status", "")
    visible("report-purchase", false)
    visible("purchase-handoff", false)
    try {
      const campaign = await api("/campaigns/" + campaignId(values.get("campaign")))
      if (campaign.state !== "closed") {
        notice("report-status", "The report becomes available after the operator closes the campaign.")
        return
      }
      selected = campaign
      summary("buyer-summary", selected)
      visible("report-purchase")
      notice("report-status", "This campaign is closed. A report is available through the signed-agent client.")
    } finally {
      input.disabled = false
    }
  })
  byId("prepare-purchase").addEventListener("click", () => {
    if (!selected) return
    const id = purchaseId(selected.id)
    byId("purchase-command").textContent = [
      `$env:RESEARCH_URL = '${window.location.origin}/research'`,
      "$env:SELLER_PAY_TO = Read-Host 'Confirmed seller PayTo address'",
      "$env:BUYER_KEY_FILE = Read-Host 'Path to your protected Self agent key file'",
      "$folder = Join-Path $env:LOCALAPPDATA 'HumanSignal/Reports'",
      "New-Item -ItemType Directory -Path $folder -Force | Out-Null",
      `$file = Join-Path $folder 'report-${id}.json'`,
      "$previousEncoding = [Console]::OutputEncoding",
      "try {",
      "  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
      `  $reportOutput = node --env-file-if-exists=.env --import tsx src/buyer.ts ${id} ${selected.id}`,
      "  if ($LASTEXITCODE -eq 0) {",
      "    $reportJson = $reportOutput -join [Environment]::NewLine",
      "    $receiptResult = $reportJson | ConvertFrom-Json -ErrorAction Stop",
      "    if ($receiptResult.status -eq 200 -and $receiptResult.receipt.success) {",
      "      [IO.File]::WriteAllText($file, $reportJson, [Text.UTF8Encoding]::new($false))",
      "      Write-Output $file",
      "    }",
      "  }",
      "} finally { [Console]::OutputEncoding = $previousEncoding }",
    ].join("\n")
    visible("purchase-handoff")
    notice("report-status", "Purchase command ready. If payment is interrupted, reconcile this purchase ID before retrying.")
  })
  byId("report-file").addEventListener("change", async (event) => {
    receiptCheck?.abort()
    const check = new AbortController()
    receiptCheck = check
    const file = event.currentTarget.files[0]
    visible("report-preview", false)
    byId("report-preview").replaceChildren()
    notice("receipt-status", file ? "Checking the saved receipt…" : "")
    if (!file) return
    try {
      if (file.size > 128 * 1024 * 1024) throw new Error("The report file exceeds the browser’s 128 MB preview limit.")
      let parsed
      try {
        parsed = parseReport(await file.text())
      } catch {
        throw new Error("Choose the JSON output of a successful campaign report purchase.")
      }
      if (check.signal.aborted) return
      const { report, receipt, requestId } = parsed
      if (selected && report.campaignId !== selected.id) throw new Error("This file belongs to a different campaign.")
      const result = await api("/ui/receipt", { method: "POST", signal: check.signal, data: {
        campaignId: report.campaignId, requestId, payer: receipt.payer, transaction: receipt.transaction,
      } })
      if (check.signal.aborted) return
      if (!result.verified) throw new Error("Receipt verification did not complete.")
      renderReport(report, receipt)
      notice("receipt-status", "Celo receipt verified for 0.01 USDC. The report below is from your local file. Check its contents with H4.2.", "success")
    } catch (error) {
      if (!check.signal.aborted) notice("receipt-status", error.message, "error")
    }
  })
  autoLoad("report-id", "report-search")
}

let toastTimer
async function copyText(value, label) {
  try {
    await navigator.clipboard.writeText(value)
    notice("copy-status", label + " copied.", "success")
  } catch {
    notice("copy-status", "Clipboard access was unavailable.", "error")
  }
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => notice("copy-status", ""), 4_000)
}

for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", () => {
    const target = byId(button.dataset.copy)
    void copyText(target.dataset.copyValue ?? target.textContent,
      button.dataset.copy === "account-wallet" ? "Wallet address" : "Command")
  })
}

if (currentPage === "/account") {
  const selectSection = () => {
    for (const link of document.querySelectorAll(".account-nav a")) {
      if (link.pathname === "/account" && link.hash === (location.hash || "#my-account")) {
        link.setAttribute("aria-current", "location")
      } else link.removeAttribute("aria-current")
    }
  }
  addEventListener("hashchange", selectSection)
  selectSection()
}

if (currentPage === "/workspace") setupWorkspace()
if (currentPage === "/business") setupWorkspace(true)
if (currentPage === "/participate") setupParticipant()
if (currentPage === "/report") setupBuyer()
if (currentPage === "/demo") {
  const run = byId("run-demo")
  run.addEventListener("click", async () => {
    loading(run, true)
    notice("demo-status", "Checking production and public evidence…")
    let checks = []
    try {
      const response = await api("/ui/demo", { signal: AbortSignal.timeout(12_000) })
      if (!Array.isArray(response.checks)) throw Error("Invalid public check response")
      checks = response.checks
      notice("demo-status", "Checks complete. Results may be reused for up to one minute.")
    } catch {
      notice("demo-status", "The public checks are unavailable. Try again shortly.", "error")
    } finally {
      for (const row of document.querySelectorAll("[data-check]")) {
        const check = checks.find((item) => item.id === row.dataset.check)
        const status = row.querySelector(".state")
        status.textContent = check?.status ?? "Unavailable"
        status.dataset.result = status.textContent
        const stamp = row.querySelector("time")
        const time = new Date(check?.checkedAt ?? Date.now())
        stamp.dateTime = time.toISOString()
        stamp.textContent = time.toLocaleTimeString()
      }
      loading(run, false)
    }
  })
}
if (currentPage === "/participate" && invitation && uuid.test(invitation)) {
  byId("header-open-app").href = "/account?campaign=" + encodeURIComponent(invitation)
  byId("mobile-open-app").href = byId("header-open-app").href
}
