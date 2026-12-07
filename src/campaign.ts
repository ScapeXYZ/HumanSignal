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
  return { objective: goal, questions: prompts, target, reward, budget }
}

export function parseAnswers(value: unknown, count: number): string[] | undefined {
  if (!Array.isArray(value) || value.length !== count) return
  const answers = value.map((answer) => boundedText(answer, 1000))
  if (answers.every((answer): answer is string => answer !== undefined)) return answers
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
    return row && { ...row, questions: JSON.parse(row.questions) as string[] }
  }

  return {
    get,
    overview: (owner?: CampaignOwner) => owner ? ownerOverview.all(owner.wallet, owner.agentId) : overview.all(),
    owns: (id: string, owner: CampaignOwner) => Boolean(owns.get(id, owner.wallet, owner.agentId)),
    create(input: CampaignInput, owner?: CampaignOwner) {
      const id = randomUUID()
      const save = () => insert.run(id, input.objective, JSON.stringify(input.questions), input.target, input.reward, input.budget)
      if (owner) writeTransaction(db, () => {
        save()
        addOwner.run(id, owner.wallet, owner.agentId)
      })
      else save()
      return id
    },
    transition(id: string, to: "closed") {
      return writeTransaction(db, () => {
        const changed = change.run(to, id, "open").changes === 1
        if (changed) activateRewards.run(id)
        return changed
      })
    },
    submit(campaignId: string, nullifier: string, agent: string, id: string, answers: string[]) {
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
        responseId: String(row.id), answers: JSON.parse(String(row.answers)) as string[],
      }))
      return {
        campaignId: id, objective: campaign.objective, target: campaign.target, responseCount: rows.length,
        questions: campaign.questions.map((question, index) => {
          const groups = new Map<string, string[]>()
          for (const row of rows) {
            const answer = row.answers[index]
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
        limitations: [
          "Counts describe accepted responses from this self-selected sample.",
          "Self verification establishes a campaign-scoped human identifier. It does not verify the accuracy or independence of responses.",
          "Answers are grouped by exact trimmed text. No thematic inference or weighting was applied.",
          ...(rows.length < campaign.target ? ["The campaign closed below its participant target."] : []),
        ],
      }
    },
  }
}
