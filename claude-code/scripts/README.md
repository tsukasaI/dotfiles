# Claude Code ログの Turso 送信（手動 store-and-forward / sh 版）

Claude Code のセッションログは hook (`../hooks/save-transcript.ts`) が**ローカル SQLite に
追記するだけ**で、ネットワークも認証トークンも使いません。Turso への送信は、ユーザーが任意の
タイミングで `push-to-turso.sh` を**手で実行**する独立スクリプトに分離しています。

## なぜ手動分離なのか（セキュリティ方針）

hook も Claude の Bash も**同一ユーザー・同一プロセスツリー**で動くため、hook 側でトークンを
扱うと Claude の実行文脈にトークンが露出します。バイナリ化やシェル変数でもこの「同一プリンシパル」
問題は解消できません。そこで:

- **トークンを Claude Code のプロセスツリーに一切乗せない。** 送信はユーザーが自分のシェルで手動実行する。
- このスクリプトは認証に **`turso` CLI のセッション（`turso auth login`）** を使う。
  トークンを env / ファイル / keychain から読み込まないので、**トークンが env を経由すらしない**。
- トークン・URL の実値は**コード/設定/リポジトリに一切置かない**。
- 単一ユーザー Mac では「同一ユーザーの全プロセスが CLI 認証セッションにアクセスできる」という
  OS 的制約は残る。本構成の達成目標は **「AI（Claude）にトークンを渡さない」**こと。

> 以前 keychain に登録した `turso-cc-url` / `turso-cc-token` は、この sh 版では**使いません**
> （CLI 認証を使うため）。残置しても、不要なら削除しても構いません。

## 必要なもの

- `turso` CLI（`turso auth login` 済み）
- `sqlite3`

## セットアップ（すべてユーザーが実行。Claude は実行しません）

```bash
# 1. ログイン（未ログインなら）
turso auth login

# 2. DB 作成（初回のみ）
turso db create cc-logs
turso db show cc-logs --url        # 接続先の確認（任意）
# トークンは CLI セッションが扱うため、本スクリプト用に db tokens create は不要。
```

DB 名を変えたい場合は環境変数 `TURSO_DB_NAME` で上書きできます（既定 `cc-logs`）。

## 普段の挙動

- セッション終了時、hook がローカル `~/.local/share/claude-logs/logs.db` に追記するだけ。
- トークン・ネットワークは使わない。Claude の文脈にトークンは載らない。

## 送信手順（ユーザーが手動実行）

> **初回送信の前に**: `save-transcript.ts` が既知の認証情報形式をマスクするのは 2026-07-13 以降です。
> それより前に保存された `transcript_raw` の行は生のままで、未マスクのシークレットを含む可能性があります（#4）。
> 初回の push の前に古い行を確認してください。

```bash
# まずは安全側：送信＋件数照合のみ。ローカルは削除しない
bash claude-code/scripts/push-to-turso.sh --keep-local

# 問題なければ本番：送信→照合OKならローカルの送信済み行を物理削除
bash claude-code/scripts/push-to-turso.sh

# 容量も回収するとき：Claude Code と pi のセッションをすべて閉じてから
bash claude-code/scripts/push-to-turso.sh --vacuum
```

### スクリプトの動作

1. ローカル DB の **WAL 整合スナップショット**を取得（`.backup`）。hook の追記とレースしない。
2. Turso にスキーマを用意（`CREATE TABLE IF NOT EXISTS`、ローカルと同一カラム）し、同じ呼び出しで
   サーバーが計算した値を受け取れるか確認する。`turso db shell` は未ログインでも exit 0 を返すため、
   受け取れなければ何も送らずに止まる。
3. スナップショットのうち**未送信または変化した行だけ**を UPSERT（`INSERT ... ON CONFLICT DO UPDATE`）で送信。
   送信済みかどうかはローカルの `push_state` テーブル（照合 OK 時の `ended_at` / `size_bytes`）と比べて判定する。
   1 回の `turso db shell` に詰める量はバイト数で区切る（既定 50MB、`TURSO_PUSH_BATCH_BYTES` で変更可）。INSERT文は SQL の `quote()` 関数で
   自前生成するため、複数行・制御文字を含む transcript 本文も libSQL 互換で安全に送れる
   （`turso db shell` は `.bail`/atomicなBEGIN-COMMIT/`unistr()` を扱えないため、これらに依存しない）。
