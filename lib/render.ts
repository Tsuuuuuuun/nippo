// 描画。集めた原稿から、一覧・日ページ・検索・RSS を作る。
//   prepare()     外から要るものをそろえ、本文を HTML にする
//   renderSite()  書き出すファイルの中身を返す
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Entry } from './collect.ts'
import { messageOf } from './errors.ts'
import { highlighter } from './highlight.ts'
import { renderTokens, plain, blocks, blockOf, walk, esc, isRemote } from './markdown.ts'
import type { RenderEnv, Section } from './markdown.ts'
import { ogPng } from './og.ts'
import { dayPath, mdPath, monthPath, ogPath, yearPath } from './paths.ts'
import { imageSizeOf } from './remote.ts'
import type { Store } from './remote.ts'

export interface Config { title: string, baseUrl: string }

/** 本文を HTML にし終えた一日。ページ・検索・RSS はこれだけを受け取る */
export interface Day extends Entry { env: RenderEnv, leadHtml: string, sections: DaySection[], og: Buffer | null }
interface DaySection extends Section { headingHtml: string, bodyHtml: string }

const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay()

/* ---------------- 描画に要るものをそろえる ---------------- */

// 相対パスの画像は、原稿から見た場所（content/YYYY/MM/ の中）として扱う
const localImage = (content: string, iso: string, src: string) => path.join(content, iso.slice(0, 4), iso.slice(5, 7), decodeURI(src))
const isLocal = (src: string) => !isRemote(src) && !src.startsWith('/')

/** カードや画像の寸法を取りに行き、本文を HTML にし、OG 画像を描く */
export async function prepare(config: Config, entries: Entry[], content: string, store: Store): Promise<Day[]> {
  const cards: string[] = []
  const posts: string[] = []
  const images: string[] = []
  const langs: string[] = []
  for (const e of entries) {
    for (const t of walk(e.tokens)) {
      if (t.type === 'fence') langs.push(t.info.trim().split(/\s+/)[0])
      else if (t.type === 'image') images.push(String(t.attrGet('src') ?? ''))
      else if (t.type === 'nippo_block') {
        const b = blockOf(t)
        if (b.type === 'card') cards.push(b.url)
        else if (b.type === 'x') posts.push(b.id)
        else if (b.type === 'figure') images.push(b.src)
      }
    }
  }
  const [highlight, fonts] = await Promise.all([
    highlighter(langs),
    entries.length ? store.fonts() : null,
    store.cards.resolve(cards),
    store.posts.resolve(posts),
    store.sizes.resolve(images.filter(isRemote)),
  ])
  return entries.map((e) => {
    const env: RenderEnv = {
      highlight,
      card: store.cards.get,
      post: store.posts.get,
      asset: (src) => isLocal(src) ? monthPath(e.iso.slice(0, 7)) + src : src,
      size(src) {
        if (isRemote(src)) return store.sizes.get(src)
        if (!isLocal(src)) return null
        try { return imageSizeOf(fs.readFileSync(localImage(content, e.iso, src)), src) } catch (err) {
          console.warn(`画像の寸法: ${e.iso} の ${src}（${messageOf(err)}）`)
          return null
        }
      },
    }
    const top = Math.min(...e.tokens.filter((t) => t.type === 'heading_open' && t.level === 0).map((t) => t.markup.length))
    const ogHeadings = Number.isFinite(top)
      ? e.tokens.flatMap((t, i) =>
          t.type === 'heading_open' && t.level === 0 && t.markup.length <= top + 1
            ? [{ mark: t.markup, level: t.markup.length - top, title: plain([e.tokens[i + 1]], env) }]
            : [])
      : []
    // 本文は一度だけ HTML にし、日ページと一覧で同じものを使う
    return {
      ...e,
      env,
      leadHtml: renderTokens(e.lead, env),
      sections: e.sections.map((s) => ({ ...s, headingHtml: renderTokens(s.heading, env), bodyHtml: renderTokens(s.body, env) })),
      og: fonts && ogPng({
        site: config.title,
        iso: e.iso,
        headings: ogHeadings,
        text: ogHeadings.length ? '' : plain(blocks(e.lead)[0], env) || plain(e.lead, env),
      }, fonts, path.join(store.dir, 'og')),
    }
  })
}

