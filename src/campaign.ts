import { createHash, randomUUID } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import { writeTransaction } from "./store.js"

export type CampaignState = "draft" | "open" | "closed"
export interface CampaignOwner { wallet: string; agentId: string }
export interface CampaignInput {
  objective: string
  questions: string[]
  target: number
  reward: number
  budget: number
  ratingQuestions?: string[]
  listing?: { title: string; business: string; businessCategory: string; projectCategory: string; location?: string; announceUpcoming?: true }
}

function boundedText(value: unknown, max: number) {
  return typeof value === "string" && value.length <= max && value.trim() ? value.trim() : undefined
}

export function parseCampaign(value: unknown): CampaignInput | undefined {
  if (!value || typeof value !== "object") return
  const { objective, questions, target, reward, budget } = value as Record<string, unknown>
  const goal = boundedText(objective, 1000)
  if (!goal || !Array.isArray(questions) || questions.length < 1 || questions.length > 20) return
  const prompts = questions.map((question) => boundedText(question, 500))
  if (!prompts.every((prompt): prompt is string => prompt !== undefined) || new Set(prompts).size !== prompts.length) return
  if (typeof target !== "number" || !Number.isSafeInteger(target) || target < 1 || target > 1000 ||
      typeof reward !== "number" || !Number.isSafeInteger(reward) || reward < 1 ||
      typeof budget !== "number" || !Number.isSafeInteger(budget) || budget < 1 ||
      BigInt(reward) * BigInt(target) > BigInt(budget)) return
  const extra = value as Record<string, unknown>
  let ratingQuestions: string[] | undefined
  if (extra.ratingQuestions !== undefined) {
    if (prompts.length !== 3 || !Array.isArray(extra.ratingQuestions) || extra.ratingQuestions.length !== 3) return
    const ratings = extra.ratingQuestions.map((question) => boundedText(question, 500))
    if (!ratings.every((prompt): prompt is string => prompt !== undefined) ||
        new Set([...prompts, ...ratings]).size !== 6) return
    ratingQuestions = ratings
  }
  let listing: CampaignInput["listing"]
  if (extra.listing !== undefined) {
    if (!extra.listing || typeof extra.listing !== "object") return
    const input = extra.listing as Record<string, unknown>
    const title = boundedText(input.title, 120)
    const business = boundedText(input.business, 100)
    const businessCategory = boundedText(input.businessCategory, 80)
    const projectCategory = boundedText(input.projectCategory, 80)
    const location = boundedText(input.location, 100)
    if (!title || !business || !businessCategory || !projectCategory ||
        (input.location !== undefined && !location) ||
        (input.announceUpcoming !== undefined && input.announceUpcoming !== true)) return
    listing = { title, business, businessCategory, projectCategory, ...(location && { location }),
      ...(input.announceUpcoming === true && { announceUpcoming: true }) }
  }
  return { objective: goal, questions: prompts, target, reward, budget,
    ...(ratingQuestions && { ratingQuestions }), ...(listing && { listing }) }
}

const STRUCTURED_WRITTEN_MINIMUM = 50

export function parseAnswers(value: unknown, count: number, ratings = 0, minimum = 1): (string | number)[] | undefined {
  if (!Array.isArray(value) || value.length !== count + ratings) return
  const answers = value.slice(0, count).map((answer) => boundedText(answer, 1000))
  const scores: unknown[] = value.slice(count)
  if (answers.every((answer): answer is string => answer !== undefined && answer.length >= minimum) &&
      scores.every((score): score is number => typeof score === "number" &&
        Number.isInteger(score) && score >= 1 && score <= 5)) return [...answers, ...scores]
}

