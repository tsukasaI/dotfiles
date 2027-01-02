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
  - 呼び出し回数は、logs.db を集計するクエリ `docs/pstack-usage.sql` で数える。本人が実行する（Claude は DB を読めない。実行方法はファイルの先頭に書いてある）。数えるのは、手で呼んだものだけ。Claude Code は `/<name>`、pi は `/skill:<name>` で、pi の分は同じ DB の `pi_transcript_raw` から数える。pstack はすべて `disable-model-invocation: true` なので、これで呼び出しの全部になる。
  - 重なるもの同士の優劣は、回数ではなく具体的な題材で判定する。

## 2. 入れる範囲

| 区分 | 対象 |
|---|---|
| スキルとして登録 | 汎用版 `pstack/skills/` のほぼすべて。一覧に載せたのは rev e8c120c の60個のうち57個で、principle-* の24個、poteto-mode、poteto-help も含む |
| 自作版に置き換え | reflect（上流は書き込み先を `.cursor/skills/` に固定しているため） |
| 入れない | setup-pstack（Cursor 用のモデル設定）、Cursor 用の設定、pi-pstack のスキル本体、harness 版（`harness/pstack/claude-code`） |

- 上流のスキルには `disable-model-invocation: true` が付いていて、モデルが自動では呼ばない（実装時の Fable のレビューで、一覧の57件すべてにあり、`allowed-tools` や hooks などの frontmatter は無いことを確認）。そのため常に読み込まれる説明文はほぼ増えず、広く入れても既存スキルと発火が競合しない。
- harness 版を使わない理由: プラグインとして入れ、`/pstack:<name>` で呼ぶ前提の文書を読ませるため。これだと pi と呼び方がずれる。
- 入れても、この Mac では一部しか動かないもの（Fable の報告、未検証）:
  - recall / automate-me / show-me-your-work: transcript を読む。上流の指す場所は `~/.cursor/projects/<slug>/agent-transcripts` で、Claude Code の transcript（`~/.claude/projects/**/*.jsonl`）は Read の拒否に当たる。
  - statechart: Java / TLA+ / Lean が前提。
  - no-comments: `comment-sicko` エージェントが前提。
  - poteto-mode: Babysit の playbook が使う `watch-pr` は、scripts ディレクトリで `bun install` を実行する。store は読み取り専用なので起動できない（Fable のレビュー、コードから推定）。`poteto-agent` エージェント、cursor-team-kit の `/deslop` と `control-ui`、Cursor のモデル設定も入らない。
- 入れたうえで、AGENTS.md と衝突を承知しているもの（2026-12-09 の本人の判断）: poteto-mode は外部への操作を確認せずに進め、サブエージェントに質問ツールを禁じる。principle-never-block-on-the-human も同じ方向。どちらも自分で呼んだときだけ効く。
  - その後（2026-12-19 追記）: 外部への操作とマージについては、本人の判断で AGENTS.md を優先することにした（PR #295）。poteto-mode を呼んでいても、AGENTS.md の確認の規則と review-gate に従う。
- 実装時に外したもの: make-bot-ui。Cursor 専用の仕組み（`SendToUser`、`api2.cursor.sh` の webhook）を前提にし、`curl … | sudo sh` で Tailscale を入れるよう指示する。

## 3. 既存スキル・coding-guidelines との重なり

- 当初の方針「既存が正、重なる pstack スキルは入れない」は撤回した。重なるものも一括で入れ、1か月後にどちらを残すか、どちらを直すかを決める。
- principle-* と coding-guidelines の重なりは、動かして比べるのではなく、中身を文書として突き合わせて判断する。
- coding-guidelines は今は直さない。直すときは coding-guidelines リポジトリの別の PR で行う。
  - 方向性（2026-12-09 の本人の考え、まだ決定ではない）: スタックを揃えることはやめ、coding-guidelines は「迷ったときの初期値」として扱う。共通にするのは言語に依存しない原則だけにする。検査や linter は、使うツールだけを固定し、何を検査するかは pstack の原則に沿わせる。
  - その後（2026-12-10 追記）: 「今は直さない」としたが、coding-guidelines の別の PR（#75、#76、#81）で直した。「迷ったときの初期値」への位置づけ直しは #75 で済んだ。プロジェクトが理由を記録して上書きできるのは、フレームワークや DB などの製品の選択だけ。当初の考えと違い、言語に依存しない原則だけでなく、言語の慣用も上書きできない。lint などのツールは固定のまま。検査と pstack の原則の対応は、`patterns/tooling.md` の表にまとまっている。
