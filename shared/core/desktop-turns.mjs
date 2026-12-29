// Per-Desktop-session cursor. Persist neither access tokens nor message bodies.
// The HTTP agent token identifies a seat, not a turn. Use short-lived guards
// to stop in-flight operations independently from the durable seat binding.
const number = value => {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value)
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

export function createDesktopTurns() {
  const seats = new Map()
  const slot = id => {
    if (!seats.has(id)) seats.set(id, { turn: null, open: false, start: null, last: null, epoch: 0 })
    return seats.get(id)
  }
  function capture(id) {
    if (!id) return undefined
    const state = slot(id), epoch = state.epoch
    return () => seats.get(id) === state && state.epoch === epoch
  }
  function admit(id, event) {
    const type = event?.type
    if (!id || typeof type !== 'string') return false
    const state = slot(id)
    const turn = number(event.data?.turn), seq = number(event.seq)
    const start = type === 'turn/start', end = type === 'turn/end'
    if (turn !== null && state.turn !== null && turn < state.turn) return false
    // A terminal frame may arrive after a disconnect. It may close a known
    // open turn, including a newer terminal that supersedes that open turn.
    // An orphan terminal with no known open turn must not release a fresh wait.
    const terminalMatched = end && state.open && (turn === state.turn || turn > state.turn)
    if (start || end) {
      if (turn === null && (!event.data || state.turn !== null)) return false
      if (seq !== null && state.last !== null && seq <= state.last) return false
      if (turn !== null && turn === state.turn && (start || !state.open)) return false
      const previous = state.open && turn !== state.turn ? state.turn : null
      if (state.open || end || state.turn !== null) state.epoch++
      state.turn = turn
      state.open = start
      state.start = start ? seq : null
      if (seq !== null) state.last = seq
      return { previous, ...(end ? { terminalMatched: terminalMatched === true } : {}) }
    }
    if (turn !== null && turn === state.turn && /^(assistant\/message|tool\/(call|result))$/.test(type)) {
      if (!state.open || (seq !== null && state.last !== null && seq <= state.last)) return false
      if (seq !== null) state.last = seq
    }
    return {}
  }
  function snapshot(id, records) {
    if (!id || !Array.isArray(records)) return null
    const current = slot(id)
    let latest = null, missed = null
    for (const row of records) {
      const e = row?.type === 'event' ? row.event : row
      if (!e || (e.type !== 'turn/start' && e.type !== 'turn/end')) continue
      const turn = number(e.data?.turn), seq = number(e.seq)
      if (turn === null || (current.turn !== null && turn < current.turn)) continue
      const open = e.type === 'turn/start'
      if (!open && current.open && turn === current.turn && seq !== null
          && (current.last === null || seq > current.last)) missed = e
      if (latest && (turn < latest.turn || turn === latest.turn && (!latest.open || open))) continue
      if (latest && seq !== null && latest.seq !== null && seq <= latest.seq) continue
      latest = { turn, seq, open, start: open ? e : null }
    }
    if (!latest) return null
    const same = current.turn === latest.turn
    // A snapshot is history. It can close a known open turn, never reopen a
    // completed one or submit an old answer, even when the tail is truncated.
    if (same && !current.open) return null
    if (same && current.open && !latest.open && !missed) return null
    if (!same && current.last !== null && latest.seq !== null && latest.seq <= current.last) return null
    if (same && latest.open && current.start !== null && current.start !== latest.seq) return null
    const previous = current.open && !same && !missed ? current.turn : null
    if (current.open && (!same || !latest.open)) current.epoch++
    current.turn = latest.turn
    current.open = latest.open
    current.start = latest.open ? latest.seq : null
    if (latest.seq !== null) current.last = Math.max(current.last ?? -1, latest.seq)
    return { ...latest, missed, previous, resumed: same && latest.open }
  }
  return Object.freeze({
    capture, admit, snapshot,
    disconnect(id) {
      if (id) { const s = seats.get(id); if (s) s.epoch++ }
      else for (const s of seats.values()) s.epoch++
    },
    forget: id => seats.delete(id),
    clear: () => seats.clear()
  })
}