// アンカーは日ページだけ。一覧では別の日の同じ見出しと id がぶつかる。
// 本文の < はすべて &lt; になっているので、この形は見出しのタグにしか現れない。
const noIds = (html: string) => html.replace(/<(h[2-6]) id="[^"]*">/g, '<$1>')

const excerpt = (e: Day) => {
  const text = plain(e.tokens, e.env)
  return text.length > 80 ? text.slice(0, 80) + '…' : text
}

/* ---------------- ページ ---------------- */

const link = (href: string, label: string) => `<a href="${esc(href)}">${esc(label)}</a>`
// 検索と日付移動。見出しの右に置き、スクリプトが動いたときだけ出す（開けない印を残さない）。
// 絵は線だけの一筆書きで、文字と同じ色と太さ
const ICON = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`
// 一日を出すページには、その日の原稿へのリンクも並べる。こちらはただのリンクなので、スクリプトがなくても出す
const tools = (markdown?: string) => '<nav class="tools" aria-label="道具">'
  + `<button class="search-open" type="button" hidden aria-label="検索" data-tip="検索（/）">${ICON('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5"/>')}</button>`
  + `<button class="jump-open" type="button" hidden aria-label="日付" data-tip="日付（d）">${ICON('<rect x="3.5" y="5" width="17" height="15.5" rx="1.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>')}</button>`
  + (markdown ? `<a href="${esc(markdown)}" aria-label="Markdown で表示" data-tip="Markdown で表示">${ICON('<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>')}</a>` : '')
  + '</nav>'
// 末尾の移動。無ければ出さない
const nav = (items: (string | undefined)[]) => {
  const list = items.filter(Boolean)
  return list.length ? `<nav class="nav" aria-label="移動">${list.join('')}</nav>` : ''
}

// 前後の日へのリンク。書いていない日は飛ばすので、行き先の日付と、その日の見出し（sections）を並べて出す。
// 年は、いまの日と違うときだけ付ける。並びは長ければ CSS で切り、矢印と日付は残す
const dayLink = (from: Day, to: Day | undefined, rel: 'prev' | 'next') => {
  if (!to) return undefined
  const date = (to.iso.slice(0, 4) === from.iso.slice(0, 4) ? to.iso.slice(5) : to.iso).replaceAll('-', '/')
  const title = to.sections.map((s) => s.title).filter(Boolean).join(' / ')
  const arrow = `<span aria-hidden="true">${rel === 'prev' ? '←' : '→'}</span>`
  const text = `<time datetime="${to.iso}">${date}</time>${title && ` <span class="nav-title">${esc(title)}</span>`}`
  const label = [rel === 'prev' ? '前の日' : '次の日', date, title].filter(Boolean).join(' ')
  return `<a class="nav-day" rel="${rel}" href="${dayPath(to.iso)}" aria-label="${esc(label)}">${rel === 'prev' ? `${arrow} ${text}` : `${text} ${arrow}`}</a>`
}

const DIALOGS = `<dialog class="search" aria-label="本文を検索"><input class="search-input" type="search" placeholder="検索" aria-label="本文を検索" autocomplete="off" autocapitalize="off" spellcheck="false"><div class="search-panel" hidden></div></dialog>
<dialog class="jump" aria-label="日付で移る"><div class="jump-head"><button class="jump-prev" type="button" aria-label="前の月">&lt;</button><a class="jump-title"></a><button class="jump-next" type="button" aria-label="次の月">&gt;</button></div><div class="jump-grid"></div></dialog>`

interface PageOptions {
  title: string
  body: string
  description?: string
  canonical?: string
  type?: 'website' | 'article'
  markdown?: string
  noindex?: boolean
  og?: string
}

function page(config: Config, { title, description, canonical, type = 'website', markdown, noindex, og = '/assets/og.png', body }: PageOptions) {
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
    `<meta property="og:image" content="${esc(config.baseUrl + og)}">`,
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    '<meta name="twitter:card" content="summary_large_image">',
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

// どのページも「nippo || 日付」で始める。サイト名はホームへのリンク。
// ホームは根で、上に辿る道が無いので、サイト名だけをただの文字で出す
const heading = (config: Config, text: string, markdown?: string) =>
  `<header class="head"><h1><a class="site" href="/">${esc(config.title)}</a> <span class="bar" aria-hidden="true">||</span> ${text}</h1>${tools(markdown)}</header>`
const rootHeading = (config: Config, markdown?: string) => `<header class="head"><h1><span class="site">${esc(config.title)}</span></h1>${tools(markdown)}</header>`

// 日付は「2026 / 12 / 31」と区切り、いま居る段より上をリンクにする。見出しがそのまま、ここまでの道になる。
// 日ページなら年と月が、月ページなら年がリンク。年ページはただの文字。
const SEP = ' <span class="bar" aria-hidden="true">/</span> '
const trail = (key: string) => {
  const parts = key.split('-')
  const hrefs = [yearPath(parts[0]), monthPath(parts.slice(0, 2).join('-'))]
  return parts.map((p, i) => i < parts.length - 1 ? link(hrefs[i], p) : esc(p)).join(SEP)
}

// 日ページ。ホームにも、いちばん新しい日を同じ中身で出す。
// ホームの見出しはサイト名だけにし、日付は本文の頭の行（一覧の行と同じ形）にして、その日のページへのリンクにする
function dayPage(config: Config, entries: Day[], i: number, home = false) {
  const e = entries[i]
  const date = `<time datetime="${e.iso}">${home ? e.iso.split('-').join(SEP) : trail(e.iso)}</time>`
  const head = home
    ? `${rootHeading(config, mdPath(e.iso))}\n<p class="date"><a class="row-date" href="${dayPath(e.iso)}"><span class="bar" aria-hidden="true">||</span> ${date}</a></p>`
    : heading(config, date, mdPath(e.iso))
  const main = e.leadHtml + e.sections.map((s) => `<section>\n${s.headingHtml}${s.bodyHtml}</section>\n`).join('')
  return page(config, {
    title: home ? config.title : `${e.iso} | ${config.title}`,
    description: excerpt(e),
    canonical: home ? '/' : dayPath(e.iso),
    type: home ? 'website' : 'article',
    markdown: mdPath(e.iso),
    // SNS は画像を URL ごとに覚えるので、書き足して絵が変わったら URL も変える
    og: e.og ? `${ogPath(e.iso)}?v=${createHash('sha256').update(e.og).digest('hex').slice(0, 8)}` : undefined,
    body: `<main class="day" data-w="${weekday(e.iso)}">
