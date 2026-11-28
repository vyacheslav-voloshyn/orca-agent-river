// Status words and colours per StatusKey, in chip order. Colour carries status only.
export const STATUS = {
  needs: { word: 'Needs you', color: 'var(--ar-needs)' },
  working: { word: 'Working', color: 'var(--ar-working)' },
  quiet: { word: 'Quiet', color: 'var(--ar-quiet)' },
  blocked: { word: 'Blocked', color: 'var(--ar-blocked)' },
  done: { word: 'Done', color: 'var(--ar-done)' },
  failed: { word: 'Failed', color: 'var(--ar-failed)' },
}

// Takes a raw token count (as in the snapshot): 22000 -> 22.0k, 402000 -> 402k, 1073000 -> 1.07M.
export function fmtK(tokens) {
  const k = tokens / 1000
  if (k >= 1000) return (k / 1000).toFixed(2) + 'M'
  return (k >= 100 ? k.toFixed(0) : k.toFixed(1)) + 'k'
}

// Takes a duration in ms: 2280000 -> 38:00, past an hour 1:02:05.
export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? h + ':' + String(m).padStart(2, '0') + ':' + ss : m + ':' + ss
}

// Rate is already in k tokens per minute.
export function fmtRate(kPerMin) {
  return kPerMin.toFixed(1) + 'k'
}

export function fmtUsd(usd) {
  return '$' + usd.toFixed(2)
}
