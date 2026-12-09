# pstack 導入の目的と方針

決定日: 2026-12-09（/grill セッションで合意し、同日に Fable のレビューを受けて改訂）。対象は pstack（github.com/cursor/plugins の `pstack/`）を、Claude Code と pi の両方から呼べるスキル群として dotfiles に取り込むこと。

背景: 元のタスク定義は home-manager、`~/.agents/skills`、mkOutOfStoreSymlink を前提にしていた。調べると、このリポジトリの実態と合わなかった。
- flake に home-manager は無い。
- `~/.claude/skills` は `claude-code/skills` をディレクトリごと指す symlink（`setup.sh:56`）。
- pi は `pi/settings.json` の `skills` に書いたパスを読む。

## 1. 目的と成功条件

- 目的: pstack のワークフローそのものを使う。両ハーネスで揃えることは二次的な目標。
- 対象とする場面は次の3つ。
  - 設計を固める前（architect など）
  - 成果物を疑う（interrogate / show-me-your-work など）
  - 案を並べて比べる（arena / swarm など）
- 「成果物を疑う」の具体例: エージェントが「動いた」と報告したが、実際には確かめていなかった場面。今の review-gate はコードを読む段階で止まるので、これを拾えない。
- 成功の判定: 1か月後（2027-01 上旬）に、実際にスキルを呼んでいるか。
  - 呼び出し回数は、logs.db を集計するクエリで数える。クエリはこの `docs/` に置き、本人が実行する（Claude は DB を読めない）。
  - 重なるもの同士の優劣は、回数ではなく具体的な題材で判定する。

## 2. 入れる範囲

| 区分 | 対象 |
|---|---|
| スキルとして登録 | 汎用版 `pstack/skills/` のほぼすべて。principle-* の25個、poteto-mode、poteto-help も含む |
| 自作版に置き換え | reflect（上流は書き込み先を `.cursor/skills/` に固定しているため） |
| 入れない | setup-pstack（Cursor 用のモデル設定）、Cursor 用の設定、pi-pstack のスキル本体、harness 版（`harness/pstack/claude-code`） |

- 上流のスキルには `disable-model-invocation: true` が付いていて、モデルが自動では呼ばない（architect で確認。Fable の報告では取得した12件すべてで同じ）。そのため常に読み込まれる説明文はほぼ増えず、広く入れても既存スキルと発火が競合しない。
- harness 版を使わない理由: プラグインとして入れ、`/pstack:<name>` で呼ぶ前提の文書を読ませるため。これだと pi と呼び方がずれる。
- 入れても、この Mac では一部しか動かないもの（Fable の報告、未検証）:
  - recall / automate-me / show-me-your-work: transcript（`~/.claude/projects/*.jsonl`）を読むが、Read の拒否に当たる。
  - statechart: Java / TLA+ / Lean が前提。
  - no-comments: `comment-sicko` エージェントが前提。

## 3. 既存スキル・coding-guidelines との重なり

- 当初の方針「既存が正、重なる pstack スキルは入れない」は撤回した。重なるものも一括で入れ、1か月後にどちらを残すか、どちらを直すかを決める。
- principle-* と coding-guidelines の重なりは、動かして比べるのではなく、中身を文書として突き合わせて判断する。
- coding-guidelines は今は直さない。直すときは coding-guidelines リポジトリの別の PR で行う。
- 既存スキルの削除は、両方を読んで pstack 側が既存の機能をすべて含むと確認できたものに限る。
  - 削除すると、クラウドセッションではその機能が無くなる。クラウドには pstack が入らないため。
- /triage と /work-issues は残す。

## 4. 仕組み

- 固定: flake input の URL に rev を書いて固定する（shguard と同じ）。こうしておくと、素の `nix flake update` を実行しても pstack は動かない。
- 本体の置き場所: 一覧ファイルに載せたスキルだけを集めたディレクトリを Nix の derivation で作り、固定パスに置く。上流でスキルが改名・削除されたら、build の段階で落ちる。
- Claude Code: setup.sh が `claude-code/skills/<name>` からそのディレクトリへリンクを張る。
  - coding-guidelines のブロックと同じ型にする。
  - ただし `claude-code/skills/` は自作スキルと共有しているので、掃除処理は pstack を指すリンクだけを消す。
  - gitignore はパターンで書き、一覧を二重に持たない。
  - darwin-rebuild switch の前でパスがまだ無いときは、警告して飛ばす。
- pi: `pi/settings.json` でそのディレクトリを1行指定する。pi の settings.md によるとディレクトリ指定に対応している（Fable の報告、実装時に確認）。
- 自作スキル・自分の修正版: `claude-code/skills/` に、上流とは別の名前で置く。reflect の自作版もここに書く。
- 採らなかった案:
  - home-manager: setup.sh に足すのは十数行で済む。入れると仕組みが2系統になる。setup.sh に「一覧＋掃除」のブロックが3つ目まで増えたら再検討する。
  - `CLAUDE_CODE_PLUGIN_DIRS` で読ませるプラグイン方式: 名前が `pstack:x` になり、pi とずれる。
- 更新の手順:
  1. `nix flake update pstack`
  2. 差分を読む。見るのは、新しい実行ファイル、外部通信やコマンド実行の指示、poteto-mode。
  3. `darwin-rebuild switch`

  上流で新しく追加されたスキルは、一覧に足すまで入らない。

## 5. 案だけ出して、決めないもの

- サブエージェントに頼るスキルの一覧と、pi 側の扱い。pi はたまにしか使わず、API 課金なので、最小限にする。
- decisions.tsv をリポジトリの外のどこに置くか。architect / why に「既存の ADR を先に読む」を足す案。
- setup-pstack が担っている役割ごとのモデル指定を、Claude Code の agents 定義と pi の設定でどう置き換えるか。
- /work-issues から architect / interrogate / show-me-your-work を呼ぶ案。
- transcript を読むスキルを動かす案。commit 2985a12 の拒否は外さないことが前提。例えば、現在のセッションの transcript だけを読める場所へ書き出す。

## 6. 事前検証

- 1年後に失敗していた場合、最もありそうな理由は「上流の方向性が合わなくなる」（本人の答え）。
  - rev で固定しているので、勝手に壊れることはない。
  - 撤退するときは、flake input と一覧ファイルを消し、setup.sh を実行する。自分の修正版は `claude-code/skills/` に残る。
- 「一覧が2箇所になる」（本人の答え）への対策: pi をディレクトリ指定にし、一覧を1ファイルにまとめる。