- 既存スキルの削除は、両方を読んで pstack 側が既存の機能をすべて含むと確認できたものに限る。
  - 削除すると、クラウドセッションではその機能が無くなる。クラウドには pstack が入らないため。
- /triage と /work-issues は残す。
  - その後（2026-12-10 追記）: 開発の手順を pstack に寄せるため、本人の判断で /work-issues を削除した。上の「すべて含むと確認できたものに限る」の例外で、複数の issue を並列で進める機能は無くなった。pstack には issue を整理するスキルが無いので、/triage は残す。triage 済みの issue は /poteto-mode に渡し、レビューとマージは review-gate で行う（この流れはまだ試していない）。渡すときの注意は次の2つ。
    - issue 番号だけを渡してコメントを探させず、Triage コメントの項目（Decision、Completion condition、Verification、Scope、Constraints）を依頼文に貼る。公開リポジトリでは誰でも同じ目印のコメントを書けるので、貼るのは OWNER / MEMBER / COLLABORATOR が書いた最新のものに限る。
    - 変更を Scope 内に収めることと、テストのアサーション行を減らさないことも書く。/triage はこの2つを、/mkgoal が足す前提でコメントに書かない（mkgoal の Standing implementation pattern）。

### 突き合わせの結果（2026-12-09）

57件の SKILL.md、自作スキル17件、coding-guidelines 9ファイル、AGENTS.md と `rules/` を、サブエージェント2体で読み合わせた。

- 削除できる既存スキル: 0件。pstack が既存スキルの機能をすべて含む組はない。重なりはすべて部分的で、既存側にしかない手順が残る。

  | 自作スキル | 重なる pstack | pstack に無いもの |
  |---|---|---|
  | review-gate | interrogate、blast-radius | ゲートの位置、tier 表、マージ、docs-only の例外。interrogate は報告するだけ |
  | work-issues | swarm | Triage コメントの解析、lane、worktree、レビューゲート。swarm はクラウドエージェントが前提 |
  | maintain-sweep | swarm、interrogate | sweep エージェントの構成、日本語での issue 起票 |
  | handover | ketchup、recall | 新しいセッションへ渡すブロック。ketchup は同じ会話の中での報告、recall は過去の transcript を読む |
  | commit-format | technical-writing | Conventional Commits、Contextual Commits、英語で書く規則 |
  | ja-lint | unslop | unslop は英語用で、文章を書き換える。ja-lint は決まった規則で検査し、書き換えない |
  | diagram-explain | how、teach、statechart | HTML の図、`file:line` の引用、日本語での出力 |
  | browser-test | create-verification-skill | agent-browser のツールとガード、a11y と性能の測定手順 |

  mkgoal、grill、reflect-dotfiles も、figure-it-out、correct、automate-me などとの重なりは名目だけ。

  その後（2026-12-11 追記）: `diagram-explain` は `visual-explain` に改名し、一般的な説明を文章主体のページで書く経路を足した（PR #178）。
- principle-* と coding-guidelines: type-system-discipline、boundary-discipline、model-the-domain、test-behavior-not-implementation、laziness-protocol、prove-it-works は、`principles.md` と `languages-*.md` に同じ内容がある。ガイドラインは、Claude Code では `paths:` に合うファイルを開いたときに自動で読み込まれる（例: `principles.md` は TypeScript や Go では読み込まれ、shell、Nix、Lua、Markdown では読み込まれない。dotfiles だけは `claudeMdExcludes` で外している）。pstack は手で呼んだときだけ効く。そのため、ガイドラインは削らない。test-behavior-not-implementation のうち次の3点はガイドラインに無い。
  - 期待値をテスト対象のコードではなく要件から導く。
  - 「起きない」と書いたケースに、起きるケースを対にする。
  - メッセージではなく、呼び出し側が分岐に使うエラーの型を確かめる。
  - その後（2026-12-10 追記）: 上の3点とも、coding-guidelines の PR #81 で `principles.md` の Testing policy に入った。
