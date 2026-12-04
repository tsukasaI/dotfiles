import type { EngineInterface, On } from 'claude-code'

// Not one /^---[\s\S]*?^model:/m over the whole file: that also matched a `model:` line in the
// body after the closing `---`, so an unpinned agent passed.
const FRONTMATTER = /^---\n([\s\S]*?)\n---(?:\n|$)/

async function hasModelFrontmatter($: EngineInterface, type: string): Promise<boolean> {
  const home = await $.env.get('HOME')
  if (!home || !/^[A-Za-z0-9_-]+$/.test(type)) return false
  try {
    const text = await $.fs.read(`${home}/.claude/agents/${type}.md`)
    if (typeof text !== 'string') return false
    const frontmatter = FRONTMATTER.exec(text)?.[1]
    return frontmatter !== undefined && /^model:\s*\S/m.test(frontmatter)
  } catch {
    return false
  }
}

export function registerRuleGuards(on: On): void {
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    if (e.model !== undefined || e.subagent_type === 'fork') return next(e)
    if (e.subagent_type !== undefined && (await hasModelFrontmatter($, e.subagent_type))) return next(e)
    return {
      deny:
        'dotfiles-mod: pass `model:` explicitly (default `sonnet`; escalate only per the ' +
        'global CLAUDE.md). Re-issue the same call with `model` set.',
    }
  })
}
