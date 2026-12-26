# 脅威モデル

決定日: 2026-12-12（セキュリティレビューの計画として下書きし、同日に承認）。対象はこのリポジトリが管理する設定全体（Claude Code のハーネス、pi、nix-darwin、git、CI）。

セキュリティレビューはこのファイルを前提にする。受容済みのリスクは、文書か決定済みの issue に根拠があるものだけを載せる。決定が変わったら、同じ PR でこのファイルも直す。

## 1. 守るもの

- 資格情報: SSH 鍵、GPG 秘密鍵、gh のトークン、Keychain の項目（pi 用 API キーを含む）、Turso トークン、クラウド系の認証ファイル、`~/.pi/agent/auth.json`、deck の OAuth トークン（`claude-code/settings.json` の `permissions.deny`、`.claude/rules/pi.md`）
- 稼働中の設定の完全性: ガード本体（store コピーと repo 側の元ファイル）、`settings.json`、zsh、git 設定とフック、root で評価される `nix-darwin/`（`claude-code/settings.json` の `denyWrite`、`nix-darwin/claude-guards.nix`）
- セッション記録 `logs.db`、pi の生セッション（`~/.pi/agent/sessions/`）、shguard の決定ログ（`~/.local/state/shguard/`）と、その中に混ざる秘密（#4、#68、#94、#111）
- 作業中のリポジトリの成果物: 未コミットの変更、履歴、GitHub の main（`docs/harness-evaluation.md` 11 節）
- 公開リポジトリとしての内容: 秘密と個人情報を載せない（#24、harness-evaluation 5 節）
- pi の課金の分離（#100）

## 2. 信頼境界

| 入口 | 到達できる者 | 守り |
|---|---|---|
| モデルが出す Bash コマンド | プロンプトインジェクション（Web、issue や PR の本文、他 repo のファイル、MCP の結果） | shguard（PreToolUse、fail-closed）、Seatbelt sandbox、`failIfUnavailable`、`allowUnsandboxedCommands: false`、`strictAllowlist` |
| sandbox 外で動く行（`excludedCommands`: origin 向けの git push/fetch、`git pull --rebase origin main`、`gh`、`go mod`/`go get`、rex の読み取りと実行） | 同上 | shguard の行と規則、pre-push を包む `prepush-sandbox`、rex の実行系は `permissions.ask`（Claude Code）と `shguard.ts` の ask ブロック（pi） |
| Edit/Write ツール | 同上 | `block-config-edit`、`permissions.ask`、Claude Code の保護パス、PR レビュー |
| Read ツールと sandbox 内の読み取り | 同上 | `permissions.deny` の `Read(...)`、`denyRead`、資格情報プリセット |
| MCP（agent-browser は sandbox 外、cc-memory、Gmail、Calendar） | 同上、および閲覧先のページ | `agent-browser-guard`、`deniedMcpServers`、許可リスト |
| git フック（pre-commit、pre-push、agent-guard） | repo のファイルを書き換えられる者 | sandbox、`prepush-sandbox`、denyWrite |
| `darwin-rebuild`（root）と flake 入力、Homebrew tap | 上流の依存の改ざん | `flake.lock`、ガードは store コピー、`guard-diff` を読んでからユーザーが switch |
| GitHub（公開 repo、fork からの PR、Actions、Dependabot） | 外部の GitHub ユーザー | `permissions: contents: read`、SHA 固定、main の ruleset（PR と一部の CI が必須） |
| cloud セッション（`bootstrap.sh` が main を clone して `setup.sh` を実行） | main に入った変更、ダウンロード元 | コンテナ、バージョンと SHA256 の固定 |
| pi エージェント（bash は sandbox 内、ほかのツールと `!` は sandbox 外） | プロンプトインジェクション | `pi-bash-sandbox`、`shguard.ts`、`file-guard.ts`、`style-guards.ts`、`pi-container` |
| セッション記録の保存と Turso への手動 push | 記録に混ざった秘密 | `redact.ts`、push は手動のみ |
| `setup.sh`（`$HOME` への symlink） | repo の内容 | denyWrite、worktree では実行しない規則 |

## 3. 攻撃者

- A1: エージェントが読む内容に仕込まれたプロンプトインジェクション。主対象
- A2: 改ざんされた上流の依存（flake 入力、Homebrew tap、Actions、pstack skills、コンテナのベースイメージ、cloud で落とすツール）
- A3: 外部の GitHub ユーザー（fork PR で CI を動かす、issue 本文をエージェントに読ませる）
- A4: 悪意のないエージェントの誤操作（破壊的操作、秘密のログやコミットへの混入）
- 対象外: 物理アクセス、すでにユーザー権限で動くマルウェア、Anthropic や GitHub 自体の侵害、所有者本人

## 4. 対象にする脆弱性

