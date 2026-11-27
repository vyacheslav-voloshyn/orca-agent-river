const MAX = 80

function clip(s: string): string {
  const line = firstLine(s)
  return line.length > MAX ? line.slice(0, MAX - 1) + '…' : line
}

function firstLine(s: string): string {
  for (const line of s.split('\n')) {
    const t = line.trim()
    if (t) return t
  }
  return ''
}

function field(input: unknown, key: string): string | null {
  if (!input || typeof input !== 'object') return null
  const v = (input as Record<string, unknown>)[key]
  return typeof v === 'string' && v.trim() ? v : null
}

function relative(path: string, cwd: string | null): string {
  if (!cwd) return path
  const base = cwd.endsWith('/') ? cwd : cwd + '/'
  return path.startsWith(base) ? path.slice(base.length) : path
}

function host(url: string): string {
  try {
    return new URL(url).hostname || url
  } catch {
    return url
  }
}

function firstQuestion(input: unknown): string | null {
  const qs = input && typeof input === 'object' ? (input as { questions?: unknown }).questions : null
  return Array.isArray(qs) && qs.length > 0 ? field(qs[0], 'question') : null
}

function describe(name: string, input: unknown, cwd: string | null): string | null {
  const path = field(input, 'file_path') ?? field(input, 'notebook_path')
  switch (name) {
    case 'Read': return path && `Reading ${relative(path, cwd)}`
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit': return path && `Editing ${relative(path, cwd)}`
    case 'Write': return path && `Writing ${relative(path, cwd)}`
    case 'Bash': {
      const cmd = field(input, 'command')
      return cmd && `Running ${firstLine(cmd)}`
    }
    case 'Grep': {
      const p = field(input, 'pattern')
      return p && `Searching for ${p}`
    }
    case 'Glob': {
      const p = field(input, 'pattern')
      return p && `Finding ${p}`
    }
    case 'Agent':
    case 'Task': {
      const d = field(input, 'description')
      return d && `Running subagent ${d}`
    }
    case 'WebFetch': {
      const url = field(input, 'url')
      return url && `Fetching ${host(url)}`
    }
    case 'WebSearch': {
      const q = field(input, 'query')
      return q && `Searching the web for ${q}`
    }
    case 'AskUserQuestion': return firstQuestion(input)
  }
  if (name.startsWith('mcp__')) {
    const [server, ...tool] = name.slice('mcp__'.length).split('__')
    if (server && tool.length > 0) return `Calling ${server} ${tool.join('__')}`
  }
  return null
}

export function stepText(call: { name: string; input: unknown }, cwd: string | null): string {
  return clip(describe(call.name, call.input, cwd) ?? `Using ${call.name}`)
}

export function textStep(text: string): string {
  return clip(text)
}
