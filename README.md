# nippo

一日一枚の日報。

## quick start

Node.js 22.18 以上が要る（`.ts` をそのまま実行する）。

```sh
pnpm install
pnpm ref     # 見本（ref/）を http://localhost:8890 で見る。content/ には触らない
pnpm dev     # 自分の日報を http://localhost:8889 で見る・書く
```

## 書く

どれで書いても同じファイルになる。

- `npm run dev` の画面で、右下の `＋`（または `n`）を押す。`⌘/Ctrl + Enter` で保存。書く画面が出るのは手元だけで、公開したサイトには入らない
- `npm run new "今日やったこと。"` で今日の分に足す。日付は `npm run new -- -d 2026-12-29 "昨日の分"`
- `content/2026/12/30.md` をエディタで直接書く

ひな形はない。

| 書き方 | 出方 |
| --- | --- |
| 段落・見出し・箇条書き・引用・`---` | 記号を残して出る。HTML は文字として出る |
| ` ```js ` などのコード | Shiki の `github-light` で色分けする。知らない言語名は色なし |
| 表 | 列の間の `\|` と見出しの下の `---` を残す。両端の `\|` は、書いても書かなくても出ない |
| URL だけの行 | リンクカード。情報が取れなければ、ただのリンク |
| YouTube / X の URL だけの行 | 埋め込み |
| `![説明](30.jpg)` | 写真。原稿と同じ月フォルダに置くか、書く画面の「写真」で R2 に置く |

月の一覧は、その日の**いちばん浅い見出し**ごとに折りたたむ。見出しより前の文は一覧に出ず、日ページにだけ出る。

検索は `/`、日付は `d`。

## 公開する

Cloudflare Workers に置く。

1. `site.config.json` の `baseUrl` を公開する URL に直す
2. `.env.example` を `.env` に写して値を入れる。日記サイトの `.env` はコピーしない
3. `npm run build && node scripts/deploy.ts --dry-run` で、送るファイルを見る（通信しない）
4. `npm run deploy`

独自ドメインは、Cloudflare の画面で Worker に付ける。

同じ名前の、nippo ではない Worker があるときは、公開を止める。`--force` は上書きしてよいときだけ使う。Worker 名を `hibi` にはできない。

## 公開する前に知っておくこと

- **原稿は `/2026/12/30.md` でそのまま公開される。** 画面に出ない部分も読める
- リポジトリを公開すると、公開前に push した日報も、消した日報の履歴も読める
- YouTube と X の埋め込みは、見る人のブラウザから各サービスへ通信する。閉じた見出しの中は、開くまで読み込まない
- 文字は Google Fonts から読む

## 中身

- `build.ts` … 原稿 → `site/`。`lib/` の各部をつなぐ
- `lib/` … 原稿を集める（`collect`）、ページを作る（`render`）、確認サーバ（`server`）、Markdown、コードの色分け、カードと埋め込みの取得（`.cache/` に覚える）
- `assets/` … 公開するサイトの CSS・JS・アイコン
- `scripts/` … 公開、書く画面、`new`、`ref`
- `test/` … `npm test`（型の検査もここで走る。それだけなら `npm run check`）

Node は型を読み飛ばすだけで、間違っていても動く。直したら `npm test` を通す。ブラウザに配る `assets/*.js` と `scripts/edit.js` は、変換せずに置くので `.js` のまま検査する。
