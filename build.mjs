// 静的サイトジェネレータ。content/YYYY/MM/DD.md を読み、site/ に一覧・日ページ・原稿の写し・RSS を書き出す。
// `node build.mjs` で一回ビルド、`node build.mjs --watch` で監視ビルド＋確認サーバ。
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse, renderTokens, plain, blocks, walk, esc } from './lib/markdown.mjs'
import { highlighter } from './lib/highlight.mjs'
import { remote, imageSizeOf } from './lib/remote.mjs'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
// 既定は content/ → site/。npm run ref とテストは環境変数で別のディレクトリを指す
const CONTENT = path.resolve(ROOT, process.env.NIPPO_CONTENT || 'content')
const OUT = path.resolve(ROOT, process.env.NIPPO_OUT || 'site')
const store = remote(path.resolve(ROOT, process.env.NIPPO_CACHE || '.cache'))
let config // build() のたびに site.config.json から読み直す

const rel = (p) => p.startsWith(ROOT + path.sep) ? path.relative(ROOT, p) : p
const isRemote = (s) => /^https?:\/\//.test(s)
const dayPath = (iso) => `/${iso.replaceAll('-', '/')}/`
const monthPath = (key) => `/${key.replace('-', '/')}/`
const mdPath = (iso) => `/${iso.replaceAll('-', '/')}.md`
const weekday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay()
const realDate = (iso) => {
  const d = new Date(`${iso}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso
}

/* ---------------- 原稿を集める ---------------- */

const subdirs = (dir, re) => fs.existsSync(dir)
  ? fs.readdirSync(dir).filter((f) => re.test(f) && fs.statSync(path.join(dir, f)).isDirectory()).sort() : []

function* monthDirs() {
  for (const y of subdirs(CONTENT, /^\d{4}$/)) {
    for (const m of subdirs(path.join(CONTENT, y), /^\d{2}$/)) yield { key: `${y}-${m}`, dir: path.join(CONTENT, y, m) }
  }
}

// 古い日から並べる。新しい順が要る一覧・検索・RSS は、使う側で反転する。
function collect() {
  const entries = []
  for (const { key, dir } of monthDirs()) {
    for (const f of fs.readdirSync(dir).sort()) {
      if (!f.endsWith('.md') || f.startsWith('.')) continue
      const iso = `${key}-${f.slice(0, -3)}`
      if (!/^\d{2}\.md$/.test(f) || !realDate(iso)) {
        console.warn(`content: ${key.replace('-', '/')}/${f} は日付として読めないので飛ばす`)
        continue
      }
      const raw = fs.readFileSync(path.join(dir, f))
      if (!raw.toString('utf8').trim()) continue // 空のファイルは、まだ書いていない日
      entries.push({ iso, raw, ...parse(raw.toString('utf8')) })
    }
  }
  return entries
}

/* ---------------- 描画に要るものをそろえる ---------------- */

// 相対パスの画像は、原稿から見た場所（content/YYYY/MM/ の中）として扱う
const localImage = (iso, src) => path.join(CONTENT, iso.slice(0, 4), iso.slice(5, 7), decodeURI(src))
const isLocal = (src) => !isRemote(src) && !src.startsWith('/')

async function prepare(entries) {
  const cards = []
  const posts = []
  const images = []
  const langs = []
  for (const e of entries) {
    for (const t of walk(e.tokens)) {
      if (t.type === 'fence') langs.push(t.info.trim().split(/\s+/)[0])
      else if (t.type === 'image') images.push(t.attrGet('src'))
      else if (t.type === 'nippo_block') {
        if (t.meta.type === 'card') cards.push(t.meta.url)
        else if (t.meta.type === 'x') posts.push(t.meta.id)
        else if (t.meta.type === 'figure') images.push(t.meta.src)
      }
    }
  }
  const [highlight] = await Promise.all([
    highlighter(langs),
    store.cards.resolve(cards),
    store.posts.resolve(posts),
    store.sizes.resolve(images.filter(isRemote)),
  ])
  for (const e of entries) {
    e.env = {
      highlight,
      card: store.cards.get,
      post: store.posts.get,
      asset: (src) => isLocal(src) ? monthPath(e.iso.slice(0, 7)) + src : src,
      size(src) {
        if (isRemote(src)) return store.sizes.get(src)
        if (!isLocal(src)) return null
        try { return imageSizeOf(fs.readFileSync(localImage(e.iso, src)), src) } catch (err) {
          console.warn(`画像の寸法: ${e.iso} の ${src}（${err.message}）`)
          return null
        }
      },
    }
    // 本文は一度だけ HTML にし、日ページと一覧で同じものを使う
    e.leadHtml = renderTokens(e.lead, e.env)
    for (const s of e.sections) {
      s.headingHtml = renderTokens(s.heading, e.env)
      s.bodyHtml = renderTokens(s.body, e.env)
    }
  }
}

// アンカーは日ページだけ。一覧では別の日の同じ見出しと id がぶつかる。
// 本文の < はすべて &lt; になっているので、この形は見出しのタグにしか現れない。
const noIds = (html) => html.replace(/<(h[2-6]) id="[^"]*">/g, '<$1>')

const excerpt = (e) => {
  const text = plain(e.tokens, e.env)
  return text.length > 80 ? text.slice(0, 80) + '…' : text
}

/* ---------------- ページ ---------------- */

const link = (href, label) => `<a href="${esc(href)}">${esc(label)}</a>`
// 検索と日付移動はスクリプトが動いたときだけ出す（開けない語を残さない）
const TOOLS = '<button class="search-open" type="button" hidden>検索</button><button class="jump-open" type="button" hidden>日付</button>'
const nav = (items) => `<nav class="nav" aria-label="移動">${items.filter(Boolean).join('')}${TOOLS}</nav>`

const DIALOGS = `<dialog class="search" aria-label="本文を検索"><input class="search-input" type="search" placeholder="検索" aria-label="本文を検索" autocomplete="off" autocapitalize="off" spellcheck="false"><div class="search-panel" hidden></div></dialog>
<dialog class="jump" aria-label="日付で移る"><div class="jump-head"><button class="jump-prev" type="button" aria-label="前の月">&lt;</button><a class="jump-title"></a><button class="jump-next" type="button" aria-label="次の月">&gt;</button></div><div class="jump-grid"></div></dialog>`

function page({ title, description, canonical, type = 'website', markdown, noindex, body }) {
  const url = canonical && config.baseUrl + canonical
  const head = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(title)}</title>`,
    description && `<meta name="description" content="${esc(description)}">`,
    noindex && '<meta name="robots" content="noindex">',
    url && `<link rel="canonical" href="${esc(url)}">`,
    `<meta property="og:site_name" content="${esc(config.title)}">`,
    `<meta property="og:type" content="${type}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    description && `<meta property="og:description" content="${esc(description)}">`,
    url && `<meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:image" content="${esc(config.baseUrl)}/assets/og.png">`,
    '<link rel="icon" type="image/svg+xml" href="/assets/favicon.svg">',
    '<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">',
    `<link rel="alternate" type="application/rss+xml" title="${esc(config.title)}" href="/feed.xml">`,
    markdown && `<link rel="alternate" type="text/markdown" href="${esc(markdown)}">`,
    '<link rel="preconnect" href="https://fonts.googleapis.com">',
    '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
    '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=M+PLUS+1+Code:wght@400;700&display=swap">',
    '<link rel="stylesheet" href="/assets/style.css">',
    '<script src="/assets/search.js" defer></script>',
    '<script src="/assets/jump.js" defer></script>',
    body.includes(' data-x="') && '<script src="/assets/embed.js" defer></script>',
  ].filter(Boolean).join('\n')
  return `<!DOCTYPE html>
<html lang="ja">
<head>
${head}
</head>
<body>
<div class="wrap">
${body}
</div>
${DIALOGS}
</body>
</html>
`
}

