import { atom, read } from 'claude-code'
import type { On } from 'claude-code'

// Declared again, not imported from review-state.ts: the hooks loader rejects
// a read() whose atom is not made by atom() in this file.
const prs = atom({ plugin: 'dotfiles-mod', key: 'prs' } as const, [])

const REVIEW_LABEL = {
  none: 'not reviewed',
  running: 'review running',
  blocking: 'critical/high finding',
  clear: 'no critical/high',
} as const

const SHGUARD_DENY =
  /rule `[^`]+` hit \(item |\(ask_outcome = deny\)|shguard cannot load its config or catalog|shguard: internal error/
const RULE = /rule `([^`]+)` hit/
const FIND = /^\s*find(?:\s|$)/

const NOTE =
  'dotfiles-mod: do not route around the block with an equivalent shell command (`unlink` for ' +
  '`rm`, piping around it). If a dedicated tool (Read, Grep, Glob, Edit, Write) does the job, use ' +
  'it; otherwise stop and let the user run it. When you stop, repeat the blocked command verbatim ' +
  'in a fenced bash code block in your reply: the user copies it from there with /copy.'

const FIND_NOTE =
  'dotfiles-mod: shguard refuses find because it cannot check its options, not because this ' +
  'search is unsafe. Retry right away with fd on a path relative to the cwd (no -x), or the Glob tool.'

export function parseShguardDeny(text: string | undefined): { rule: string } | undefined {
  if (text === undefined || !SHGUARD_DENY.test(text)) return undefined
  return { rule: RULE.exec(text)?.[1] ?? '' }
}

export function registerDenyNote(on: On): void {
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.isError !== true) return ran
    const hit = parseShguardDeny(ran.text)
    if (hit === undefined) return ran
    const note = FIND.test(e.command) ? FIND_NOTE : NOTE
    return { ...ran, context: [...(ran.context ?? []), note] }
  })
}

export function registerBand(on: On): void {
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const reviews = await read($, prs)
    if (e.props.hasSurvey || reviews.length === 0) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {reviews.map(p => (
          <Text key={p.url} color={p.review === 'blocking' ? 'error' : p.review === 'clear' ? 'success' : 'warning'}>
            PR #{p.number}: {REVIEW_LABEL[p.review]}
            {p.reviewer ? ` (reviewer ${p.reviewer})` : ''}
          </Text>
        ))}
      </Box>
    )
  })
}