- 既存の規則と衝突するもの（どれも手で呼んだときだけ効く）:
  1. principle-never-block-on-the-human、poteto-mode: AGENTS.md の「迷ったら聞く」「計画を示して承認を待つ」（§2 で承知済み）。
  2. principle-outcome-oriented-execution: 途中で壊れた状態を許す。AGENTS.md の「pre-commit が落ちたまま次の作業に進まない」と衝突する。
  3. principle-subtract-before-you-add、principle-redesign-from-first-principles、principle-experience-first: 変更の範囲を広げる。`rules/surgical-changes.md` と衝突する。
  4. principle-migrate-callers-then-delete-legacy-apis: 実装の詳細だけを守るテストを消す。mkgoal の「消すアサーション行より多く足す」と衝突する。
  5. typescript-best-practices: ブランド型を `as` で作ることを禁じる。`languages-typescript.md` は、ブランドごとに1つだけ置くコンストラクタでの `as` を認めている。Fable の案（未決）は、ブランドごとに1つのコンストラクタを置く構造は残し、中身を検証する型ガードで絞り込む形にして `Result` を返す、というもの。実行時に確かめる中身が無いブランドだけ `as` を残す。ガイドライン自身の43行目と333行目（`as` は narrowing できない場合だけ認める、`as` はすべて穴）とも矛盾が解ける。
     - その後（2026-12-10 追記）: coding-guidelines の PR #76 で、Fable の案の形になった。検証する型ガードで絞り込み、コンストラクタが `Result` を返す。`as` を残すのは、実行時に確かめる中身が無いブランドだけで、衝突が残るのもこの場合だけ。
  6. automate-me の手順6: worktree を切って PR を出す。dotfiles は main に直接 commit してきたが、PR 方式へ切り替える途中（計画は 2026-12-09 に承認済み）。切り替えが終われば衝突しなくなる。
     - その後（2026-12-10 追記）: PR #149 で PR 方式へ切り替わり、この衝突は無くなった。
  7. teach、unslop、poteto-mode: 英語で返す前提。`rules/response-language.md` と衝突する。
- §2 の「一部しか動かないもの」に加えて、Cursor 専用の部品を前提にするもの: arena、swarm、interrogate、poteto-mode はモデルの指定を `~/.cursor/rules/pstack-models.mdc` から読む。swarm は `environment: "cloud"` のエージェントを使う。create-verification-skill は `.cursor/skills/` に書き出す。arena は `/tmp` を使う。

## 4. 仕組み

- 固定: flake input の URL に rev を書いて固定する（shguard はタグで固定しているが、URL に書く点は同じ）。こうしておくと、素の `nix flake update` を実行しても pstack は動かない。
- 本体の置き場所: 一覧ファイル `nix-darwin/pstack-skills.txt` に載せたスキルだけを、`nix-darwin/pstack-skills.nix` が集めて `/etc/pstack-skills` に置く（`environment.etc`）。上流でスキルが改名・削除されたら、build の段階で落ちる。
  - 上流の `*.test.ts` はコピーから除く。リンク越しに `bun test claude-code/skills`（lefthook の skill-test）が拾わないようにするため。statechart のテストは Java を要する。
- Claude Code: setup.sh が `claude-code/skills/<name>` からそのディレクトリへリンクを張る。
  - coding-guidelines のブロックと同じ型にする。
  - ただし `claude-code/skills/` は自作スキルと共有しているので、掃除処理は pstack を指すリンクだけを消す。同じ名前の自作スキルがあれば、setup.sh はエラーで止まる。
  - gitignore は、setup.sh が `claude-code/skills/.gitignore` を毎回生成して書く（自分自身も除外する）。スキル名は任意の名前でパターンにまとまらないので、当初の「パターンで書く」から変えた。一覧を二重に持たないという目的は同じ。
  - darwin-rebuild switch の前でパスがまだ無いときは、警告して飛ばす。
  - リンクは `link_with_backup` を使わないので、lefthook の symlinked-sync（`$HOME` へのリンクの一覧）は変更不要。