${head}
${main}</main>
${nav([
    dayLink(e, entries[i - 1], 'prev'),
    dayLink(e, entries[i + 1], 'next'),
  ])}`,
  })
}

const fold = (summary: string, body: string) => `<details><summary>${summary}</summary>\n<div class="fold">${body}</div></details>\n`

// 一覧の一日ぶん。見出しがあれば見出しごとに、無ければ最初の段落で折りたたむ。
// 見出しのある日の冒頭の文章は、一覧には出さない。
function listDay(e: Day) {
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

function monthPage(config: Config, entries: Day[], months: string[], key: string) {
  const i = months.indexOf(key)
  const rows = entries.filter((e) => e.iso.startsWith(key)).reverse()
  return page(config, {
    title: `${key} | ${config.title}`,
    canonical: monthPath(key),
    body: `<main class="list">
${heading(config, trail(key))}
${rows.map(listDay).join('\n')}
</main>
${nav([
    months[i - 1] && link(monthPath(months[i - 1]), months[i - 1]),
    months[i + 1] && link(monthPath(months[i + 1]), months[i + 1]),
  ])}`,
  })
}

// 年の一覧。月ごとに一行で、その月の日を暦の順に並べる。行の形は月の一覧と同じ。
function yearPage(config: Config, entries: Day[], months: string[], years: string[], year: string) {
  const i = years.indexOf(year)
  const rows = months.filter((m) => m.startsWith(year)).reverse().map((m) => `<section class="row">
