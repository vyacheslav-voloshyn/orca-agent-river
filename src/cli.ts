import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

// On Linux `orca` is the GNOME screen reader. These are where distributions install it; the Orca
// shim is also named `orca`, so the guard is by full path, not by file name.
const SCREEN_READER = new Set(['/usr/bin/orca', '/bin/orca', '/usr/local/bin/orca', '/usr/sbin/orca'])

// A relative path would resolve against whatever directory the worker runs in.
function refused(path: string, platform: string = process.platform): boolean {
  return !isAbsolute(path) || (platform !== 'darwin' && SCREEN_READER.has(path))
}

// The plugin worker gets a minimal environment (no ORCA_* and no XDG_CONFIG_HOME, PATH without
// orca-ide), so the known install locations come first and PATH last.
export function cliCandidates(
  env: Record<string, string | undefined>,
  home: string,
  platform: string = process.platform
): string[] {
  const out: string[] = []
  const override = env.ORCA_CLI_COMMAND
  if (override && isAbsolute(override)) out.push(override)
  if (platform === 'darwin') {
    out.push(
      '/Applications/Orca.app/Contents/Resources/bin/orca',
      join(home, 'Applications/Orca.app/Contents/Resources/bin/orca'),
      join(home, 'Library', 'Application Support', 'orca', 'cli', 'bin', 'orca'),
      '/usr/local/bin/orca'
    )
    return out
  }
  const config = env.XDG_CONFIG_HOME || join(home, '.config')
  out.push(
    join(config, 'orca', 'linux-orca-cli-shim', 'orca'),
    '/opt/stably-orca/resources/bin/orca-ide',
    join(config, 'orca', 'cli', 'bin', 'orca')
  )
  for (const dir of String(env.PATH ?? '').split(delimiter)) {
    if (isAbsolute(dir)) out.push(join(dir, 'orca-ide'))
  }
  return out.filter((p) => !refused(p, platform))
}

export function findCli(
  override: string,
  exists: (p: string) => boolean = existsSync,
  candidates: string[] = cliCandidates(process.env, homedir())
): string | null {
  if (override && !refused(override) && exists(override)) return override
  return candidates.find((p) => !refused(p) && exists(p)) ?? null
}

// The CLI answers `{ ok, result }` or `{ ok: false, error: { code, message } }` on stdout with --json.
export function runCli(cli: string, args: string[], timeoutMs = 8000): Promise<any> {
  return new Promise((resolve, reject) => {
    execFile(cli, [...args, '--json'], { timeout: timeoutMs, maxBuffer: 8 << 20 }, (err, stdout) => {
      let parsed: any = null
      try {
        parsed = JSON.parse(String(stdout))
      } catch {}
      if (parsed?.ok) return resolve(parsed.result)
      if (parsed?.error) {
        const { code, message } = parsed.error
        return reject(new Error(code && message ? `${code}: ${message}` : (message ?? code ?? 'orca CLI failed')))
      }
      if (err && (err.killed || err.signal)) {
        return reject(new Error(`orca CLI timed out after ${Math.round(timeoutMs / 1000)}s`))
      }
      reject(new Error(err ? err.message : 'orca CLI returned no JSON'))
    })
  })
}