function dayPage(entries, i) {
  const e = entries[i]
  const month = e.iso.slice(0, 7)
  const main = e.leadHtml + e.sections.map((s) => `<section>\n${s.headingHtml}${s.bodyHtml}</section>\n`).join('')
  return page({
    title: `${e.iso} | ${config.title}`,
    description: excerpt(e),
    canonical: dayPath(e.iso),
    type: 'article',
    markdown: mdPath(e.iso),
    body: `<main class="day" data-w="${weekday(e.iso)}">
<h1><span class="bar" aria-hidden="true">||</span> <time datetime="${e.iso}">${e.iso}</time></h1>
${main}</main>
${nav([
    entries[i - 1] && link(dayPath(entries[i - 1].iso), '前の日'),
    entries[i + 1] && link(dayPath(entries[i + 1].iso), '次の日'),
    link(monthPath(month), month),
    link(mdPath(e.iso), `${e.iso.slice(8)}.md`),
  ])}`,
  })
}

const fold = (summary, body) => `<details><summary>${summary}</summary>\n<div class="fold">${body}</div></details>\n`

// 一覧の一日ぶん。見出しがあれば見出しごとに、無ければ最初の段落で折りたたむ。
// 見出しのある日の冒頭の文章は、一覧には出さない。
function listDay(e) {
  let html
  if (e.sections.length) {
    html = e.sections.map((s) => {
      const h = noIds(s.headingHtml).trim()
      return s.body.length ? fold(h, noIds(s.bodyHtml)) : `<div class="nofold">${h}</div>\n`
    }).join('')
  } else {
    const [first, ...rest] = blocks(e.lead)
    if (!rest.length) html = e.leadHtml
    else if (first[0].type === 'paragraph_open') html = fold(renderTokens([first[1]], e.env), renderTokens(rest.flat(), e.env))
    else html = fold(esc(excerpt(e)), e.leadHtml)
  }
  return `<section class="row" data-w="${weekday(e.iso)}">
<a class="row-date" href="${dayPath(e.iso)}" aria-label="${e.iso}"><span class="bar" aria-hidden="true">||</span> ${e.iso.slice(8)}</a>
<div class="row-body">${html}</div>
</section>`
}