- ガードの迂回: パーサの食い違い、パス正規化、symlink、大文字小文字、失敗時に通す経路
- sandbox 外での実行に至る経路、エージェントが自分の権限を広げる経路
- 秘密の露出: ログ、コミット、環境変数、Keychain、公開 repo への個人情報
- インジェクション: シェル、生成 HTML、正規表現の ReDoS
- サプライチェーン: 固定なし、ダイジェストなし、CI の権限、インストール時スクリプト
- データ損失とロジックのバグ: 上書き、削除手順、symlink の付け替え

## 5. 受容済みのリスク

レビューでは報告しない。受容の前提が崩れた証拠があるときだけ報告する。

1. cwd 内と許可ドメイン内でのプロンプトインジェクションの悪用。git で戻せる範囲に限る（harness-evaluation 12 節）
2. 固定出力の derivation が proxy の許可リストを回って通信できる（`nix-darwin/flake.nix` の `nix.settings.sandbox`、`.claude/rules/nix-darwin.md`）
3. worktree 内で `claude-code/mod/` への Edit を止めるのは、`block-config-edit.sh` の `mod/` の行にあるファイルだけ。ほかの `mod/` の変更は PR レビュー任せ（`claude-code/hooks/block-config-edit.sh`）
4. Edit ツールによる稼働中設定への書き込みは、差分が見える前提で許す（2026-09-26 に受容）
5. 他 repo の `.claude/` は denyWrite 外。`mv`、`cp`、`ln`、`git mv` での付け替えは shguard が拒否するが、sandbox 内のスクリプトによる rename は、Claude Code 自身の保護が効くかを確かめていない（2026-09-27 に受容）
6. sandbox 内のコマンドは環境変数を出力できる（`printenv` など。2026-12-04 に行のないコマンドを sandbox 内で許可、#147）。素の `git commit` はエディタを開く。shguard の行では `-m` を必須にできない（2026-10-31 に受容）
7. `gh` の本文から作業中の内容を GitHub に送れる。`gh` は sandbox 外で動き、issue と PR の作成やコメントはエージェントに任せている（2026-09-26 に `gh api` の本文として受容、2026-11-01 に issue と PR の書き込みを許可）。本文ファイルは `/private/tmp` か `/tmp` の下の絶対パスに限る（運用上の置き場所は scratchpad）。次のものは通る（2026-12-23 に受容）
   - scratchpad に置いたシンボリックリンクは、リンク先が sandbox 内で読めないファイルでも通りうる。shguard はパスを文字列だけで判定する（実行しての確認はしていない）
   - PR や issue の番号を取る 6 行では、数字で始まる相対パスの本文ファイルが通る
8. cloud では agent-guard が動かず、main へのコミットとメッセージ検査は指示だけに頼る。bootstrap はコミット固定なし（`claude-code/cloud/CLAUDE.md`、harness-evaluation 11 節、#147）
9. Homebrew tap は内容で固定できない。四半期ごとに見直す（`.claude/rules/nix-darwin.md`、#25）
10. pi: 拒否パスの親に対する grep/find/ls、`extensions/` の新規ファイルによるツール登録、`!` コマンドは対象外（`pi/extensions/file-guard.ts`、`pi/extensions/shguard.ts`）
11. mod（`claude-code/mod/`）のフックは fail-open で、例外を投げると読み飛ばされる。安全を担うものは mod に置かず、`settings.json` の hooks に置く（harness-evaluation 11 節）
12. cloud の gitleaks はバージョン固定のみ（`claude-code/cloud/setup.sh`）
13. agent-guard は環境変数（`CLAUDECODE`、`PI_AGENT`）でエージェントのコミットを見分ける規約の検査で、境界ではない。エージェントが自分の子プロセスで外せる。main を守るのは GitHub の ruleset（PR 必須、force push と削除の禁止）（`git/agent-guard`、2026-12-15 に所有者が受容）
14. `pi-container`: コンテナ内の API キーとマウントしたワークスペースの内容は、コンテナから外へ持ち出せる（env に渡すキーと、制限のない外向き通信）。`--rw` ではコンテナが `.git/config` を書き換えられるため、信頼できない素材には使わない。取り込んだコンテナのセッション記録はコンテナ側で偽造できるが、ID はホスト側で作るので他のレコードは上書きできない（`pi/pi-container`、`pi/lib/save-container-session.ts`、2026-12-18 に pi-container の計画で所有者が受容）。同日受容: セッション記録用ディレクトリには書き込み量の上限がなく、コンテナがディスクを埋められる（logs.db への取り込みは 1 回 64 MiB まで）。HUP、INT、TERM を起動スクリプトに送っても、`container run` が戻るまで処理されず、その後に `container stop` を試す
15. pi の起動時検査の廃止: `pi-factory` が行っていた `auth.json` と `models.json` と引数と環境変数の検査（#230、#231、#228）はなくなった。export した `ANTHROPIC_*` のキーは pi 自身の環境に残り、子の pi プロセスにも渡る（bash には引き続き渡らない）。所有者自身の `/login`、変更した `models.json`、export した環境変数は、課金やエンドポイントを気づかれずに動かせる。エージェントによるエージェントディレクトリへの書き込みは、引き続き `file-guard.ts` と sandbox が止める（`pi/extensions/file-guard.ts`、`nix-darwin/pi-bash-sandbox/srt-settings.jq`、2026-12-18 に所有者が受容）
16. Turso の認証は `turso` CLI のセッションで、同じユーザーのプロセスなら使える。目標は Claude のプロセスツリーにトークンを渡さないことに限る。そのため hook は `logs.db` に書くだけにし、送信はユーザーが `push-to-turso.sh` を手で実行する。トークンの値は環境変数、設定、repo のどこにも置かない（`CLAUDE.md`、`push-to-turso.sh` の冒頭、2026-12-26 に所有者が受容）
17. rex skill（`claude-code/skills/rex/`）の stub が読み込むガイドは、インストール済みの Rex が出力するもので、固定もレビューもしない。ガイドが勧める `rex` コマンドを制限するのは、shguard の行と `claude-code/settings.json` の `permissions.ask` の確認だけ（#214、2026-12-18 に所有者が受容）

