// Orca stores `YYYY-MM-DD HH:MM:SS` in UTC with no zone marker; Date.parse would read that as local time.
export function toMs(s: string | null): number | null {
  if (!s) return null
  const ms = Date.parse(s.includes('T') ? s : s.replace(' ', 'T') + 'Z')
  return Number.isNaN(ms) ? null : ms
}

// How long after its newest transcript write a run, or a subagent whose meta never says finished,
// still counts as live.
export const ACTIVITY_WINDOW_MS = 60 * 60_000