function monthPage(entries, months, key) {
  const i = months.indexOf(key)
  const rows = entries.filter((e) => e.iso.startsWith(key)).reverse()
  return page({
    title: `${key} | ${config.title}`,
    canonical: monthPath(key),
    body: `<main class="list">
<h1>${key}</h1>
${rows.map(listDay).join('\n')}
</main>
${nav([
    months[i - 1] && link(monthPath(months[i - 1]), months[i - 1]),
    months[i + 1] && link(monthPath(months[i + 1]), months[i + 1]),
  ])}`,
  })
}

const messagePage = (title, text, noindex) => page({
  title: `${title} | ${config.title}`,
  noindex,
  body: `<main class="day"><h1>${esc(title)}</h1>\n<p>${text}</p></main>`,
})

/* ---------------- 検索・RSS ---------------- */

// 一件が一つの見出し。冒頭の文章や見出しのない日は、見出しなしの一件にする。新しい日から並べる。
function searchIndex(entries) {
  const rows = []
  for (const e of [...entries].reverse()) {
    const lead = plain(e.lead, e.env)
    if (lead) rows.push({ d: e.iso, h: '', a: '', t: lead })
    for (const s of e.sections) rows.push({ d: e.iso, h: s.title, a: s.id, t: plain(s.body, e.env) })
  }
  return JSON.stringify(rows)
}

