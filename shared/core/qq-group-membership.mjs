// QQ membership is not the operator's whitelist. Never remove a binding, its
// unread messages or its memory because the bot was removed from a group.
const id = value => {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return ''
  return /^[1-9]\d{0,18}$/.test(String(value)) ? String(value) : ''
}

export function createGroupMembership({identity,groups,list,changed,load,save,fault = () => {}}) {
  const previous = load?.()
  const accounts = new Map()
  const parse = values => new Set(Array.isArray(values) ? values.map(id).filter(Boolean) : [])
  if (previous?.version === 1 && Array.isArray(previous.accounts)) {
    for (const record of previous.accounts) if (id(record?.account))
      accounts.set(id(record.account), {known:parse(record.joined),absent:parse(record.departed),
        release:parse(record.release ?? record.departed)})
  }
  let account = '', known = new Set(), absent = new Set(), accountVersion = 0
  const pending = new Map(), generation = new Map()
  let changeId = 0, checking = false, dirty = false, lastEpoch
  const selected = () => parse(groups())
  const current = () => {
    const live = identity()
    if (!id(live?.account)) return null
    if (account !== String(live.account)) {
      account = String(live.account)
      if (!accounts.has(account)) accounts.set(account, {known:new Set(),absent:new Set(),release:new Set()})
      known = accounts.get(account).known
      absent = accounts.get(account).absent
      generation.clear()
      pending.clear()
      accountVersion++
    }
    if (lastEpoch !== live.epoch) {
      lastEpoch = live.epoch
      pending.clear()
    }
    return live
  }
  const persist = () => {
    if (!dirty) return
    try {
      save?.({version:1,accounts:Array.from(accounts, ([account, state]) =>
        ({account,joined:[...state.known],departed:[...state.absent],release:[...state.release]}))})
      dirty = false
    } catch { fault('GROUP_STATE_WRITE') }
  }
  const set = (group, missing) => {
    pending.delete(group)
    const before = absent.has(group)
    if (missing) known.delete(group)
    else if (!known.has(group)) { known.add(group); dirty = true }
    if (before === missing) return
    if (missing) {
      absent.add(group)
      // Record the edge, not just the final membership. A synchronous rejoin
      // can arrive before the resident has had a single turn to retire a seat.
      accounts.get(account).release.add(group)
    } else absent.delete(group)
    dirty = true
    const key = 'group:' + group
    generation.set(key, (generation.get(key) ?? 0) + 1)
    // Revoke old guards before calling the bridge, even on a rapid rejoin.
    try { changed(key, missing) } catch { fault('GROUP_REFRESH') }
  }
  function notice(event) {
    const live = current(), group = id(event?.group_id)
    if (!live || id(event?.self_id) !== account || !group || !selected().has(group)) return
    const down = event.notice_type === 'group_decrease'
    const up = event.notice_type === 'group_increase'
    const kickMe = down && event.sub_type === 'kick_me'
    if (id(event.user_id) !== account && !(kickMe && event.user_id == null)) return
    if (!(kickMe || (down && ['kick','leave'].includes(event.sub_type)) ||
        (up && ['approve','invite'].includes(event.sub_type)))) return
    changeId++
    set(group, down)
    persist()
  }
  async function refresh() {
    if (checking) return
    const live = current(), wanted = selected(), stamp = changeId
    if (!live || !wanted.size) { pending.clear(); return }
    checking = true
    try {
      const rows = await list()
      const now = current()
      if (!now || now.epoch !== live.epoch || id(now.account) !== id(live.account) || stamp !== changeId) {
        pending.clear()
        return
      }
      if (!Array.isArray(rows) || rows.some(row => !id(row?.group_id))) {
        pending.clear()
        return
      }
      const seen = new Set(rows.map(row => id(row.group_id)))
      const still = selected()
      for (const group of pending.keys()) if (!still.has(group)) pending.delete(group)
      for (const group of wanted) {
        if (!still.has(group)) continue
        const missing = !seen.has(group)
        // Never infer removal from an unobserved group. Two independent
        // authenticated snapshots must agree before changing confirmed state.
        if (missing && !known.has(group)) { pending.delete(group); continue }
        if (absent.has(group) !== missing && pending.get(group) !== missing) {
          pending.set(group, missing)
          continue
        }
        set(group, missing)
      }
      persist()
    } catch { pending.clear(); fault('GROUP_LIST') }
    finally { checking = false }
  }
  function needsRelease(key, bot) {
    return !!key?.startsWith('group:') && accounts.get(id(bot))?.release.has(key.slice(6)) === true
  }
  function confirmRelease(key, bot) {
    if (!needsRelease(key, bot)) return
    accounts.get(id(bot)).release.delete(key.slice(6))
    dirty = true
    persist()
  }
  const blocked = (key, bot) => {
    if (!key?.startsWith('group:')) return false
    current()
    return (bot == null ? absent : accounts.get(id(bot))?.absent)?.has(key.slice(6)) === true
  }
  const guard = key => {
    if (!key?.startsWith('group:')) return () => true
    const denied = blocked(key), owner = accountVersion, version = generation.get(key)
    return () => !denied && !blocked(key) && owner === accountVersion && version === generation.get(key)
  }
  return Object.freeze({blocked,guard,notice,refresh,needsRelease,confirmRelease})
}