export function openCampaigns(db: DatabaseSync) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS campaigns (
      id TEXT PRIMARY KEY, objective TEXT NOT NULL, questions TEXT NOT NULL,
      target INTEGER NOT NULL CHECK(target BETWEEN 1 AND 1000),
      reward INTEGER NOT NULL CHECK(reward > 0),
      budget INTEGER NOT NULL CHECK(budget >= reward * target),
      state TEXT NOT NULL CHECK(state IN ('draft','open','closed'))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS campaign_extensions (
      campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id),
      rating_questions TEXT,
      listing TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS campaign_written_rules (
      campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id), minimum INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS campaign_responses (
      campaign_id TEXT NOT NULL REFERENCES campaigns(id),
      id TEXT NOT NULL, human_key TEXT NOT NULL, agent TEXT NOT NULL, answers TEXT NOT NULL,
      PRIMARY KEY (campaign_id,id), UNIQUE(campaign_id,human_key)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS campaign_owners (
      campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id),
      wallet TEXT NOT NULL, agent_id TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS campaigns_by_owner ON campaign_owners(wallet, agent_id);
    CREATE TABLE IF NOT EXISTS campaign_rewards (
      campaign_id TEXT NOT NULL, response_id TEXT NOT NULL, recipient TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount > 0),
      status TEXT NOT NULL CHECK(status IN ('accrued','eligible')),
      PRIMARY KEY (campaign_id,response_id),
      FOREIGN KEY (campaign_id,response_id) REFERENCES campaign_responses(campaign_id,id)
    ) STRICT;
  `)
  const insert = db.prepare("INSERT INTO campaigns VALUES (?,?,?,?,?,?,'draft')")
  const getRow = db.prepare("SELECT * FROM campaigns WHERE id = ?")
  const overviewSql = `
    SELECT c.id, c.objective, c.state, c.target, c.reward, c.budget,
      (SELECT count(*) FROM campaign_responses r WHERE r.campaign_id = c.id) AS responseCount
    FROM campaigns c`
  const extension = db.prepare("SELECT rating_questions, listing FROM campaign_extensions WHERE campaign_id=?")
  const writtenRule = db.prepare("SELECT minimum FROM campaign_written_rules WHERE campaign_id=?")
  const addWrittenRule = db.prepare("INSERT INTO campaign_written_rules VALUES (?,?)")
  const addExtension = db.prepare("INSERT INTO campaign_extensions VALUES (?,?,?)")
  const publicOverview = db.prepare(overviewSql.replace("SELECT c.id,", "SELECT e.listing, c.id,") + `
    JOIN campaign_extensions e ON e.campaign_id=c.id
    WHERE e.listing IS NOT NULL AND (c.state IN ('open','closed') OR
      json_type(e.listing, '$.announceUpcoming') = 'true')
    ORDER BY c.state='open' DESC,c.state='draft' DESC,c.rowid DESC LIMIT 100`)
  const overview = db.prepare(overviewSql + " ORDER BY c.rowid DESC LIMIT 100")
  const ownerOverview = db.prepare(overviewSql + `
    JOIN campaign_owners o ON o.campaign_id=c.id WHERE o.wallet=? AND o.agent_id=?
    ORDER BY c.rowid DESC LIMIT 100`)
  const addOwner = db.prepare("INSERT INTO campaign_owners VALUES (?,?,?)")
  const owns = db.prepare("SELECT 1 FROM campaign_owners WHERE campaign_id=? AND wallet=? AND agent_id=?")
  const change = db.prepare("UPDATE campaigns SET state = ? WHERE id = ? AND state = ?")
  const activateRewards = db.prepare("UPDATE campaign_rewards SET status = 'eligible' WHERE campaign_id = ?")
  const byHuman = db.prepare("SELECT id, agent, answers FROM campaign_responses WHERE campaign_id = ? AND human_key = ?")
  const byId = db.prepare("SELECT 1 FROM campaign_responses WHERE campaign_id = ? AND id = ?")
  const count = db.prepare("SELECT count(*) AS count FROM campaign_responses WHERE campaign_id = ?")
  const responses = db.prepare("SELECT id, answers FROM campaign_responses WHERE campaign_id = ? ORDER BY id")
  const record = db.prepare("INSERT INTO campaign_responses VALUES (?,?,?,?,?)")
  const accrue = db.prepare("INSERT INTO campaign_rewards VALUES (?,?,?,?,'accrued')")

  function get(id: string) {
    const row = getRow.get(id) as (Omit<CampaignInput, "questions"> & { id: string; state: CampaignState; questions: string }) | undefined
    if (!row) return
    const extra = extension.get(id)
    const minimum = writtenRule.get(id)?.minimum
    return { ...row, ...(typeof minimum === "number" && { writtenMinimum: minimum }), questions: JSON.parse(row.questions) as string[],
      ...(extra?.rating_questions && { ratingQuestions: JSON.parse(String(extra.rating_questions)) as string[] }),
      ...(extra?.listing && { listing: JSON.parse(String(extra.listing)) as NonNullable<CampaignInput["listing"]> }),
    }
  }

  return {
    get,
    discover: () => publicOverview.all().map(({ id, objective, state, target, reward, responseCount, listing }) => ({
      id, objective, state: state === "draft" ? "upcoming" : state, reward,
      available: state === "open" ? Number(target) - Number(responseCount) : 0,
      listing: JSON.parse(String(listing)),
    })),
    overview: (owner?: CampaignOwner) => owner ? ownerOverview.all(owner.wallet, owner.agentId) : overview.all(),
    owns: (id: string, owner: CampaignOwner) => Boolean(owns.get(id, owner.wallet, owner.agentId)),
    create(input: CampaignInput, owner?: CampaignOwner) {
      const id = randomUUID()
      writeTransaction(db, () => {
        insert.run(id, input.objective, JSON.stringify(input.questions), input.target, input.reward, input.budget)
        if (owner) addOwner.run(id, owner.wallet, owner.agentId)
        if (input.ratingQuestions) addWrittenRule.run(id, STRUCTURED_WRITTEN_MINIMUM)
        if (input.ratingQuestions || input.listing) addExtension.run(id,
          input.ratingQuestions ? JSON.stringify(input.ratingQuestions) : null,
          input.listing ? JSON.stringify(input.listing) : null)
      })
      return id
    },
    transition(id: string, to: "closed") {
      return writeTransaction(db, () => {
        const changed = change.run(to, id, "open").changes === 1
        if (changed) activateRewards.run(id)
        return changed
      })
    },
    submit(campaignId: string, nullifier: string, agent: string, id: string, answers: (string | number)[]) {
      const humanKey = createHash("sha256").update(`${campaignId}:${nullifier}`).digest("hex")
      const serialized = JSON.stringify(answers)
      return writeTransaction(db, () => {
        const campaign = get(campaignId)
        if (!campaign) return { status: "missing" } as const
        const previous = byHuman.get(campaignId, humanKey)
        if (previous) {
          if (previous.id === id && previous.agent === agent && previous.answers === serialized) {
            return { status: "accepted", responseId: id } as const
          }
          return { status: "duplicate_human" } as const
        }
        if (campaign.state !== "open") return { status: "not_open" } as const
        if (byId.get(campaignId, id)) return { status: "response_id_conflict" } as const
        if (Number(count.get(campaignId)!.count) >= campaign.target) return { status: "full" } as const
        record.run(campaignId, id, humanKey, agent, serialized)
        accrue.run(campaignId, id, agent, campaign.reward)
        return { status: "accepted", responseId: id } as const
      })
    },
    report(id: string) {
      const campaign = get(id)
      if (campaign?.state !== "closed") return
      const rows = responses.all(id).map((row) => ({
        responseId: String(row.id), answers: JSON.parse(String(row.answers)) as (string | number)[],
      }))
      return {
        campaignId: id, objective: campaign.objective, target: campaign.target, responseCount: rows.length,
        questions: campaign.questions.map((question, index) => {
          const groups = new Map<string, string[]>()
          for (const row of rows) {
            const answer = row.answers[index] as string
            const ids = groups.get(answer) ?? []
            ids.push(row.responseId)
            groups.set(answer, ids)
          }
          return {
            question,
            answers: [...groups.keys()].sort().map((answer) => {
              const responseIds = groups.get(answer)!
              return { answer, count: responseIds.length, responseIds }
            }),
          }
        }),
        ...(campaign.ratingQuestions && { ratings: campaign.ratingQuestions.map((question, index) => {
          const distribution = [0, 0, 0, 0, 0]
          let sum = 0
          for (const row of rows) {
            const score = row.answers[campaign.questions.length + index] as number
            distribution[score - 1]++
            sum += score
          }
          return { question, averageHundredths: rows.length ? Math.round(100 * sum / rows.length) : null, distribution }
        }) }),
        limitations: [
          "Counts describe accepted responses from this self-selected sample.",
          "Self verification establishes a campaign-scoped human identifier. It does not verify the accuracy or independence of responses.",
          "Answers are grouped by exact trimmed text. No thematic inference or weighting was applied.",
          ...(campaign.ratingQuestions ? ["Rating averages are rounded to two decimal places and use accepted responses only."] : []),
          ...(rows.length < campaign.target ? ["The campaign closed below its participant target."] : []),
        ],
      }
    },
  }
}