4. **削除ゲート**＝送信が成功（exit 0）**かつ**、スナップショットの `session_id` に限定した
   Turso 側件数がローカルと一致する（＝このバッチが確実に入った）ときのみ削除へ進む。
   照合する `session_id` の一覧は SQL ごと標準入力で渡す（数千件でも引数長の上限に当たらない）。
5. **スナップショットに在り、その後も変化していないセッションだけ**をローカルから物理削除する。
   `--vacuum` のときだけ続けて `VACUUM` で空き容量を回収する（実行中は書き込みが止まり、終了フックが
   5 秒待って保存に失敗しうるため既定では行わない）。送信後に増えた行や、再開されて保存し直されたセッション
   （`ended_at` / `size_bytes` がスナップショットと異なる）は残し、次回の実行で送る。

| フラグ | 挙動 |
|---|---|
| (なし) | 送信 → 照合 → 送信済み行をローカルから物理削除 |
| `--vacuum` | (なし) に加えて最後に `VACUUM`。セッションをすべて閉じてから使う |
| `--keep-local` | 送信 → 照合まで。**削除しない**（初回の検証向け、推奨）。続けてフラグなしで実行すると、送信済み行は再送せず照合と削除だけ行う |
| `--full` | `push_state` を無視して全行を再送（Turso 側を作り直したときなど） |

### 冪等性についての注意

`turso db shell` は各文を自動コミットする（`BEGIN/COMMIT` がアトミックにならない）。
各 INSERT は、受け取った行が Turso 側の既存行と同じかより新しい場合にだけ更新する UPSERT である
（`sessions` は `ended_at`、`transcript_raw` は `size_bytes` で比較、`session_days` は `message_count` の大きい方）。
このため**途中で失敗しても、原因を直して再実行すれば同じ結果に収束する**（再実行で冪等）。
再開したセッションの長い transcript は Turso 側の古いコピーを置き換え、古いローカル行が新しいリモート行を上書きすることはない。
削除はスナップショット限定の件数照合ゲートを通過した場合のみ行う。

## Turso のデータにアクセスする（分析・閲覧）

認証は同じく `turso auth login` セッション。トークンの受け渡しは不要。

```bash
# 対話シェル（sqlite と同様に SQL を打てる）
turso db shell cc-logs

# 単発クエリ
turso db shell cc-logs "SELECT count(*) FROM sessions;"
turso db shell cc-logs "SELECT model, count(*) n, sum(output_tokens) out FROM sessions GROUP BY model ORDER BY out DESC;"
turso db shell cc-logs "SELECT day, sum(message_count) FROM session_days GROUP BY day ORDER BY day DESC LIMIT 14;"

# CSV で取り出してローカル分析へ
turso db shell cc-logs ".mode csv" "SELECT * FROM sessions;" > sessions.csv
```

別ツールから繋ぐ場合（Datasette / BI / スクリプト等）は、その時だけ接続情報を取得して使う:

```bash
turso db show cc-logs --url            # libsql:// の URL
turso db tokens create cc-logs         # 読み取り用トークン（用途別に発行。使い終わったら失効）
```

> 分析用に発行したトークンは Claude のセッションに貼らないこと。必要なら別シェルで使い、
> 不要になったら `turso db tokens invalidate cc-logs` で失効させる。
> 注: `turso db shell` への dot-command は限定的（`.mode` は可、`.bail` などは不可）。

## トークン / セッションのローテーション（マシン移行・漏洩懸念時）

CLI セッションを使うため、ローテーションは CLI 側で行います。

```bash
turso auth logout
turso auth login            # 新しい認証セッションを取得
# 必要なら旧トークンを失効
turso db tokens invalidate cc-logs
```

> `turso db tokens invalidate` はその DB の既存トークンをすべて失効させます。CLI セッションを
> 含む可能性があるため、失効後は `turso auth login` で再認証してください。

## 評価フレームワークの集計（harness-metrics/main.ts）

`docs/harness-evaluation.md` の指標を、`logs.db` と `~/.claude/projects` の transcript から集計します。
目的化の見張りには、ステータスラインが記録する `~/.local/share/claude-logs/rate-limits.jsonl` も入力に使います（無ければ「未計測」）。

```bash
bun claude-code/scripts/harness-metrics/main.ts --month 2026-11
```

- 本人が自分のシェル（`!`）で実行する。Claude は `logs.db` も `~/.claude/projects` も読めない。
- `--month` を省くと前月（JST）。データ源が読めない項目は警告を出して `N/A` になり、実行は止まらない。
- 出力は「公開用」と「ローカル用」の2節。公開 Issue に貼るのは**公開用だけ**。ローカル用にはリポジトリ名・プロンプト・コマンドが入る。