- pi: `pi/settings.json` の `skills` に `/etc/pstack-skills` を1行足す。pi 1.7.0 のソース（`dist/core/skills.js` の `loadSkills`）で、ディレクトリを渡すと配下を再帰的に探し、symlink も辿ることを確認した。既定の探索先は `~/.pi/agent/skills` と `.pi/skills` で、`~/.claude/skills` は読まない。`disable-model-invocation: true` のスキルも `/skill:name` で呼べる（pi の skills.md）。
- 自作スキル・自分の修正版: `claude-code/skills/` に、上流とは別の名前で置く。reflect の自作版は `reflect-dotfiles`。
- 採らなかった案:
  - home-manager: setup.sh に足すのは十数行で済む。入れると仕組みが2系統になる。setup.sh に「一覧＋掃除」のブロックが3つ目まで増えたら再検討する。
  - `CLAUDE_CODE_PLUGIN_DIRS` で読ませるプラグイン方式: 名前が `pstack:x` になり、pi とずれる。
- 更新の手順:
  1. `nix-darwin/flake.nix` の `pstack.url` の rev を新しい commit に書き換える（URL に rev があるので `nix flake update pstack` では動かない）。
  2. 差分を読む。見るのは、新しい実行ファイル、外部通信やコマンド実行の指示、poteto-mode。
  3. `darwin-rebuild build` で flake.lock を更新し、`darwin-rebuild switch` のあと `setup.sh` を実行する（一覧を変えたときのリンクの張り直し）。

  上流で新しく追加されたスキルは、一覧に足すまで入らない。

## 5. 案だけ出して、決めないもの

各項目の「案」は 2026-12-09 時点の提案で、どれもまだ実装していない。1か月後の見直し（§1）で、呼び出し回数と合わせて採否を決める。

- サブエージェントに頼るスキルと、pi 側の扱い。pi はたまにしか使わず、API 課金なので、最小限にする。
  - 頼るもの: arena、interrogate、swarm、how、no-comments、no-prose、maintain-verification-skill、automate-me、recall、show-me-your-work（監査）、blast-radius（arena を使うとき）、poteto-mode。上流は Cursor の `Task` ツールと `subagent_type`（`poteto-agent`、`generalPurpose`、`comment-sicko`）を前提に書かれている。
  - 案: Claude Code では手を入れず、`Agent` ツールで読み替えて動かす。pi では、`subagent.ts` の4役（scout、research、worker、reviewer）に収まる how と interrogate だけを使う。arena と swarm は並列数がそのまま課金に効くので、pi では使わない。
- decisions.tsv の置き場所。上流の既定は作業ディレクトリの `decisions.tsv`（並行時は `.audit/<task-slug>.tsv`）で、commit しない。
  - 案: 上流の既定のまま使い、各リポジトリの `.gitignore` に `decisions.tsv` と `.audit/` を足す。リポジトリの外（`~/.local/share/` など）に置くと、`scripts/log.sh` の書き込み先を変えることになり、上流を書き換える。
  - architect と why に「既存の ADR を先に読む」を足す案: 自作の `<skill>-local` を作る必要がある。1か月後に architect と why が実際に使われていたら考える。
- setup-pstack が担うモデルの割り当て。上流は `~/.cursor/rules/pstack-models.mdc` を読む。このファイルが無いときは、各スキルに書かれた既定（Cursor のスラッグ、例 `claude-opus-5-5-high-fast`、`gemini-4-neon-xhigh`）を使う。スラッグが拒否されたら、近い系統に読み替えるよう書かれている。
  - 案: mdc は作らない。上流の読み替えの規則に任せ、Claude Code では `fable`、`opus`、`sonnet` に落ちる。グローバル CLAUDE.md の「`model:` を明示し、既定は sonnet」とは衝突するが、pstack は手で呼んだときだけ効くので、呼んだ時点で上流の既定（opus と fable が中心）を受け入れたとみなす。
  - その後（2027-01-02 追記）: グローバル CLAUDE.md から既定を sonnet とする行を削除したので、既定モデルの衝突は無くなった。`model:` の明示は `claude-code/mod/hooks/rule-guards.ts` が引き続き求める。
  - 残る問題: arena と interrogate の cross-judge は、「親と別のベンダー」を条件にしている。この Mac には Claude 以外のモデルが無いので、judge は飛ぶか、同じベンダーで代える。上流は、この場合は飛ばしたと報告するよう書いている。
