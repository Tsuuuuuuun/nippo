// Markdown → HTML。書いた記号を消さずに残すのがこのサイトの見た目なので、
// markdown-it の描画規則を差し替えて、記号を <span class="m"> として出す。
//
// 流れは三段。
//   parse()          原稿をトークンにし、いちばん浅い見出しで区切る
//   （build.mjs がリンクカードや画像の寸法を取りに行き、トークンに結果を書き込む）
//   renderTokens()   HTML にする。日ページと一覧は同じ HTML を使う
import MarkdownIt from 'markdown-it'

export const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const mark = (s) => `<span class="m">${esc(s)}</span>`
const isRemote = (s) => /^https?:\/\//.test(s)

const md = new MarkdownIt({ html: false, linkify: true, breaks: true })
// build.mjs や README.md まで URL と見なさないよう、https:// から書いたものだけを拾う
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false })
// 「文章の次の行に ---」を見出しにしない。このサイトの見出しは # だけ
md.disable('lheading')

/* ---------------- URL だけの行・画像だけの行をブロックにする ---------------- */

export const youtubeId = (s) =>
  s.match(/^https?:\/\/(?:youtu\.be\/|(?:www\.|m\.|music\.)?youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|live\/|embed\/|v\/))([\w-]{11})(?![\w-])/)?.[1] || ''
export const tweetId = (s) =>
  s.match(/^https?:\/\/(?:www\.|mobile\.)?(?:twitter|x)\.com\/[^/]+\/status(?:es)?\/(\d+)/)?.[1] || ''

