# ぷにぷに（bbs.punipuni.eu）サイトプラグイン（Siki）

Siki で [しゃわまんぷにぷに！](https://punipuni.eu/)（`bbs.punipuni.eu`）の板とスレッド、ぷにぷに板の過去ログ倉庫を閲覧し、レスの書き込みとスレッドの作成をするためのサイトプラグインです。

> **注意**: サイトプラグインは Siki 本体と同じ権限で動作します。このプラグインが通信する先は `bbs.punipuni.eu` だけです。ファイル操作や子プロセスの起動はしません。

## 導入

Siki の「設定 › プラグイン › サイトプラグイン」の「登録一覧」から「ぷにぷに (bbs.punipuni.eu)」を導入します。

以前の Siki に内蔵されていたぷにぷにの対応は、このプラグインに置き換わりました。内蔵の対応で保存したログは、そのまま開けます（ホスト、板とスレッドのキー、レスの番号は内蔵と同じです）。

## 書き込むもの

書き込みは、利用者が Siki で書き込みの操作をしたときだけ行います。送る先と項目は次のとおりで、以前の内蔵の対応（Siki の 2ch 式の書き込み）と同じです。

| 操作 | 送る先 | 送る項目 |
| --- | --- | --- |
| レス | `POST https://bbs.punipuni.eu/test/bbs.cgi` | `submit=書き込む`、時刻（`time`。50〜80 秒前）、板（`bbs`）、スレッド（`key`）、名前（`FROM`）、メール（`mail`）、本文（`MESSAGE`） |
| スレッドの作成 | `POST https://bbs.punipuni.eu/test/bbs.cgi` | `submit=新規スレッド作成`、時刻、板、名前、メール、本文、題名（`subject`） |

- フォームは Shift_JIS で送ります。Shift_JIS にない文字は数値文字参照（`&#…;`）にし、`〜` と `～` は `&#12316;` にします。ヘッダーは `referer`（スレッドか板の URL）、`content-type: application/x-www-form-urlencoded`、`accept: */*`、`upgrade-insecure-requests: 1` です。
- 応答の題名が「書きこみました」のときに、書き込めたものとします。以前の内蔵の対応と同じく、`X-ResNum` ヘッダーは自分の書き込みの判定に使いません（Siki が本文から判定します）。
- 「書き込み確認」のページが返ったときは Siki が確認を出し、確認のページの隠し項目（`<!-- 2ch_X:cookie -->` のとき）を、確認して書き込むときにいっしょに送ります（プラグインの保存領域に置き、書き込めたら消します）。
- 「認証」「同意」を求められたときは確認にします。応答が `bbs.punipuni.eu` の https の URL だけのときは、その URL を Siki のブラウザで開きます。
- エラーの題名と本文（`ERROR`）はそのまま Siki のエラーとして表示します。

## 対応する URL

| URL | 開くもの |
| --- | --- |
| `https://bbs.punipuni.eu/<板>/`（`subback.html`、`current.php`、`kakolog.php` も） | 板のスレッドの一覧 |
| `https://bbs.punipuni.eu/test/read.cgi/<板>/<スレッド>/` | スレッド |
| `https://bbs.punipuni.eu/test/read.cgi/<板>/<スレッド>/<番号>` | スレッドの指定したレス（`<番号>-<番号>` は先頭のレス） |
| `https://bbs.punipuni.eu/<板>/dat/<スレッド>.dat` | スレッド |

`test`、`auth`、`kako` は板にしません（以前の内蔵の対応と同じ）。

## 動作

- サイトは Siki の HTTP/2 の通信に応じないため、通信はすべて HTTP/1.1 で行います（`siki.http2: false`。以前の内蔵の対応と同じ）。
- User-Agent は付けません（ワークスペースの読み取りの User-Agent を使います。以前の内蔵の対応と同じ）。
- 板名と名無しの名前は `SETTING.TXT` の `BBS_TITLE`、`BBS_NONAME_NAME` から読みます。
- 一覧は `subject.txt` から読みます。あわせて `current.php` を読み、各スレッドの最終書き込みの時刻を足します。`current.php` が読めない板（`leafeon` など）では時刻なしで表示します。`current.php` の中のスクリプトは実行せず、文字列として読みます。
- スレッドは `dat/<スレッド>.dat` を読みます。最初は全体を読み、dat のバイト数を Siki に覚えてもらいます（`ThreadPage.cursor`）。更新では、覚えたバイト数の 1 バイト前から `Range` で読み、そこが改行なら続きのレスだけを足します。改行でなければ全体を読み直します。新しいレスがなければ何も変えません。
- 名前の `【レベル:N】` と `【ぷにん法帖Lv.N ≪…≫】`（すぐ後ろの `【残高:…】` も含めて）は、レベルとして名前の横に表示します（NG の「レスのレベル」にも使えます）。ほかの印（`【総カキコ数:N】`、絵文字の印、`(a)` など）と slip は Siki の 2ch 式の名前の処理で分けて表示します（`siki.thread.slip`）。
- 1 番のレスの本文の `!774:<名前>` は、そのスレッドの名無しの名前にします（名無しの置き換えと、書き込み欄の名前の表示に使われます）。
- 1 番のレスの本文の後ろにサイトが並べる通知（`<hr>★…`）は、最初の区切り線だけを残し、後は改行にします（以前の内蔵の対応と同じ）。
- Shift_JIS として読めない文字は取り除きます（以前の内蔵の対応と同じ）。
- 過去ログ倉庫はぷにぷに板（`vaporeon`）だけにあり、`kakovaporeon/subject.txt` を読みます。新しい順に 2000 件ずつの範囲に分けて、範囲ごとに日付を表示します。一覧は大きい（約 9 万件）ため、読んだものを 12 時間覚えておきます。

以上の読み取りと書き込みには、SDK の 2ch 互換の部品（`@romtenma/siki-site-plugin-sdk/bbs2ch`）を使っています。

### 内蔵の対応から変わったこと

- 一覧の取得元（`subject.txt` か `current.php`）を選ぶ設定はなくなりました。`subject.txt` を使い、最終書き込みの時刻だけを `current.php` から足します。
- 名前の印（絵文字、`(a)` など）は、内蔵では表示されていませんでしたが、表示するようになりました。`【ぷにん法帖Lv.N …】` はレベルとして分けるようになりました（内蔵では名前に残っていました）。
- 自分の書き込みの判定で、内蔵にあった「本文が書いた文で始まるか」での判定はなくなりました（Siki の本文の判定だけになります）。
- 1 番のレスに通知がないときに、内蔵は本文の末尾に区切り線を足していましたが、足さなくなりました。
- 過去ログ倉庫の一覧は、ディスクではなくメモリに覚えます（Siki を起動し直すと読み直します）。

## 開発

Node.js 20 以降が必要です。

| コマンド | 内容 |
| --- | --- |
| `npm test` | `test/` の試験を実行します。サイトと同じ形の応答を試験の中で作り、ネットワークには接続しません。 |
| `npm run typecheck` | TypeScript の型を検査します。 |
| `npm run build` | `dist/index.js` を作ります。 |
| `npm run validate` | ビルドしたうえで、package.json と `dist/index.js` を Siki と同じ規則で検査します。 |
| `npm run pack` | 配布用の `release/punipuni-<version>.siki-site.zip` を作り、SHA-256 を表示します。 |

`v1.0.0` のようなタグを push すると、GitHub Actions（`release.yml`）が zip を作って Release に添付します。新しい版は、登録一覧（[sikiapp/siki-site-plugins](https://github.com/sikiapp/siki-site-plugins)）の `index.json` の `versions` に追加します。書き込みの宣言（`siki.post`）を変えたときは、登録一覧の `post` も合わせます。

SDK は npm の [`@romtenma/siki-site-plugin-sdk`](https://www.npmjs.com/package/@romtenma/siki-site-plugin-sdk) を使います。2ch 互換の部品（`@romtenma/siki-site-plugin-sdk/bbs2ch`）、スレッドごとの名無しの名前（`ThreadPage.noname`）、HTTP/2 の停止（`siki.http2`）を扱える版の SDK が要ります。

## ライセンス

MIT
