import type { EngineInterface, On } from 'claude-code'

// Values safe to splice into a command unquoted or inside double quotes.
const SAFE_VALUE = /^[A-Za-z0-9/._-]+$/
const VAR = /^\$(?:\{(TMPDIR|HOME)\}|(TMPDIR|HOME)(?![A-Za-z0-9_]))/
// The name as a bare word, not a `$HOME` / `${HOME}` reference: `HOME=`,
// `for HOME in`, `read TMPDIR`, `printf -v HOME` and the like all assign it.
const BARE_VAR = /(?<![$A-Za-z0-9_{])(?:TMPDIR|HOME)(?![A-Za-z0-9_])/

export type CanonVars = { TMPDIR?: string; HOME?: string }

/**
 * Replaces `$TMPDIR`/`$HOME` (and `${...}`) with literal paths so shguard can
 * check the real target instead of denying an unresolved variable. Returns
 * the command unchanged when the rewrite might not preserve meaning: a
 * heredoc (its body quotes differently), `$(` or a backquote (quoting restarts
 * inside, which this linear scan doesn't model), HOME or TMPDIR as a bare word
 * (any assignment form names it so; a later `$HOME` would no longer mean the
 * value resolved here), or an unsafe value.
 */
export function canonicalize(command: string, vars: CanonVars): string {
  if (command.includes('<<') || command.includes('$(') || command.includes('`')) return command
  if (BARE_VAR.test(command)) return command
  for (const value of Object.values(vars)) {
    if (value !== undefined && !SAFE_VALUE.test(value)) return command
  }

  let out = ''
  let quote: "'" | '"' | null = null
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (c === '\\' && quote !== "'") {
      out += command.slice(i, i + 2)
      i++
      continue
    }
    if (quote === null && (c === "'" || c === '"')) quote = c
    else if (quote === c) quote = null
    if (c === '$' && quote !== "'") {
      const m = VAR.exec(command.slice(i))
      const name = (m?.[1] ?? m?.[2]) as keyof CanonVars | undefined
      const value = name === undefined ? undefined : vars[name]
      if (m && value !== undefined) {
        out += value
        i += m[0].length - 1
        continue
      }
    }
    out += c
  }
  return out
}

let cachedVars: CanonVars | undefined

// The Bash sandbox's TMPDIR, not this process's: the sandboxed command runs
// with /private/tmp/claude-<uid>, so the host's /var/folders/... value would
// name a different directory. Cached only once both resolved, so a transient
// failure is retried on the next call instead of kept for the session.
async function resolveVars($: EngineInterface): Promise<CanonVars> {
  if (cachedVars !== undefined) return cachedVars
  const found: CanonVars = {}
  const home = await $.env.get('HOME')
  if (home) found.HOME = home
  try {
    const { exitCode, stdout } = await $.process.run(['id', '-u'], { timeoutMs: 5000 })
    const tmp = `/private/tmp/claude-${stdout.trim()}`
    if (exitCode === 0 && (await $.fs.exists(tmp))) found.TMPDIR = tmp
  } catch {
    // No TMPDIR rewrite this time; $TMPDIR stays unresolved and shguard refuses it.
  }
  if (found.HOME !== undefined && found.TMPDIR !== undefined) cachedVars = found
  return found
}

export function registerShellCanon(on: On): void {
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const command = canonicalize(e.command, await resolveVars($))
    return next(command === e.command ? e : { ...e, command })
  })
}
