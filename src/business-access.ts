import { randomUUID } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import type { Address } from "viem"
import { json, UUID } from "./service.js"

export const BUSINESS_ACCESS_BODY_BYTES = 4096
type Identity = { wallet: Address; agentId: string }
type Status = "pending" | "approved" | "declined"
type Application = { name: string; category: string; purpose: string; website: string | null }
type StoredRequest = Identity & Application & {
  id: string; decision: Status; createdAt: string; reviewedAt: string | null
}

interface Options {
  db: DatabaseSync
  origin: string
  account(request: Request): Promise<Identity | Response | undefined>
  owner(wallet: Address, agentId: string): boolean
}

function text(value: unknown, max: number) {
  return typeof value === "string" && value.length <= max ? value.trim() : ""
}

function application(value: unknown): Application | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  const body = value as Record<string, unknown>
  if (Object.keys(body).some((key) => !["name", "category", "purpose", "website"].includes(key))) return
  const name = text(body.name, 100)
  const category = text(body.category, 80)
  const purpose = text(body.purpose, 800)
  if (!name || !category || !purpose) return
  let website: string | null = null
  if (body.website !== undefined) {
    if (typeof body.website !== "string" || body.website.length > 250) return
    if (body.website.trim()) {
      try {
        const url = new URL(body.website)
        if ((url.protocol !== "https:" && url.protocol !== "http:") ||
            !url.hostname || url.username || url.password || url.search || url.hash) return
        website = url.href
      } catch { return }
    }
  }
  return { name, category, purpose, website }
}

export function createBusinessAccessHandler({ db, origin, account, owner }: Options) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS business_access_requests (
      id TEXT PRIMARY KEY, wallet TEXT NOT NULL UNIQUE, agent_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL, category TEXT NOT NULL, purpose TEXT NOT NULL, website TEXT,
      decision TEXT NOT NULL CHECK(decision IN ('pending','approved','declined')),
      created_at TEXT NOT NULL, reviewed_at TEXT
    ) STRICT
  `)
  const projection = `SELECT id,wallet,agent_id AS agentId,name,category,purpose,website,decision,
    created_at AS createdAt,reviewed_at AS reviewedAt FROM business_access_requests`
  const mine = db.prepare(projection + " WHERE wallet=? AND agent_id=?")
  const byId = db.prepare(projection + " WHERE id=?")
  const queue = db.prepare(projection + " ORDER BY CASE WHEN decision='pending' THEN 0 ELSE 1 END, rowid LIMIT 100")
  const insert = db.prepare(`
    INSERT INTO business_access_requests VALUES (?,?,?,?,?,?,?,'pending',?,NULL) ON CONFLICT DO NOTHING
  `)
  const decide = db.prepare("UPDATE business_access_requests SET decision=?,reviewed_at=? WHERE id=?")

  function view(row: StoredRequest) {
    const { decision, ...fields } = row
    const allowlistMatched = owner(row.wallet, row.agentId)
    // A recorded decision can never grant or retain a role that the allowlist does not grant.
    const status: Status = allowlistMatched ? "approved" : decision === "declined" ? "declined" : "pending"
    return { ...fields, status }
  }
  function reviewView(row: StoredRequest) {
    return { ...view(row), decision: row.decision, allowlistMatched: owner(row.wallet, row.agentId) }
  }

  return {
    async applicant(request: Request) {
      const url = new URL(request.url)
      if (url.origin !== origin || url.pathname !== "/ui/account/business-access" || url.search) {
        return json(404, { error: "not_found" })
      }
      if (request.method !== "GET" && request.method !== "POST") return json(405, { error: "method_not_allowed" })
      if (request.method === "POST" && request.headers.get("origin") !== origin) return json(403, { error: "origin_required" })
      const identity = await account(request)
      if (identity instanceof Response) return identity
      if (!identity) return json(401, { error: "account_verification_required" })
      const { wallet, agentId } = identity
      if (request.method === "GET") {
        const previous = mine.get(wallet, agentId) as StoredRequest | undefined
        return json(200, { request: previous ? view(previous) : null })
      }
      const data = application(await request.json().catch(() => null))
      if (!data) return json(400, { error: "invalid_business_application" })
      if (owner(wallet, agentId)) return json(409, { error: "business_access_already_granted" })
      const id = randomUUID()
      const saved = insert.run(id, wallet, agentId, data.name, data.category, data.purpose, data.website, new Date().toISOString())
      if (saved.changes !== 1) return json(409, { error: "business_access_request_exists" })
      return json(201, { request: view(byId.get(id) as StoredRequest) })
    },
    // The web router invokes this only after authenticating the existing operator cookie.
    async review(request: Request, id?: string) {
      if (!id && request.method === "GET") {
        return json(200, { requests: (queue.all() as unknown as StoredRequest[]).map(reviewView) })
      }
      if (id && !UUID.test(id)) return json(404, { error: "not_found" })
      if (!id || request.method !== "POST") return json(405, { error: "method_not_allowed" })
      const input = await request.json().catch(() => null) as { decision?: string; authorityVerified?: boolean } | null
      if (input?.decision !== "decline" && !(input?.decision === "approve" && input.authorityVerified === true)) {
        return json(400, { error: "invalid_business_decision" })
      }
      const row = byId.get(id.toLowerCase()) as StoredRequest | undefined
      if (!row) return json(404, { error: "not_found" })
      const approved = input.decision === "approve"
      if (approved !== owner(row.wallet, row.agentId)) return json(409, { error: "business_allowlist_mismatch" })
      decide.run(approved ? "approved" : "declined", new Date().toISOString(), row.id)
      return json(200, { request: reviewView(byId.get(row.id) as StoredRequest) })
    },
  }
}
