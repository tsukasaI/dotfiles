// Self-contained: no imports.

export type EditEntry = {
  path: string
  /** Where `path` lives inside ~/dotfiles (itself, or its symlink target); git status runs on this. */
  gitPath: string
  isLive: boolean
}

/**
 * `git status --porcelain` code for an edited file, keyed by `gitPath`:"M", "A", "??", ...;
 * "ok" when committed (no status line), "-" when outside a git repository.
 */
export type EditStatus = Record<string, string>

export type PrReview = {
  url: string
  number: number
  review: 'none' | 'running' | 'blocking' | 'clear'
  reviewer: string
}

export type RunEntry = {
  kind: 'agent' | 'bash'
  /** agentId, a background task id, or the Bash call's tool_use_id until it is backgrounded. */
  id: string
  label: string
  model?: string
  parentId?: string
  background: boolean
  /** Epoch ms from `$.clock.now()`: the API gives no start time. */
  startedAt: number
  endedAt?: number
  outcome?: 'ok' | 'failed' | 'killed'
}

export type RunState = {
  running: RunEntry[]
  finished: RunEntry[]
}

declare module 'claude-code' {
  interface PluginState {
    'dotfiles-mod': {
      edits: EditEntry[]
      status: EditStatus
      prs: PrReview[]
      runs: RunState
      ticking: boolean
    }
  }
}