function feed(entries) {
  const items = [...entries].reverse().slice(0, 30).map((e) => `  <item>
    <title>${esc([e.iso, e.sections.map((s) => s.title).join('、')].filter(Boolean).join(' '))}</title>
    <link>${esc(config.baseUrl + dayPath(e.iso))}</link>
    <guid>${esc(config.baseUrl + dayPath(e.iso))}</guid>
    <description>${esc(excerpt(e))}</description>
    <pubDate>${new Date(`${e.iso}T00:00:00+09:00`).toUTCString()}</pubDate>
  </item>`).join('\n')
  // XML に置けない制御文字が原稿に混じっても、RSS 全体が読めなくならないように落とす
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
  <title>${esc(config.title)}</title>
  <link>${esc(config.baseUrl)}/</link>
  <description>${esc(config.title)}</description>
  <language>ja</language>
${items}
</channel>
</rss>
`.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
}

/* ---------------- ビルド ---------------- */

function write(name, data) {
  const file = path.join(OUT, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
}

function copyTree(from, to, skip = () => false) {
  for (const f of fs.readdirSync(from, { recursive: true })) {
    const file = path.join(from, f)
    if (path.basename(f).startsWith('.') || skip(f) || !fs.statSync(file).isFile()) continue
    write(path.join(to, f), fs.readFileSync(file))
  }
}

async function build() {
  const started = performance.now()
  config = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'))
  config.baseUrl = String(config.baseUrl || '').replace(/\/+$/, '')

  const entries = collect()
  await prepare(entries)
  const months = [...new Set(entries.map((e) => e.iso.slice(0, 7)))]

  // ここまでで失敗したら、前の site/ はそのまま残る
  const pages = [
    ...months.map((key) => [monthPath(key) + 'index.html', monthPage(entries, months, key)]),
    ...entries.map((e, i) => [dayPath(e.iso) + 'index.html', dayPage(entries, i)]),
    // 原稿は読んだバイト列をそのまま置く
    ...entries.map((e) => [mdPath(e.iso), e.raw]),
    ['index.html', months.length ? monthPage(entries, months, months.at(-1)) : messagePage(config.title, 'まだ日報がない。')],
    ['404.html', messagePage('404', `そのページはない。${link('/', '一覧へ')}`, true)],
    ['feed.xml', feed(entries)],
    ['search.json', searchIndex(entries)],
    ['days.json', JSON.stringify(entries.map((e) => e.iso))],
  ]
  fs.rmSync(OUT, { recursive: true, force: true })
  for (const [name, data] of pages) write(name, data)
  copyTree(path.join(ROOT, 'assets'), 'assets')
  // 原稿の隣に置いた画像など。.md は上で書いたものだけを出す
  for (const { key, dir } of monthDirs()) copyTree(dir, monthPath(key), (f) => f.endsWith('.md'))

  console.log(`built: ${entries.length} days, ${months.length} months → ${rel(OUT)}/ (${(performance.now() - started).toFixed(0)}ms)`)
}

const watching = process.argv.includes('--watch')
// 監視中は、最初の原稿が壊れていてもサーバは立てる（直せば次のビルドで出る）
if (watching) await build().catch((e) => console.error('build error:', e.message))
else await build()

/* ---------------- 監視と確認サーバ ---------------- */

if (watching) {
  // 変更を 100ms でまとめて作り直す。書く画面はこの完了を待ってから保存を返す。
  // ビルドは重ねない。走っている間に来た分は、終わってからもう一度走らせる。
  let timer = null
  let waiting = []
  let chain = Promise.resolve()
  const rebuild = () => new Promise((resolve, reject) => {
    waiting.push({ resolve, reject })
    clearTimeout(timer)
    timer = setTimeout(() => {
      const done = waiting
      waiting = []
      chain = chain.then(build).then(
        () => done.forEach((w) => w.resolve()),
        (e) => { console.error('build error:', e.message); done.forEach((w) => w.reject(e)) },
      )
    }, 100)
  })
  fs.mkdirSync(CONTENT, { recursive: true })
  for (const target of [CONTENT, path.join(ROOT, 'assets'), path.join(ROOT, 'site.config.json')]) {
    fs.watch(target, { recursive: true }, () => { rebuild().catch(() => {}) })
  }

  // 書く画面は確認サーバのときだけ積み、手元から開いた HTML にだけ差し込む。site/ には書かない。
  const { editorHandler, local, INJECT } = await import('./scripts/editor.mjs')
  const canDeploy = !process.env.NIPPO_CONTENT && !process.env.NIPPO_OUT
  const editor = editorHandler({
    content: CONTENT, root: ROOT, rebuild, canDeploy,
    measureImage: imageSizeOf,
    rememberImageSize: store.sizes.set,
  })
  const MIME = {
    '.html': 'text/html; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
    '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.xml': 'application/xml',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  }
  const port = Number(process.env.PORT) || 8889
  http.createServer(async (req, res) => {
    let url
    try { url = decodeURIComponent(new URL(req.url, 'http://localhost').pathname) } catch { res.writeHead(400).end(); return }
    if (await editor(req, res, url)) return
    let file = path.normalize(path.join(OUT, url))
    if (!file.startsWith(OUT + path.sep) && file !== OUT) { res.writeHead(403).end(); return }
    let code = 200
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      // 公開先と同じく、末尾の / を補う
      if (!url.endsWith('/')) { res.writeHead(307, { Location: encodeURI(url) + '/' }).end(); return }
      file = path.join(file, 'index.html')
    }
    if (!fs.existsSync(file)) { file = path.join(OUT, '404.html'); code = 404 }
    if (!fs.existsSync(file)) { res.writeHead(503, { 'Content-Type': MIME['.txt'] }).end('ビルドできていない'); return }
    let data = fs.readFileSync(file)
    if (path.extname(file) === '.html' && local(req)) data = String(data).replace(/<\/body>/i, () => INJECT + '</body>')
    res.writeHead(code, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(data)
  }).listen(port, () => console.log(`watching ${rel(CONTENT)}/ — http://localhost:${port}`))
}
