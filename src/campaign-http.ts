import { createHash, timingSafeEqual } from "node:crypto"
import type { FacilitatorClient } from "@x402/core/server"
import { parseAnswers, parseCampaign, type CampaignOwner, type openCampaigns } from "./campaign.js"
import { authenticate, createResearchHandler, json, UUID } from "./service.js"
import type { FundingSnapshot, openRewards } from "./rewards.js"

export const CAMPAIGN_BODY_BYTES = 128 * 1024

interface CampaignOptions extends Omit<Parameters<typeof createResearchHandler>[0], "research" | "campaign"> {
  campaigns: ReturnType<typeof openCampaigns>
  rewards: ReturnType<typeof openRewards>
  rewardFunding?: () => Promise<FundingSnapshot>
  adminToken?: string
  resolveNullifier: (verifiedAgentId: bigint) => Promise<bigint>
  settle: FacilitatorClient["settle"]
}

function tokenDigest(value: string) {
  return createHash("sha256").update(value).digest()
}

export function createCampaignHandler(options: CampaignOptions) {
  const { campaigns } = options
  const admin = options.adminToken && tokenDigest(`Bearer ${options.adminToken}`)
  const url = new URL(options.resourceUrl)
  const route = /^\/campaigns\/([^/]+)(?:\/(state|responses|report|rewards))?$/

  return async (request: Request, owner?: CampaignOwner): Promise<Response> => {
    const { pathname, search } = new URL(request.url)
    if (search) return json(404, { error: "not_found" })
    if (pathname === "/campaigns/discover") {
      if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { allow: "GET" })
      return json(200, { campaigns: campaigns.discover() })
    }
    const isAdmin = Boolean(admin && timingSafeEqual(admin, tokenDigest(request.headers.get("authorization") ?? "")))
    if (pathname === "/campaigns") {
      if (request.method !== "POST" && request.method !== "GET") {
        return json(405, { error: "method_not_allowed" }, { allow: "GET, POST" })
      }
      if (!isAdmin && !owner) return json(401, { error: "operator_authentication_required" })
      if (request.method === "GET") return json(200, { campaigns: campaigns.overview(owner) })
      const input = parseCampaign(await request.json().catch(() => null))
      if (!input) return json(400, { error: "invalid_campaign" })
      const id = campaigns.create(input, owner)
      return json(201, campaigns.get(id), { location: `/campaigns/${id}` })
    }

    const match = route.exec(pathname)
    if (!match || !UUID.test(match[1]) || match[1] !== match[1].toLowerCase()) return json(404, { error: "not_found" })
    const [, id, action] = match
    if (owner && ((action && action !== "state") || !campaigns.owns(id, owner))) {
      return json(404, { error: "not_found" })
    }
    const method = action === undefined || action === "rewards" ? "GET" : "POST"
    if (request.method !== method) return json(405, { error: "method_not_allowed" }, { allow: method })
    if ((action === "state" || action === "rewards") && !isAdmin && !owner) {
      return json(401, { error: "operator_authentication_required" })
    }
    const campaign = campaigns.get(id)
    if (!campaign || (campaign.state === "draft" && !isAdmin && !owner)) return json(404, { error: "not_found" })
    switch (action) {
      case undefined:
        return json(200, campaign)
      case "state": {
        const input = await request.json().catch(() => null) as { state?: unknown } | null
        const state = input?.state
        if (state !== "open" && state !== "closed") return json(400, { error: "invalid_campaign_state" })
        if (state === "open") {
          if (campaign.state !== "draft") return json(409, { error: "invalid_campaign_transition" })
          if (!options.rewardFunding) return json(503, { error: "reward_wallet_unconfigured" })
          let snapshot
          try {
            snapshot = await options.rewardFunding()
          } catch {
            return json(503, { error: "reward_funding_unavailable" })
          }
          const result = options.rewards.openCampaign(id, snapshot)
          if (result !== "opened") return json(409, { error: result })
        } else if (!campaigns.transition(id, state)) {
          return json(409, { error: "invalid_campaign_transition" })
        }
        return json(200, campaigns.get(id))
      }
      case "rewards":
        return json(200, { campaignId: id, rewards: options.rewards.ledger(id) })
      case "responses": {
        const identity = await authenticate(request, options, CAMPAIGN_BODY_BYTES)
        if (identity instanceof Response) return identity
        let input: { responseId?: unknown; answers?: unknown } | null
        try {
          input = JSON.parse(identity.body)
        } catch {
          return json(400, { error: "invalid_json" })
        }
        const answers = parseAnswers(input?.answers, campaign.questions.length, campaign.ratingQuestions?.length, campaign.writtenMinimum)
        if (!answers || typeof input?.responseId !== "string" || !UUID.test(input.responseId)) {
          return json(400, { error: !answers && campaign.writtenMinimum ? "invalid_structured_feedback" : "invalid_campaign_response" })
        }
        if (identity.agentId <= 0n) return json(401, { error: "unverified_human" })
        let nullifier
        try {
          nullifier = await options.resolveNullifier(identity.agentId)
        } catch {
          return json(503, { error: "self_registry_unavailable" })
        }
        if (nullifier <= 0n) return json(401, { error: "unverified_human" })
        const result = campaigns.submit(id, nullifier.toString(), identity.payer, input.responseId.toLowerCase(), answers)
        return result.status === "accepted" ? json(200, { responseId: result.responseId }) :
          json(409, { error: result.status })
      }
      case "report":
        if (campaign.state !== "closed") return json(409, { error: "report_not_ready" })
        return createResearchHandler({
          ...options,
          campaign: { id, settle: options.settle },
          resourceUrl: new URL(pathname, url).href,
          async research() {
            const report = campaigns.report(id)
            if (!report) throw new Error("Campaign report is unavailable")
            return report
          },
        })(request)
    }
    return json(404, { error: "not_found" })
  }
}
