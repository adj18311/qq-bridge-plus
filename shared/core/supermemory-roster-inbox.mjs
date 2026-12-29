// The old and replacement residents cannot both write a conversation's inbox.
// Keep just enough of an arrival to hand it to the next verified writer. The
// file is scoped to the bot. Neither OneBot attachments nor credentials belong here.
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

function check(value) {
  if (!value) throw Error('SUPERMEMORY_INVALID_ROSTER_INBOX')
}

function checkedRow(bot, key, sender, raw, id, uid, facts, at) {
  check(/^(?:group|private):[1-9]\d*$/.test(key) && typeof key === 'string')
  const user = uid == null ? null : String(uid)
  check(user == null || (/^[1-9]\d*$/.test(user) && Number.isSafeInteger(Number(user))))
  check(!key.startsWith('private:') || key === 'private:' + user)
  check(typeof raw === 'string' && Number.isSafeInteger(at) && at > 0 && at <= 8640000000000000)
  const mid = String(id ?? '')
  check(mid.trim() && !mid.startsWith('@') && mid.length <= 256 && !/[\r\n]/.test(mid))
  const directed = Array.isArray(facts?.message) && facts.message.some(
    item => item?.type === 'at' && String(item.data?.qq) === bot)
  const hints = facts?.sub_type === 'poke'
    ? { sub_type: 'poke', target_id: String(facts.target_id) === bot ? bot : null }
    : { quoteTargetIsSelf: facts?.quoteTargetIsSelf === true,
        message: directed ? [{type:'at', data:{qq:bot}}] : [] }
  return [key, String(sender ?? ''), raw, mid, user, hints, at]
}

export function createRosterInbox(bot, store) {
  const file = store?.file(bot)
  let rows = []
  const seen = new Set()
  const identity = row => row[0] + ':' + row[3]
  if (store) {
    let data
    try { data = readFileSync(file, 'utf8') }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    if (data != null) {
      const saved = JSON.parse(data)
      check(saved?.version === 1 && saved.bot === bot && Array.isArray(saved.rows) && saved.rows.length <= 4096)
      for (const row of saved.rows) {
        check(Array.isArray(row) && row.length === 7)
        const clean = checkedRow(bot, ...row)
        check(!seen.has(identity(clean)))
        rows.push(clean)
        seen.add(identity(clean))
      }
    }
  }
  function replace(next) {
    store?.write(file, {version:1, bot, rows:next})
    rows = next
    seen.clear()
    for (const row of rows) seen.add(identity(row))
  }
  return {
    capture(key, sender, raw, id, uid, facts, at = Date.now()) {
      // Stable across a crash between durable ingest and clearing the journal.
      const mid = String(id ?? '').trim() ? id : 'roster-' + randomUUID()
      const row = checkedRow(bot, key, sender, raw, mid, uid, facts, at)
      if (seen.has(identity(row))) return
      if (rows.length >= 4096) throw Error('SUPERMEMORY_TRANSITION_FULL')
      replace([...rows, row])
    },
    retain(target) {
      const kept = rows.filter(([key]) => target.owns(key))
      if (kept.length !== rows.length) replace(kept)
    },
    replay(target, allowed) {
      if (!rows.length) return
      for (const row of rows) {
        const [key,,,id,uid,,at] = row
        if (!target.owns(key) || store?.ignored(key, id, uid, at)) continue
        if (!allowed(key)) throw Error('SUPERMEMORY_RELOADING')
        target.capture(...row)
      }
      // A second interruption leaves the same IDs for the resident's dedup index.
      replace([])
    }
  }
}
