// Orca stores `YYYY-MM-DD HH:MM:SS` in UTC with no zone marker; Date.parse would read that as local time.
export function toMs(s: string | null): number | null {
  if (!s) return null
  const ms = Date.parse(s.includes('T') ? s : s.replace(' ', 'T') + 'Z')
  return Number.isNaN(ms) ? null : ms
}
