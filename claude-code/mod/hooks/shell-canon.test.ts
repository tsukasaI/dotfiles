import { expect, mock, test } from 'claude-code/testing'

import { canonicalize } from './shell-canon'

const VARS = { TMPDIR: '/private/tmp/claude-501', HOME: '/Users/me' }

test('rewrites unquoted and double-quoted variables', async () => {
  const cases: [string, string][] = [
    ['ls $TMPDIR/x', 'ls /private/tmp/claude-501/x'],
    ['cat "${TMPDIR}/a b"', 'cat "/private/tmp/claude-501/a b"'],
    ['cd $HOME && ls', 'cd /Users/me && ls'],
    ['gh pr create --body-file $TMPDIR/body.md', 'gh pr create --body-file /private/tmp/claude-501/body.md'],
    ['MYHOME=1 ls $HOME', 'MYHOME=1 ls /Users/me'],
  ]
  for (const [input, want] of cases) expect(canonicalize(input, VARS)).toBe(want)
})

test('leaves the command alone where the rewrite could change meaning', async () => {
  const unchanged = [
    "echo '$HOME'",
    'echo \\$HOME',
    'echo $HOMEDIR',
    'echo $TMPDIR_X',
    "cat <<'EOF'\n$HOME\nEOF",
    "echo \"$(printf '%s' '$HOME')\"",
    'echo `echo $HOME`',
    'echo $USER',
  ]
  for (const input of unchanged) expect(canonicalize(input, VARS)).toBe(input)
})

test('leaves the command alone when it assigns HOME or TMPDIR', async () => {
  const unchanged = [
    'HOME=/x ls $HOME',
    'TMPDIR=/x cat $TMPDIR/f',
    'export HOME=/x; ls $HOME',
    'export -n TMPDIR=/x && ls $TMPDIR',
    'declare -x HOME=/x && ls $HOME',
    'env HOME=/x cat $HOME/f',
    'cd /tmp && HOME+=/x ls $HOME',
    'true | TMPDIR=/x ls $TMPDIR',
  ]
  for (const input of unchanged) expect(canonicalize(input, VARS)).toBe(input)
})

test('leaves the command alone when it assigns HOME or TMPDIR without =', async () => {
  const unchanged = [
    'for HOME in /a; do ls $HOME; done',
    'select TMPDIR in /a /b; do ls $TMPDIR; done',
    'read TMPDIR < f; cat $TMPDIR/x',
    'printf -v HOME %s /x; ls $HOME',
    'getopts o HOME; ls $HOME',
    'mapfile -t TMPDIR < f; ls $TMPDIR',
    'unset HOME; ls $HOME',
  ]
  for (const input of unchanged) expect(canonicalize(input, VARS)).toBe(input)
})

test('skips the rewrite when a value is not shell-safe', async () => {
  expect(canonicalize('ls $HOME', { HOME: '/Users/a b' })).toBe('ls $HOME')
  expect(canonicalize('ls $HOME', { HOME: '/x;rm' })).toBe('ls $HOME')
})

test('rewrites only the variables it knows', async () => {
  expect(canonicalize('ls $TMPDIR $HOME', { HOME: '/Users/me' })).toBe('ls $TMPDIR /Users/me')
})

test('canonicalize edge inputs with HOME=/h', async () => {
  const cases: [string, string][] = [
    ['', ''],
    ['ls $HOME', 'ls /h'],
    ['ls ${HOME}x', 'ls /hx'],
    ['ls ${HOME:-x}', 'ls ${HOME:-x}'],
    ['ls $HOMEx', 'ls $HOMEx'],
  ]
  for (const [input, want] of cases) expect(canonicalize(input, { HOME: '/h' })).toBe(want)
})

test('canonicalize returns a ~200KB command without a variable identical', async () => {
  const input = `echo ${'a'.repeat(200_000)}`
  expect(canonicalize(input, { HOME: '/h' })).toBe(input)
})

test('reaches shguard (beneath the plugin) rewritten', async ($, on) => {
  mock.env(on, { HOME: '/Users/me' })
  on('process.run', () => ({
    value: { exitCode: 0, stdout: '501\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('fs.exists', () => ({ value: true }))
  const seen: string[] = []
  on('tool.call', { tool: 'Bash' }, ($, e) => {
    seen.push(e.command)
    return { result: { stdout: '', stderr: '', interrupted: false } }
  })
  await $.tool.call({ tool: 'Bash', command: "echo '$HOME' $HOME $TMPDIR/x" })
  expect(seen).toEqual(["echo '$HOME' /Users/me /private/tmp/claude-501/x"])
})