- /work-issues から architect、interrogate、show-me-your-work を呼ぶ案。
  - 案: 今は繋がない。/work-issues は実装役が sonnet で、レビューは review-gate が持つ。まず interrogate を手で何回か呼び、review-gate が拾えなかった指摘が出るかを見る（§1 の「成果物を疑う」）。効果があれば、review-gate の前に置く段として足す。
  - その後（2026-12-10 追記）: /work-issues を削除したので、繋ぐ案は無くなった。interrogate を手で試して review-gate と比べることは変わらない。
- transcript を読むスキル（recall、automate-me の手順1、show-me-your-work の監査）。commit 2985a12 の拒否は外さないことが前提。
  - 案: 動かさない。代わりの経路は2つある。どちらも採るなら別の作業として行う。
    - 現在のセッションの transcript だけを、本人が書き出して渡す。
    - logs.db から本人が抜き出して渡す（`docs/pstack-usage.sql` と同じ運用）。
  - recall の役は、今は handover と cc-memory が担っている。

## 6. 事前検証

- 1年後に失敗していた場合、最もありそうな理由は「上流の方向性が合わなくなる」（本人の答え）。
  - rev で固定しているので、勝手に壊れることはない。
  - 撤退するときは、`flake.nix` の input と outputs の引数、`environment.etc."pstack-skills"`、`nix-darwin/pstack-skills.{nix,txt}`、setup.sh のブロック、`pi/settings.json` の1行を消す。`darwin-rebuild switch`（`/etc` のリンクが消える）のあと、`claude-code/skills/` に残ったリンクと `.gitignore` を消す。自分の修正版は `claude-code/skills/` に残る。
- 「一覧が2箇所になる」（本人の答え）への対策: pi をディレクトリ指定にし、一覧を1ファイルにまとめる。

## 7. 導入時点の状態（2026-12-09）

- 固定: `cursor/plugins` の rev `e8c120c934bfba4e95da2644a9fa573181c92bff`。一覧は57件（上流の60件から setup-pstack、reflect、make-bot-ui を除いた数）。
- リンクの構成:

  ```
  /nix/store/…-pstack-skills/<name>/      （テストファイルを除いたコピー）
    ← /etc/pstack-skills                  （environment.etc）
       ← pi が直接読む                    （pi/settings.json の skills）
       ← claude-code/skills/<name>        （setup.sh のリンク、.gitignore は自動生成）
            ← ~/.claude/skills            （ディレクトリごとの symlink）
  ```

  `~/.claude/skills/poteto-mode/playbooks/` の補助ファイルは、Read ツールで確認なしに読めた（2026-12-09、auto モードで確認）。
- 常に読み込まれる量:
  - pi: 増えない。pi 1.7.0 の `dist/core/skills.js` は、`disable-model-invocation: true` のスキルをシステムプロンプトから外している。
  - Claude Code: ほぼ増えない（推測）。Claude Code の文書では、このフラグを付けたスキルは説明文もコンテキストに入らない。このセッションに渡されたスキル一覧にも pstack は無かった。ただし、このセッションが導入後に読み込み直したものかは確かめていない。
- クラウドセッション: pstack は入らない。クラウドの設定は `claude-code/cloud/` の setup script が入れ、`/etc/pstack-skills` も setup.sh のリンクも無いため。自作スキルは1件も消していないので、クラウドで使えなくなった機能は無い。pstack をクラウドでも使いたくなったら、setup script で上流を同じ rev で取得する形になる（未着手）。
  - その後（2026-12-10 追記）: /work-issues を削除したので、クラウドでも使えなくなった。/poteto-mode も入らないので、クラウドで issue を進めるときは /triage から /mkgoal へ進む。
  - その後（2026-12-27 追記）: /goal ループをやめ、mkgoal と goal-loop を削除した（PR #329）。この文書の mkgoal への言及は当時の記録。issue は /triage で方針を決め、通常のセッションで実装する。
