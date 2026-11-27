// Lucide 0.577.0 paths (the version Orca pins) on a 24px grid, copied from the mockup.
// Circles and rects are flattened to arcs so every icon is a list of `d` strings.
const circle = (cx, cy, r) => 'M' + (cx - r) + ' ' + cy + 'a' + r + ' ' + r + ' 0 1 0 ' + 2 * r + ' 0a' + r + ' ' + r + ' 0 1 0 -' + 2 * r + ' 0'

// Quick action icons, drawn at 14px. `fill` icons are filled, not stroked.
export const ACTION_ICONS = {
  chat: { d: 'M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z' },
  worktree: { d: 'm6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2' },
  output: { d: 'M7 11l2-2-2-2M11 13h4M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z' },
  // Square at Orca's stop size (size-2.5, filled) centred in the 14px slot.
  stop: { d: 'M7 5.57h10a1.43 1.43 0 0 1 1.43 1.43v10a1.43 1.43 0 0 1-1.43 1.43H7a1.43 1.43 0 0 1-1.43-1.43V7A1.43 1.43 0 0 1 7 5.57z', fill: true },
  retry: { d: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5' },
  merge: { d: circle(18, 18, 3) + circle(6, 6, 3) + 'M6 21V9a9 9 0 0 0 9 9' },
  diff: { d: circle(18, 18, 3) + circle(6, 6, 3) + 'M13 6h3a2 2 0 0 1 2 2v7M11 18H8a2 2 0 0 1-2-2V9' },
  idea: { d: 'M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5M9 18h6M10 22h4' },
  question: { d: 'M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01' },
  dot: { d: circle(12, 12, 6), fill: true },
}

// Orca's status icons, drawn at 12px. Working is the CSS `.spin` ring and Failed a filled dot, so
// neither has paths.
export const STATUS_ICONS = {
  needs: ['M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719', 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3', 'M12 17h.01'],
  quiet: ['M10.1 2.182a10 10 0 0 1 3.8 0', 'M13.9 21.818a10 10 0 0 1-3.8 0', 'M17.609 3.721a10 10 0 0 1 2.69 2.7', 'M2.182 13.9a10 10 0 0 1 0-3.8', 'M20.279 17.609a10 10 0 0 1-2.7 2.69', 'M21.818 10.1a10 10 0 0 1 0 3.8', 'M3.721 6.391a10 10 0 0 1 2.7-2.69', 'M6.391 20.279a10 10 0 0 1-2.69-2.7'],
  blocked: ['M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2'],
  done: [circle(12, 12, 10), 'm9 12 2 2 4-4'],
}

export const CHEVRON_DOWN = ['m6 9 6 6 6-6']
export const COLLAPSE = ['m7 20 5-5 5 5', 'm7 4 5 5 5-5']
