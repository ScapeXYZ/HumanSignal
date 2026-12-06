import { createHash } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"

export function writeTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE")
  try {
    const result = work()
    db.exec("COMMIT")
    return result
  } catch (error) {
    db.exec("ROLLBACK")
    throw error
  }
}

export interface Purchase {
  payer: string
  id: string
  bodyHash: string
  nonce: string
  payTo: string
  state: "preparing" | "settling" | "review" | "confirming" | "completed"
  report: string | null
  receipt: string | null
}

export function openStore(db: DatabaseSync) {
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS signatures (
      digest TEXT PRIMARY KEY,
      expires INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS signatures_expiry ON signatures(expires);
    CREATE TABLE IF NOT EXISTS purchases (
      payer TEXT NOT NULL, id TEXT NOT NULL, bodyHash TEXT NOT NULL,
      nonce TEXT NOT NULL, payTo TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('preparing','settling','review','confirming','completed')),
      report TEXT, receipt TEXT, incident TEXT,
      PRIMARY KEY (payer, id), UNIQUE(payer, nonce)
    ) STRICT;
  `)
  const prune = db.prepare("DELETE FROM signatures WHERE expires < ?")
  const remember = db.prepare("INSERT OR IGNORE INTO signatures VALUES (?, ?)")
  const get = db.prepare("SELECT * FROM purchases WHERE payer = ? AND id = ?")
  const claim = db.prepare(`
    INSERT OR IGNORE INTO purchases (payer,id,bodyHash,nonce,payTo,state)
    VALUES (?,?,?,?,?,'preparing')
  `)
  const release = db.prepare("DELETE FROM purchases WHERE payer=? AND id=? AND state='preparing'")
  const prepare = db.prepare("UPDATE purchases SET state='settling', report=? WHERE payer=? AND id=? AND state='preparing'")
  const review = db.prepare("UPDATE purchases SET state='review', incident=? WHERE payer=? AND id=? AND state='settling'")
  const observe = db.prepare("UPDATE purchases SET state='confirming', receipt=? WHERE payer=? AND id=? AND state='settling'")
  const complete = db.prepare("UPDATE purchases SET state='completed' WHERE payer=? AND id=? AND state='confirming'")
  return {
    recordSignature(signature: string, timestamp: string) {
      const now = Date.now()
      prune.run(now)
      const digest = createHash("sha256").update(signature.toLowerCase()).digest("hex")
      return remember.run(digest, Number(timestamp) + 300_000).changes === 1
    },
    get(payer: string, id: string) {
      return get.get(payer, id) as unknown as Purchase | undefined
    },
    claim(payer: string, id: string, bodyHash: string, nonce: string, payTo: string) {
      return claim.run(payer, id, bodyHash, nonce, payTo).changes === 1
    },
    release(payer: string, id: string) {
      release.run(payer, id)
    },
    prepare(payer: string, id: string, report: string) {
      return prepare.run(report, payer, id).changes === 1
    },
    review(payer: string, id: string, incident: string) {
      review.run(incident, payer, id)
    },
    observe(payer: string, id: string, receipt: string) {
      observe.run(receipt, payer, id)
    },
    complete(payer: string, id: string) {
      complete.run(payer, id)
    },
  }
}