function lineBlock(line) {
  const kids = line.filter((t) => !(t.type === 'text' && !t.content.trim()))
  if (kids.length === 1 && kids[0].type === 'image') {
    return { type: 'figure', src: kids[0].attrGet('src'), alt: kids[0].content }
  }
  if (kids.length === 3 && kids[0].type === 'link_open' && kids[0].info === 'auto') {
    const url = kids[0].attrGet('href')
    if (!isRemote(url)) return null
    if (youtubeId(url)) return { type: 'youtube', url, id: youtubeId(url) }
    if (tweetId(url)) return { type: 'x', url, id: tweetId(url) }
    if (/\.(?:jpe?g|png)(?:[?#]|$)/i.test(url)) return { type: 'figure', src: url, alt: '' }
    return { type: 'card', url }
  }
  return null
}

// 段落を行ごとに見て、一行まるごと URL か画像ならそこだけブロックとして抜き出す。
// 箇条書きや引用の中は文章の一部なので、いちばん外側の段落だけを対象にする。
md.core.ruler.push('blocks', (state) => {
  const out = []
  for (let i = 0; i < state.tokens.length; i++) {
    const open = state.tokens[i]
    if (open.type !== 'paragraph_open' || open.level !== 0) { out.push(open); continue }
    const inline = state.tokens[i + 1]
    const close = state.tokens[i + 2]
    i += 2
    const lines = [[]]
    for (const t of inline.children) {
      if (t.type === 'softbreak' || t.type === 'hardbreak') lines.push([])
      else lines.at(-1).push(t)
    }
    let text = []
    const flush = () => {
      if (!text.length) return
      const t = new state.Token('inline', '', 0)
      t.level = 1
      t.children = text.flatMap((l, n) => n ? [new state.Token('softbreak', 'br', 0), ...l] : l)
      t.content = text.map((l) => l.map((x) => x.content).join('')).join('\n')
      out.push(open, t, close)
      text = []
    }
    for (const line of lines) {
      const block = lineBlock(line)
      if (!block) { text.push(line); continue }
      flush()
      const t = new state.Token('nippo_block', '', 0)
      t.block = true
      t.meta = block
      out.push(t)
    }
    flush()
  }
  state.tokens = out
})

/* ---------------- 描画 ---------------- */

const r = md.renderer.rules
const attr = (t, name) => esc(t.attrGet(name) ?? '')

// 日付が h1 なので、本文の見出しは一段下げる。見た目は記号の数だけが違う
const hTag = (t) => 'h' + Math.min(6, Number(t.tag.slice(1)) + 1)
r.heading_open = (ts, i) => `<${hTag(ts[i])}${ts[i].attrGet('id') ? ` id="${attr(ts[i], 'id')}"` : ''}>${mark(ts[i].markup)} `
r.heading_close = (ts, i) => `</${hTag(ts[i])}>\n`

r.list_item_open = (ts, i) => `<li>${mark(ts[i].info + ts[i].markup)}<div>`
r.list_item_close = () => '</div></li>\n'

for (const tag of ['strong', 'em', 's']) {
  r[`${tag}_open`] = (ts, i) => `<${tag}>${mark(ts[i].markup)}`
  r[`${tag}_close`] = (ts, i) => `${mark(ts[i].markup)}</${tag}>`
}
r.code_inline = (ts, i) => `<code>${mark(ts[i].markup)}${esc(ts[i].content)}${mark(ts[i].markup)}</code>`

r.fence = (ts, i, o, env) => {
  const t = ts[i]
  const lang = t.info.trim().split(/\s+/)[0]
  return `<pre>${mark(t.markup + t.info.trim())}\n<code>${env.highlight(t.content.replace(/\n$/, ''), lang)}</code>\n${mark(t.markup)}</pre>\n`
}
r.code_block = (ts, i) => `<pre><code>${esc(ts[i].content.replace(/\n$/, ''))}</code></pre>\n`
r.hr = (ts, i) => `<div class="hr" role="separator">${mark(ts[i].markup)}</div>\n`

r.table_open = () => '<div class="table"><table>\n'
r.table_close = () => '</table></div>\n'
// 短いセルは途中で折り返さない。長いセルは、つぶれない幅を残して折り返す（半角で数える）
const cellWidth = (t) => [...plainInline(t)].reduce((n, c) => n + (c.codePointAt(0) > 0xff ? 2 : 1), 0)
r.td_open = (ts, i, o, env, self) => {
  const w = cellWidth(ts[i + 1])
  if (w) ts[i].attrSet('class', w <= 20 ? 'short' : 'long')
  return self.renderToken(ts, i, o)
}

r.link_open = (ts, i) => {
  const href = ts[i].attrGet('href')
  return `<a href="${esc(href)}"${isRemote(href) ? ' target="_blank" rel="noopener"' : ''}>`
}

const img = (src, alt, env, extra = '') => {
  const url = env.asset(src)
  const size = env.size(src)
  const dim = size ? ` width="${size.w}" height="${size.h}"` : ''
  return `<img src="${esc(url)}"${dim} alt="${esc(alt)}" loading="lazy" decoding="async"${extra}>`
}
r.image = (ts, i, o, env) => img(ts[i].attrGet('src'), ts[i].content, env)

const src = (url) => `<a class="src" href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a>`
r.nippo_block = (ts, i, o, env) => {
  const b = ts[i].meta
  switch (b.type) {
    case 'figure':
      return `<figure>${img(b.src, b.alt, env)}${b.alt ? `<figcaption>${esc(b.alt)}</figcaption>` : ''}</figure>\n`
    case 'youtube':
      // referrerpolicy が無いと、YouTube 側が埋め込み元を確かめられず再生を断ることがある
      return `<div class="embed"><iframe class="yt" src="https://www.youtube-nocookie.com/embed/${esc(b.id)}" title="YouTube" loading="lazy"` +
        ` referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; clipboard-write; encrypted-media; picture-in-picture; web-share" allowfullscreen></iframe>${src(b.url)}</div>\n`
    case 'x': {
      // HTML に入るのは文字のほう。埋め込みは読み込めたときだけ assets/embed.js が差し替える。
      const p = env.post(b.id)
      if (!p?.text) return `<div class="embed x" data-x="${esc(b.id)}"><div class="x-text">${src(b.url)}</div></div>\n`
      const head = ['X', p.handle, p.date].filter(Boolean).join(' ')
      return `<div class="embed x" data-x="${esc(b.id)}"><blockquote class="x-text" cite="${esc(b.url)}"><span class="x-head">${esc(head)}</span>` +
        `${esc(p.text).replace(/\n/g, '<br>')}${p.media ? '<span class="x-head">画像・動画あり</span>' : ''}</blockquote>${src(b.url)}</div>\n`
    }
    case 'card': {
      const c = env.card(b.url)
      const link = `href="${esc(b.url)}" target="_blank" rel="noopener"`
      if (!c?.title) return `<p><a ${link}>${esc(b.url)}</a></p>\n`
      const pic = c.image
        ? `<span class="card-img"><img src="${esc(c.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></span>` : ''
      return `<div class="card"><a class="card-main" ${link}>${pic}<span class="card-text"><strong>${esc(c.title)}</strong>` +
        `${c.desc ? `<span>${esc(c.desc)}</span>` : ''}</span></a>${src(b.url)}</div>\n`
    }
  }
}

/* ---------------- 原稿を読む ---------------- */

const plainInline = (t) => (t.children || [])
  .map((c) => c.type === 'softbreak' || c.type === 'hardbreak' ? ' ' : c.content).join('')

// 見出しの文字をそのままアンカーにする。空白だけ - に替え、同じ見出しが二つあれば番号を足す
function slugger() {
  const seen = new Map()
  return (title) => {
    const base = title.trim().replace(/[\s"'<>#%&?]+/g, '-').replace(/^-+|-+$/g, '') || 'section'
    const n = (seen.get(base) || 0) + 1
    seen.set(base, n)
    return n === 1 ? base : `${base}-${n}`
  }
}

/** 原稿を { lead, sections } にする。lead は最初の見出しより前。sections は折りたたみの単位。 */
export function parse(source) {
  const tokens = md.parse(source, {})
  const slug = slugger()
  let top = Infinity
  tokens.forEach((t, i) => {
    if (t.type !== 'heading_open') return
    t.attrSet('id', slug(plainInline(tokens[i + 1])))
    if (t.level === 0) top = Math.min(top, t.markup.length)
  })
  const lead = []
  const sections = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type === 'heading_open' && t.level === 0 && t.markup.length === top) {
      sections.push({
        id: t.attrGet('id'),
        title: plainInline(tokens[i + 1]).trim(),
        heading: tokens.slice(i, i + 3),
        body: [],
      })
      i += 2
      continue
    }
    (sections.at(-1)?.body ?? lead).push(t)
  }
  return { tokens, lead, sections }
}

export const renderTokens = (tokens, env) => md.renderer.render(tokens, md.options, env)

/** 入れ子の子トークンも含めて全部たどる */
export function* walk(tokens) {
  for (const t of tokens) {
    yield t
    if (t.children) yield* walk(t.children)
  }
}

/** 検索と抜粋に使う、読める文字だけの一本 */
export function plain(tokens, env) {
  const out = []
  for (const t of tokens) {
    if (t.type === 'inline') out.push(plainInline(t))
    else if (t.type === 'fence' || t.type === 'code_block') out.push(t.content)
    else if (t.type === 'nippo_block') {
      const b = t.meta
      if (b.type === 'figure') out.push(b.alt)
      else if (b.type === 'x') out.push(env.post(b.id)?.text || b.url)
      else if (b.type === 'card') out.push([env.card(b.url)?.title, env.card(b.url)?.desc, b.url].filter(Boolean).join(' '))
      else out.push(b.url)
    }
  }
  return out.join(' ').replace(/\s+/g, ' ').trim()
}

/** いちばん外側のブロックごとに分ける（見出しのない日を、最初の段落と残りに分けるため） */
export function blocks(tokens) {
  const out = []
  let depth = 0
  for (const t of tokens) {
    if (depth === 0) out.push([])
    out.at(-1).push(t)
    depth += t.nesting
  }
  return out
}