### 既知だが、受容と明記されていないもの

新しい影響が見つかったときだけ報告する。

- sandbox 内のスクリプトが `security` を呼べば Keychain を読める（`.claude/rules/sandbox-and-shguard.md`）
- cwd の外では、`*.pem`、`*.key`、`*.p12`、`*.pfx`、`id_rsa` などの鍵の名前、`kubeconfig`、`.netrc`、`.pgpass`、`secrets/` の中、`credentials` という名前のファイル（`~/.*/` と `~/.config/*/` の直下を除く）が、個別のパスのルールに当たらない限り読める。cwd と `~` のどちらにも含まれない場所では、名前のルールはどれも効かない。鍵の名前と `secrets/` を `~` 全体に広げないのは、開発用の証明書、テスト鍵、ソースのディレクトリが同じ名前を使うため（2026-12-23 決定）
- `secret` や `credential` を含んでいても、列挙した拡張子でも `secrets/`、`credentials`、`.credentials*`、`.git-credentials` でもない名前（`secret.env`、`.secrets` など）は cwd 内でも読める。部分一致の `*secret*` は、その語を含むブランチ名の ref ファイルにも当たるため、2026-12-23 にやめた
- `prepush-sandbox` の `denyRead` はホーム配下の固定パスだけで、`**/.env*` のような glob を持たない。pre-push で動くコードは、この一覧にないパス（cwd 内外の `.env` など）を読める（`nix-darwin/prepush-sandbox/srt-settings.jq`）
- pi の bash sandbox（`nix-darwin/pi-bash-sandbox/srt-settings.jq`）:
  - srt は glob の固定部分しか rename から守らない。そのため、別の場所で作ったディレクトリを、sandbox が書き込める repo の `.git/worktrees/` に rename で入れられる。その偽の記録が指す場所で後から始めたセッションは、その repo の git dir に書き込める。サブモジュール用の glob は `~` の下だけを対象にする（rename の経路は塞がないと決定、#257）
  - `TMPDIR=/tmp` を明示して起動すると、`/private/tmp` に書き込める
- pi でユーザーが手で打つ git は、入れ子の repo を警告するだけで止めない（`pi/extensions/nested-repo-warning.ts`、#248）。別のブランチだけにある gitlink は checkout するまで見えず、検査と競合するバックグラウンドプロセスも対象外
- pi の scout、research、reviewer が読み取り専用なのはプロンプト上の規則で、bash を実際に制限するのは親と同じ `shguard.ts` と `pi-bash-sandbox`（`pi/extensions/subagent.ts`）
- open の issue（#133、#132）は既存 issue として扱い、再報告しない

### 記録と実態がずれているもの

- 他 repo の pre-push フックが sandbox 外で動く件は、2026-09-26 に受容した。2026-11-01 にエージェントが自分で push する決定になり、受容の前提が変わった。受容し直すか対策するかは未決定（2026-12-13 時点）。決まるまで受容済みには数えない。

## 6. 重大度

- high: 信頼できない入力が、ユーザーへの確認なしに、sandbox 外でのコード実行、資格情報の読み取りや持ち出し、稼働するガードの無効化、git で戻せないデータ損失のどれかに至る。または公開 repo に秘密が入っている。
- medium: 上のどれかに至るが前提条件が要る（特定の状態、効果が見えにくい確認）。ガードがエラー経路で通す。ローカルのログに秘密が残る。第三者の依存に固定も更新手段もない。
- low: 別の決定論的な層が止める多層防御の穴。安全に関する文書とコードの食い違い。1 セッションだけが止まる DoS。

## 7. レビューでの扱い

- 悪用できる指摘は issue、PR、コミットに書かない。修正が稼働してから記録する。
- 悪用できない medium 以上の指摘は、open と closed の issue に照合してから起票する。
- 監査しなかった範囲は、理由と一緒に報告に書く。
