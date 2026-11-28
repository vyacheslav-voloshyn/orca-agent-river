import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync, watch } from 'node:fs'
import type { FSWatcher } from 'node:fs'
import { join } from 'node:path'
import type { SubagentMeta } from '../domain/types.ts'

const NL = 0x0a

function isMissing(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function readRange(fd: number, start: number, length: number): Buffer {
  const buf = Buffer.alloc(length)
  let got = 0
  while (got < length) {
    const n = readSync(fd, buf, got, length - got, start + got)
    if (n === 0) break
    got += n
  }
  return got < length ? buf.subarray(0, got) : buf
}

// Reads a growing JSONL file from where the previous read stopped. Splitting happens on bytes and
// only complete lines are decoded, so a multi-byte character cut between two appends survives.
export class JsonlTail {
  path: string
  offset = 0
  ino: number | null = null
  pending: Buffer = Buffer.alloc(0)
  // Set once the file vanished after a read: a reused inode number cannot prove it is the same file.
  lost = false

  constructor(path: string) {
    this.path = path
  }

  read(): { lines: string[]; reset: boolean; missing: boolean; bytesRead: number } {
    let fd: number
    try {
      fd = openSync(this.path, 'r')
    } catch (err) {
      if (!isMissing(err)) throw err
      if (this.ino !== null) this.lost = true
      return { lines: [], reset: false, missing: true, bytesRead: 0 }
    }
    try {
      const st = fstatSync(fd)
      let reset = false
      if (this.ino !== null && (this.lost || st.ino !== this.ino || st.size < this.offset)) {
        this.offset = 0
        this.pending = Buffer.alloc(0)
        reset = true
      }
      this.ino = st.ino
      this.lost = false
      if (st.size <= this.offset) return { lines: [], reset, missing: false, bytesRead: 0 }

      const chunk = readRange(fd, this.offset, st.size - this.offset)
      this.offset += chunk.length
      const buf = this.pending.length > 0 ? Buffer.concat([this.pending, chunk]) : chunk
      const lines: string[] = []
      let start = 0
      for (let i = buf.indexOf(NL); i !== -1; i = buf.indexOf(NL, start)) {
        if (i > start) lines.push(buf.toString('utf8', start, i))
        start = i + 1
      }
      // Copied so the held bytes do not pin the whole chunk in memory.
      this.pending = Buffer.from(buf.subarray(start))
      return { lines, reset, missing: false, bytesRead: chunk.length }
    } finally {
      closeSync(fd)
    }
  }
}

export type SubagentFile = { meta: SubagentMeta; path: string; metaMtimeMs: number | null } // metaMtimeMs: taken before the meta was read

const subagentsDir = (transcriptPath: string) => join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents')

const mtimeOf = (path: string): number | null => {
  try {
    return statSync(path).mtimeMs
  } catch {
    return null
  }
}

// Claude Code keeps a session's subagents in `<transcript without .jsonl>/subagents/`, one
// `agent-<id>.meta.json` plus `agent-<id>.jsonl` each; nested subagents (spawnDepth 2+) share the folder.
// A subagent in `known` is taken as it is, without reading its files.
export function listSubagents(transcriptPath: string, known: ReadonlyMap<string, SubagentFile> = new Map()): SubagentFile[] {
  const dir = subagentsDir(transcriptPath)
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (err) {
    if (isMissing(err)) return []
    throw err
  }
  const found: SubagentFile[] = []
  for (const name of names) {
    const m = /^agent-(.+)\.meta\.json$/.exec(name)
    if (!m) continue
    const seen = known.get(m[1])
    if (seen) {
      found.push(seen)
      continue
    }
    const metaMtimeMs = mtimeOf(join(dir, name))
    let raw: Record<string, unknown>
    try {
      raw = JSON.parse(readFileSync(join(dir, name), 'utf8'))
    } catch {
      continue // written but not complete yet, or removed meanwhile; the next scan picks it up
    }
    if (!raw || typeof raw !== 'object') continue
    const text = (v: unknown) => (typeof v === 'string' ? v : '')
    const path = join(dir, `agent-${m[1]}.jsonl`)
    found.push({
      meta: {
        agentId: m[1],
        agentType: text(raw.agentType),
        description: text(raw.description),
        toolUseId: text(raw.toolUseId),
        spawnDepth: typeof raw.spawnDepth === 'number' ? raw.spawnDepth : 1,
        finished: raw.finished === true,
        lastWriteAt: mtimeOf(path),
      },
      path,
      metaMtimeMs,
    })
  }
  return found
}

// Lists subagents every tick for a stat of the folder and of each finished subagent's meta while
// nothing changes. A finished subagent is not read again until its meta moves: Claude Code rewrites
// the meta in place, without `finished`, when a finished subagent is resumed. The folder is read
// again when its mtime moved or a subagent was running or resumed.
export class SubagentLister {
  cache = new Map<string, { mtimeMs: number; found: SubagentFile[] }>()

  list(transcriptPath: string): SubagentFile[] {
    const dir = subagentsDir(transcriptPath)
    const mtimeMs = mtimeOf(dir)
    if (mtimeMs === null) {
      this.cache.delete(dir)
      return []
    }
    const c = this.cache.get(dir)
    const settled = (c?.found ?? []).filter((f) => f.meta.finished && f.metaMtimeMs !== null && mtimeOf(join(dir, `agent-${f.meta.agentId}.meta.json`)) === f.metaMtimeMs)
    if (c && c.mtimeMs === mtimeMs && settled.length === c.found.length) return c.found
    const found = listSubagents(transcriptPath, new Map(settled.map((f) => [f.meta.agentId, f])))
    this.cache.set(dir, { mtimeMs, found })
    return found
  }
}

export function tailText(path: string, maxBytes: number): string {
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch (err) {
    if (isMissing(err)) return ''
    throw err
  }
  try {
    const size = fstatSync(fd).size
    const start = Math.max(0, size - maxBytes)
    // One byte earlier, so a window that begins exactly on a line start keeps that line.
    const from = start > 0 ? start - 1 : 0
    const buf = readRange(fd, from, size - from)
    const first = start > 0 ? buf.indexOf(NL) + 1 : 0
    const last = buf.lastIndexOf(NL)
    if (first === 0 && start > 0) return ''
    return last >= first ? buf.toString('utf8', first, last) : ''
  } finally {
    closeSync(fd)
  }
}

type FileState = { ino: number; size: number; mtimeMs: number } | null
type Watched = { watcher: FSWatcher | null; state: FileState }

function statOf(path: string): FileState {
  try {
    const st = statSync(path)
    return { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return null
  }
}

function sameState(a: FileState, b: FileState): boolean {
  return a === b || (!!a && !!b && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs)
}

// Reports a changed transcript through `onChange`. fs.watch gives the fast path; the stat tick
// catches what it misses (a file that did not exist yet, a rename over the path, platforms where
// fs.watch drops events) and re-attaches the watch. `set` records existing files without reporting
// them: the caller reads a path it has just added.
export class TranscriptWatcher {
  onChange: (path: string) => void
  files = new Map<string, Watched>()
  paused = false
  timer: ReturnType<typeof setInterval>

  constructor(opts: { onChange: (path: string) => void; statMs: number }) {
    this.onChange = opts.onChange
    this.timer = setInterval(() => this.tick(), opts.statMs)
    this.timer.unref()
  }

  set(paths: string[]): void {
    const keep = new Set(paths)
    for (const [path, w] of this.files) {
      if (keep.has(path)) continue
      w.watcher?.close()
      this.files.delete(path)
    }
    for (const path of keep) {
      if (this.files.has(path)) continue
      const w: Watched = { watcher: null, state: statOf(path) }
      this.files.set(path, w)
      this.attach(path, w)
    }
  }

  pause(): void {
    this.paused = true
    for (const w of this.files.values()) this.detach(w)
  }

  resume(): void {
    this.paused = false
    for (const [path, w] of this.files) this.attach(path, w)
  }

  mtime(path: string): number | null {
    return this.files.get(path)?.state?.mtimeMs ?? null
  }

  close(): void {
    clearInterval(this.timer)
    for (const w of this.files.values()) this.detach(w)
    this.files.clear()
  }

  attach(path: string, w: Watched): void {
    if (this.paused || w.watcher || !w.state) return
    try {
      const watcher = watch(path, { persistent: false }, (event) => {
        // After a rename the watch follows the old inode; drop it and let check re-attach.
        if (event === 'rename' && this.files.get(path) === w) this.detach(w)
        this.check(path)
      })
      watcher.on('error', () => {
        if (w.watcher === watcher) this.detach(w)
      })
      w.watcher = watcher
    } catch {
      // The file vanished between stat and watch; the stat tick retries.
    }
  }

  detach(w: Watched): void {
    w.watcher?.close()
    w.watcher = null
  }

  check(path: string): void {
    const w = this.files.get(path)
    if (!w) return
    const state = statOf(path)
    if (sameState(state, w.state)) return
    if (!state || (w.state && state.ino !== w.state.ino)) this.detach(w)
    w.state = state
    this.attach(path, w)
    this.onChange(path)
  }

  tick(): void {
    for (const path of [...this.files.keys()]) this.check(path)
  }
}