<a class="row-date" href="${monthPath(m)}" aria-label="${m}"><span class="bar" aria-hidden="true">||</span> ${m.slice(5)}</a>
<div class="row-body days">${entries.filter((e) => e.iso.startsWith(m)).map((e) => `<a href="${dayPath(e.iso)}" aria-label="${e.iso}">${e.iso.slice(8)}</a>`).join(' ')}</div>
</section>`)
  return page(config, {
    title: `${year} | ${config.title}`,
    canonical: yearPath(year),
    body: `<main class="list">
${heading(config, trail(year))}
${rows.join('\n')}
</main>
${nav([
    years[i - 1] && link(yearPath(years[i - 1]), years[i - 1]),
    years[i + 1] && link(yearPath(years[i + 1]), years[i + 1]),
  ])}`,
  })
}

// 日報が一つもないときのホーム
const emptyPage = (config: Config) => page(config, {
  title: config.title,
  body: `<main class="day">${rootHeading(config)}\n<p>まだ日報がない。</p></main>`,
})

const notFoundPage = (config: Config) => page(config, {
  title: `404 | ${config.title}`,
  noindex: true,
  body: `<main class="day">${heading(config, '404')}\n<p>そのページはない。</p></main>`,
})

/* ---------------- 検索・RSS ---------------- */

// 一件が一つの見出し。冒頭の文章や見出しのない日は、見出しなしの一件にする。新しい日から並べる。
function searchIndex(entries: Day[]) {
  // assets/search.js が読む形
  const rows: { d: string, h: string, a: string, t: string }[] = []
  for (const e of [...entries].reverse()) {
    const lead = plain(e.lead, e.env)
    if (lead) rows.push({ d: e.iso, h: '', a: '', t: lead })
    for (const s of e.sections) rows.push({ d: e.iso, h: s.title, a: s.id, t: plain(s.body, e.env) })
  }
  return JSON.stringify(rows)
}

function feed(config: Config, entries: Day[]) {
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

/* ---------------- 書き出すもの ---------------- */

/** サイトに置くページとデータを全部作る。名前は site/ からのパス。ファイルには書かない */
export function renderSite(config: Config, entries: Day[], months: string[]): [name: string, data: string | Buffer][] {
  const years = [...new Set(months.map((m) => m.slice(0, 4)))]
  return [
    ...years.map((y): [string, string] => [yearPath(y) + 'index.html', yearPage(config, entries, months, years, y)]),
    ...months.map((key): [string, string] => [monthPath(key) + 'index.html', monthPage(config, entries, months, key)]),
    ...entries.map((e, i): [string, string] => [dayPath(e.iso) + 'index.html', dayPage(config, entries, i)]),
    ...entries.flatMap((e): [string, Buffer][] => e.og ? [[ogPath(e.iso), e.og]] : []),
    // 原稿は読んだバイト列をそのまま置く
    ...entries.map((e): [string, Buffer] => [mdPath(e.iso), e.raw]),
    ['index.html', entries.length ? dayPage(config, entries, entries.length - 1, true) : emptyPage(config)],
    ['404.html', notFoundPage(config)],
    ['feed.xml', feed(config, entries)],
    ['search.json', searchIndex(entries)],
    ['days.json', JSON.stringify(entries.map((e) => e.iso))],
  ]
}
