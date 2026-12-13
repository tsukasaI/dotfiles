import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { isShguardDeny } from './blocked-band'

const SURFACES = ['terminal', 'desktop'] as const
const BAND = { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 80 }

function stubEngine(on: On): void {
  mock.env(on, { HOME: '/Users/me' })
  on('process.run', () => ({
    value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine band</Text>
  })
}

test('isShguardDeny recognizes shguard wording only', async () => {
  expect(isShguardDeny('rule `dotfiles-file-rm` hit (item 0, link 0, cmd 0)')).toBe(true)
  expect(isShguardDeny('rule `git-push-delete-refspec` hit (item 0, link 0, cmd 0) (ask_outcome = deny)')).toBe(true)
  expect(
    isShguardDeny('no catalog row matches the command (item 0, link 0, cmd 0, word 0) (ask_outcome = deny)'),
  ).toBe(true)
  expect(isShguardDeny('shguard cannot load its config or catalog: /x/config.toml: invalid TOML or schema')).toBe(true)
  expect(isShguardDeny('shguard: internal error')).toBe(true)
  expect(isShguardDeny('matches blocklist rule "dotfiles-file-rm": rm deletes')).toBe(false)
  expect(isShguardDeny('Exit code 1\nls: no such file')).toBe(false)
  expect(isShguardDeny(undefined)).toBe(false)
})

test('a shguard deny tells the model to stop and hand the command over in the hand-off format', async ($, on) => {
  stubEngine(on)
  on('classic.PreToolUse', () => ({ deny: 'rule `dotfiles-file-rm` hit (item 0, link 0, cmd 0)' }))
  const ran = await $.tool.call({ tool: 'Bash', command: 'rm -rf build' })
  expect(ran.isError).toBe(true)
  expect(ran.context?.some(c => c.includes('do not route around'))).toBe(true)
  expect(ran.context?.some(c => c.includes('/copy'))).toBe(true)
  expect(ran.context?.some(c => c.includes('`! `'))).toBe(true)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'dotfiles-mod', surface, component: 'AbovePrompt', props: BAND })
    expect(await ui.find({ type: 'Text', text: 'engine band' })).toBeDefined()
    await ui.unmount()
  }
})

test('a find deny points at the Glob tool', async ($, on) => {
  stubEngine(on)
  on('classic.PreToolUse', () => ({
    deny: 'no catalog row matches the command (item 0, link 0, cmd 0, word 0) (ask_outcome = deny)',
  }))
  const ran = await $.tool.call({ tool: 'Bash', command: 'find . -name x' })
  expect(ran.isError).toBe(true)
  expect(ran.context?.some(c => c.includes('Retry right away'))).toBe(true)
  expect(ran.context?.some(c => c.includes('do not route around'))).toBe(false)
})

test('an ordinary tool error gets no note', async ($, on) => {
  stubEngine(on)
  on('tool.call', () => ({ isError: true, result: 'Exit code 1', text: 'Exit code 1' }))
  const ran = await $.tool.call({ tool: 'Bash', command: 'false' })
  expect(ran.context).toBeUndefined()
})
