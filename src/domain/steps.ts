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

// The argument a step shows for a tool call: a path relative to cwd, a command's first line, a
// pattern, a subagent's description, a URL's host, a query or the first question.
function argOf(name: string, input: unknown, cwd: string | null): string | null {
  const path = field(input, 'file_path') ?? field(input, 'notebook_path')
  switch (name) {
    case 'Read':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
    case 'Write': return path && relative(path, cwd)
    case 'Bash': {
      const cmd = field(input, 'command')
      return cmd && firstLine(cmd)
    }
    case 'Grep':
    case 'Glob': return field(input, 'pattern')
    case 'Agent':
    case 'Task': return field(input, 'description')
    case 'WebFetch': {
      const url = field(input, 'url')
      return url && host(url)
    }
    case 'WebSearch': return field(input, 'query')
    case 'AskUserQuestion': return firstQuestion(input)
  }
  return null
}

const VERB: Record<string, string> = {
  Read: 'Reading', Edit: 'Editing', MultiEdit: 'Editing', NotebookEdit: 'Editing', Write: 'Writing',
  Bash: 'Running', Grep: 'Searching for', Glob: 'Finding', Agent: 'Running subagent', Task: 'Running subagent',
  WebFetch: 'Fetching', WebSearch: 'Searching the web for'
}

// `mcp__github__get_pr` -> `github get_pr`.
function mcpName(name: string): string | null {
  if (!name.startsWith('mcp__')) return null
  const [server, ...tool] = name.slice('mcp__'.length).split('__')
  return server && tool.length > 0 ? `${server} ${tool.join('__')}` : null
}

function describe(name: string, input: unknown, cwd: string | null): string | null {
  const arg = argOf(name, input, cwd)
  if (name === 'AskUserQuestion') return arg
  if (Object.hasOwn(VERB, name)) return arg && `${VERB[name]} ${arg}`
  const mcp = mcpName(name)
  return mcp && `Calling ${mcp}`
}

export function stepText(call: { name: string; input: unknown }, cwd: string | null): string {
  return clip(describe(call.name, call.input, cwd) ?? `Using ${call.name}`)
}

export function textStep(text: string): string {
  return clip(text)
}

// A tool call as the dock lists it: the tool's name and its argument, `Bash pnpm test`, `Edit src/a.ts`.
export function callStep(call: { name: string; input: unknown }, cwd: string | null): string {
  const arg = argOf(call.name, call.input, cwd)
  const name = mcpName(call.name) ?? call.name
  return clip(arg ? `${name} ${arg}` : name)
}
