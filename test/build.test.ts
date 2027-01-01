import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { renderTokens, parse, youtubeId, tweetId } from '../lib/markdown.ts'
import type { RenderEnv } from '../lib/markdown.ts'
import { clip, DAY_COLORS, ogSvg, wrap } from '../lib/og.ts'
import { readOgp } from '../lib/remote.ts'
import { readDay, writeDay, dayFile } from '../scripts/editor.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const tmp = mkdtempSync(join(tmpdir(), 'nippo-test-'))
const content = join(tmp, 'content')
const site = join(tmp, 'site')
const cache = join(tmp, 'cache')
const env = { ...process.env, NIPPO_CONTENT: content, NIPPO_OUT: site, NIPPO_CACHE: cache }
const put = (date: string, text: string) => {
  const file = join(content, ...date.split('-')) + '.md'
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
const page = (p: string) => readFileSync(join(site, p), 'utf8')
const base = JSON.parse(readFileSync(join(root, 'site.config.json'), 'utf8')).baseUrl.replace(/\/+$/, '')
const CARD = 'https://card.invalid/page'
// 取れなかったときの出方を見るので、ビルドからは外に出さない。取れるものは cache に置いておく
const OFFLINE = 'data:text/javascript,globalThis.fetch=async()=>{throw new Error("offline")}'

const FULL = `冒頭の文章。\r

# 見出し <一>

\`\`\`js
const a = 'x'

return 5
\`\`\`

## 深い見出し

<script>alert(1)</script>

# 見出し <一>

\`\`\`nazo
<b>生</b>
\`\`\`

# カード

${CARD}
https://none.invalid/x

https://youtu.be/dQw4w9WgXcQ

https://x.com/a/status/20

https://x.com/a/status/21

# 空の見出し
`

before(() => {
  mkdirSync(cache, { recursive: true })
  writeFileSync(join(cache, 'linkcard.json'), JSON.stringify({ [CARD]: { title: '題 <b>', desc: '説明', image: 'https://card.invalid/i.png' } }))
  writeFileSync(join(cache, 'xpost.json'), JSON.stringify({ 20: { handle: '@a', date: '2026-01-02', text: '本文\n<b>二行目', media: false } }))
  put('2026-11-30', '一段落だけ。\n')
  put('2026-12-29', '最初の段落。\n\n- 残り\n')
  put('2026-12-30', FULL)
  put('2026-12-31', '  \n')
  put('2026-02-30', '無い日付')
  const r = spawnSync(process.execPath, ['--import', OFFLINE, 'build.ts'], { cwd: root, env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
})
after(() => rmSync(tmp, { recursive: true, force: true }))

test('原稿は1バイトも変えずに置く', () => {
  assert.deepEqual(readFileSync(join(site, '2026/12/30.md')), Buffer.from(FULL))
})
test('空の日と、実在しない日付は出さない', () => {
  assert.deepEqual(JSON.parse(page('days.json')), ['2026-11-30', '2026-12-29', '2026-12-30'])
})
test('空行を含むコードと、知らない言語のコードが出る', () => {
  const html = page('2026/12/30/index.html')
  assert.match(html, /<span style="color:#D73A49">const<\/span>.*<span style="color:#032F62"> ?'x'<\/span>\n\n<span style="color:#D73A49">return<\/span>/)
  assert.ok(html.includes('&lt;b&gt;生&lt;/b&gt;'))
})
test('HTML は文字として出る', () => {
  for (const p of ['2026/12/30/index.html', '2026/12/index.html']) {
    assert.ok(!page(p).includes('<script>alert'))
    assert.ok(page(p).includes('&lt;script&gt;alert(1)'))
  }
})
test('カード・埋め込み・取れなかったリンク', () => {
  const html = page('2026/12/30/index.html')
  assert.ok(html.includes('<strong>題 &lt;b&gt;</strong>'))
  assert.ok(html.includes(`<a class="src" href="${CARD}"`))
  assert.ok(html.includes('<p><a href="https://none.invalid/x"'))
  assert.ok(html.includes('youtube-nocookie.com/embed/dQw4w9WgXcQ'))
  assert.ok(html.includes('X @a 2026-01-02</span>本文<br>&lt;b&gt;二行目'))
  assert.ok(html.includes('data-x="21"><div class="x-text"><a class="src"'))
})
test('一覧は details で開閉し、id を持たず、冒頭の文章を出さない', () => {
  const html = page('2026/12/index.html')
  const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'))
  assert.equal(main.match(/<details>/g)?.length, 4)
  assert.ok(!/ id="/.test(main))
  assert.ok(!main.includes('冒頭の文章'))
  assert.match(main, /<div class="nofold"><h2><span class="m">#<\/span> 空の見出し/)
  assert.ok(main.indexOf('/2026/12/30/') < main.indexOf('/2026/12/29/'), '新しい日が上')
  assert.ok(main.includes('<summary>最初の段落。</summary>'))
  assert.ok(page('2026/11/index.html').includes('<p>一段落だけ。</p>'))
})
test('ホームは最新の日を、サイト名だけの見出しと、日ページへの日付の行で出す', () => {
  const site = '<a class="site" href="/">'
  const home = page('index.html')
  assert.match(home, /<h1><span class="site">[^<]+<\/span><\/h1><nav class="tools"[\s\S]*?<\/header>\n<p class="date"><a class="row-date" href="\/2026\/12\/30\/">/)
  assert.ok(home.includes(`rel="canonical" href="${base}/"`))
  assert.ok(!home.includes(site))
  // 日付の行から下は、日ページの見出しから下と同じ
  const after = (h: string, mark: string) => h.slice(h.indexOf(mark) + mark.length)
  assert.equal(after(home, '</p>\n'), after(page('2026/12/30/index.html'), '</header>\n'))
  for (const p of ['2026/12/29/index.html', '2026/12/index.html', '2026/index.html', '404.html']) assert.ok(page(p).includes(`<h1>${site}`), p)
})
test('年ページは月ごとの行に日を並べ、見出しの日付は上の段だけがリンク', () => {
  const year = page('2026/index.html')
  assert.ok(year.indexOf('href="/2026/12/"') < year.indexOf('href="/2026/11/"'), '新しい月が上')
  assert.match(year, /<a href="\/2026\/12\/29\/"[^>]*>29<\/a> <a href="\/2026\/12\/30\/"[^>]*>30<\/a>/)
  const sep = '<span class="bar" aria-hidden="true">/</span>'
  assert.ok(year.includes(`<span class="bar" aria-hidden="true">||</span> 2026</h1>`))
  assert.ok(page('2026/12/index.html').includes(`<a href="/2026/">2026</a> ${sep} 12</h1>`))
  assert.ok(page('2026/12/30/index.html').includes(`<time datetime="2026-12-30"><a href="/2026/">2026</a> ${sep} <a href="/2026/12/">12</a> ${sep} 30</time></h1>`))
})
test('同じ見出しにも別のアンカーが付き、検索から飛べる', () => {
  const all: { d: string, a: string }[] = JSON.parse(page('search.json'))
  const rows = all.filter((r) => r.d === '2026-12-30' && r.a)
  assert.equal(new Set(rows.map((r) => r.a)).size, rows.length)
  for (const r of rows) assert.ok(page('2026/12/30/index.html').includes(` id="${r.a}"`), r.a)
})
test('日ページの移動は、無い側を出さない', () => {
  assert.ok(!page('2026/12/30/index.html').includes('次の日'))
  assert.ok(!page('2026/11/30/index.html').includes('前の日'))
  assert.match(page('2026/12/29/index.html'), /<a class="nav-day" rel="prev" href="\/2026\/11\/30\/"/)
  // 月へは見出しから上がるので、末尾には出さない。検索と日付は見出しの行にある
  const html = page('2026/12/29/index.html')
  assert.ok(!html.includes('>2026-12</a>'))
  assert.ok(html.indexOf('class="search-open"') < html.indexOf('<p>'))
  assert.ok(!html.includes('<nav class="nav" aria-label="移動"></nav>'))
})
test('原稿へのリンクは、一日を出すページの道具に並び、末尾の移動には混ざらない', () => {
  const md = (p: string) => page(p).match(/<nav class="tools".*?<\/nav>/)?.[0].match(/<a href="([^"]+)" aria-label="Markdown で表示"/)?.[1]
  assert.equal(md('2026/12/29/index.html'), '/2026/12/29.md')
  assert.equal(md('index.html'), '/2026/12/30.md')
  assert.equal(md('2026/12/index.html'), undefined)
  assert.ok(!page('2026/12/29/index.html').includes('>29.md</a>'))
})
test('道具の絵には、どれも何をするかの説明が付く', () => {
  const tools = page('2026/12/29/index.html').match(/<nav class="tools".*?<\/nav>/)?.[0] ?? ''
  assert.deepEqual([...tools.matchAll(/data-tip="([^"]+)"/g)].map((m) => m[1]), ['検索（/）', '日付（d）', 'Markdown で表示'])
  assert.equal(tools.match(/<svg/g)?.length, 3)
})
test('前後の日のリンクは、行き先の日付と見出しを出す', () => {
  const html = page('2026/12/29/index.html')
  // 見出しのない日は日付だけ。見出しの HTML は文字として出す。「深い見出し」のような下の段は出さない
  const titles = '見出し &lt;一&gt; / 見出し &lt;一&gt; / カード / 空の見出し'
  assert.ok(html.includes('<a class="nav-day" rel="prev" href="/2026/11/30/" aria-label="前の日 11/30"><span aria-hidden="true">←</span> <time datetime="2026-11-30">11/30</time></a>'))
  assert.ok(html.includes(`<a class="nav-day" rel="next" href="/2026/12/30/" aria-label="次の日 12/30 ${titles}"><time datetime="2026-12-30">12/30</time> <span class="nav-title">${titles}</span> <span aria-hidden="true">→</span></a>`))
})
test('前後の日のリンクは、年をまたぐときだけ年を出し、見出しを並べ、属性の引用符も逃がす', () => {
  const dir = join(tmp, 'years')
  const write = (date: string, text: string) => {
    const file = join(dir, 'content', ...date.split('-')) + '.md'
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  write('2026-12-31', '# 大晦日 "><img src=x onerror=alert(1)>\n\n## 小見出し\n\n#\n\n# 二つめ\n')
  write('2027-01-01', '#\n\n題のない見出し\n')
  write('2027-01-02', '冒頭\n\n## **太字** と `code`\n')
  const r = spawnSync(process.execPath, ['--import', OFFLINE, 'build.ts'], { cwd: root, env: { ...env, NIPPO_CONTENT: join(dir, 'content'), NIPPO_OUT: join(dir, 'site') }, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const nav = (p: string) => readFileSync(join(dir, 'site', p, 'index.html'), 'utf8').match(/<nav class="nav".*<\/nav>/)?.[0] ?? ''
  const mid = nav('2027/01/01')
  const title = '大晦日 &quot;&gt;&lt;img src=x onerror=alert(1)&gt; / 二つめ'
  assert.ok(mid.includes(`aria-label="前の日 2026/12/31 ${title}"`))
  assert.ok(mid.includes(`<time datetime="2026-12-31">2026/12/31</time> <span class="nav-title">${title}</span>`))
  assert.ok(!mid.includes('<img') && !mid.includes('小見出し'))
  assert.ok(mid.includes('<time datetime="2027-01-02">01/02</time> <span class="nav-title">太字 と code</span>'))
  assert.ok(nav('2026/12/31').includes('aria-label="次の日 2027/01/01"><time datetime="2027-01-01">2027/01/01</time> <span aria-hidden="true">→</span></a>'))
})
test('公開するファイルに、書く画面が入らない', () => {
  for (const f of readdirSync(site, { recursive: true, encoding: 'utf8' })) {
    if (/\.(html|js|css)$/.test(f)) assert.ok(!page(f).includes('_write'), f)
  }
})

test('URL の見分け', () => {
  assert.equal(youtubeId('https://www.youtube.com/watch?t=1&v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(youtubeId('https://notyoutube.com/watch?v=dQw4w9WgXcQ'), '')
  assert.equal(tweetId('https://twitter.com/a/status/20?s=1'), '20')
  assert.equal(tweetId('https://netflix.com/a/status/20'), '')
  const kinds = (s: string) => parse(s).tokens.map((t) => t.meta?.type || t.type)
  assert.deepEqual(kinds('https://example.com/a'), ['card'])
  assert.deepEqual(kinds('見る https://example.com/a'), ['paragraph_open', 'inline', 'paragraph_close'])
  assert.deepEqual(kinds('build.mjs と README.md'), ['paragraph_open', 'inline', 'paragraph_close'])
  assert.equal(parse('README.md').tokens[1].children?.length, 1)
})
test('OGP は属性の順やアポストロフィに左右されない', () => {
  assert.deepEqual(readOgp(`<meta content="It's &amp; ok" property="og:title"><meta property='og:image' content='/a.png'>`, 'https://e.com/x/'),
    { title: "It's & ok", desc: '', image: 'https://e.com/a.png' })
})

test('二つの画面で同じ日を保存しても、先の保存が消えない', () => {
  const dir = join(tmp, 'edit')
  const a = readDay(dir, '2026-01-01')
  const b = readDay(dir, '2026-01-01')
  writeDay(dir, { date: '2026-01-01', rev: a.rev, text: '先' })
  assert.throws(() => writeDay(dir, { date: '2026-01-01', rev: b.rev, text: '後' }), { status: 409 })
  assert.equal(readDay(dir, '2026-01-01').text, '先\n')
})
test('日付でない値で、content/ の外に出られない', () => {
  for (const d of ['../../x', '2026-13-01', '2026-02-30', '', undefined]) assert.throws(() => dayFile('/c', d), { status: 400 })
})

test('確認サーバ：保存・409・別サイトからの書き込み・.md の形式', async () => {
  const port = 18000 + Math.floor(Math.random() * 2000)
  const child = spawn(process.execPath, ['build.ts', '--watch'], { cwd: root, env: { ...env, NIPPO_CONTENT: join(tmp, 'srv'), NIPPO_OUT: join(tmp, 'srv-site'), PORT: String(port) } })
  try {
    await new Promise<void>((ok, ng) => { child.stdout.on('data', (d) => String(d).includes('watching') && ok()); child.on('exit', ng) })
    const base = `http://localhost:${port}`
    assert.ok((await (await fetch(base)).text()).includes('まだ日報がない'))
    const post = (data: unknown, headers: Record<string, string> = {}) => fetch(`${base}/_write/day`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(data) })
    const day = await (await fetch(`${base}/_write/day?date=2026-12-30`)).json() as { exists: boolean }
    assert.equal(day.exists, false)
    assert.equal((await post({ date: '2026-12-30', rev: '', text: '悪' }, { origin: 'https://evil.example' })).status, 403)
    const saved = await (await post({ date: '2026-12-30', rev: '', text: '# 書いた' })).json() as { exists: boolean, rev: string, text: string }
    assert.deepEqual([saved.exists, saved.text], [true, '# 書いた\n']) // 開いたまま書き足せるよう、保存したあとの中身と rev が返る
    assert.equal((await post({ date: '2026-12-30', rev: '', text: '上書き' })).status, 409)
    const formatted = await post({ date: '2026-12-30', rev: saved.rev, text: '# 書いた  \n\n\n\n足した\n- ' })
    assert.equal(formatted.status, 200)
    assert.equal((await formatted.json() as { text: string }).text, '# 書いた\n\n足した\n') // 整えた本文が返る
    const html = await (await fetch(`${base}/2026/12/30/`)).text()
    assert.ok(html.includes('書いた') && html.includes('/_write/edit.js'))
    assert.match((await fetch(`${base}/_write/edit-keys.js`)).headers.get('content-type') ?? '', /^text\/javascript/) // edit.js が import する
    const md = await fetch(`${base}/2026/12/30.md`)
    assert.equal(md.headers.get('content-type'), 'text/plain; charset=utf-8')
    assert.equal(await md.text(), '# 書いた\n\n足した\n')
    assert.equal((await fetch(`${base}/_write/deploy`, { method: 'POST' })).status, 403)
  } finally { child.kill() }
})

test('公開は、worker が無い・hibi のとき止まる', () => {
  const copy = join(tmp, 'deploy')
  mkdirSync(join(copy, 'site'), { recursive: true })
  writeFileSync(join(copy, 'site', 'index.html'), 'x')
  writeFileSync(join(copy, 'site', '30.md'), 'x')
  cpSync(join(root, 'scripts'), join(copy, 'scripts'), { recursive: true })
  writeFileSync(join(copy, 'package.json'), '{"type":"module"}')
  const run = (config: object) => {
    writeFileSync(join(copy, 'site.config.json'), JSON.stringify(config))
    return spawnSync(process.execPath, ['scripts/deploy.ts', '--dry-run'], { cwd: copy, encoding: 'utf8' })
  }
  assert.match(run({}).stderr, /worker/)
  assert.match(run({ worker: 'hibi' }).stderr, /日記サイトを上書き/)
  const ok = run({ worker: 'nippo' })
  assert.equal(ok.status, 0, ok.stderr)
  assert.match(ok.stdout, /text\/plain; charset=utf-8 +\/30\.md/)
  assert.ok(existsSync(join(copy, 'site')))
})

// 起動するファイル名は文字列なので、型の検査では間違いに気づけない。
// worker を hibi にした写しで動かし、deploy.ts が通信の前に断るところまでを見る。
test('画面の「同期」から公開のスクリプトが動く', async () => {
  const copy = join(tmp, 'sync')
  mkdirSync(copy)
  for (const f of ['build.ts', 'lib', 'scripts', 'assets', 'package.json']) cpSync(join(root, f), join(copy, f), { recursive: true })
  symlinkSync(join(root, 'node_modules'), join(copy, 'node_modules'))
  writeFileSync(join(copy, 'site.config.json'), JSON.stringify({ title: 't', worker: 'hibi' }))
  const port = 20000 + Math.floor(Math.random() * 2000)
  const { NIPPO_CONTENT, NIPPO_OUT, NIPPO_CACHE, ...rest } = env
  const child = spawn(process.execPath, ['build.ts', '--watch'], { cwd: copy, env: { ...rest, PORT: String(port) } })
  try {
    await new Promise<void>((ok, ng) => { child.stdout.on('data', (d) => String(d).includes('watching') && ok()); child.on('exit', ng) })
    const out = await (await fetch(`http://localhost:${port}/_write/deploy`, { method: 'POST' })).text()
    assert.match(out, /日記サイトを上書き/)
    assert.match(out, /--- ng\n$/)
  } finally { child.kill() }
})

test('写真の置き場は site.config.json の images で選ぶ', async () => {
  const copy = join(tmp, 'images')
  mkdirSync(copy)
  for (const f of ['build.ts', 'lib', 'scripts', 'assets', 'package.json']) cpSync(join(root, f), join(copy, f), { recursive: true })
  symlinkSync(join(root, 'node_modules'), join(copy, 'node_modules'))
  const config = (images?: string) => writeFileSync(join(copy, 'site.config.json'), JSON.stringify({ title: 't', images }))
  config() // 省くと手元に置く
  const port = 22000 + Math.floor(Math.random() * 2000)
  const { NIPPO_CONTENT, NIPPO_OUT, NIPPO_CACHE, NIPPO_R2_BUCKET, ...rest } = env as NodeJS.ProcessEnv
  const child = spawn(process.execPath, ['build.ts', '--watch'], { cwd: copy, env: { ...rest, PORT: String(port) } })
  try {
    await new Promise<void>((ok, ng) => { child.stdout.on('data', (d) => String(d).includes('watching') && ok()); child.on('exit', ng) })
    const base = `http://localhost:${port}`
    const png = readFileSync(join(root, 'assets', 'apple-touch-icon.png'))
    const paste = async (date: string) => {
      const res = await fetch(`${base}/_write/image?date=${date}`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: png })
      return { status: res.status, ...await res.json() as { ref?: string, error?: string } }
    }
    const a = await paste('2026-12-30')
    const b = await paste('2026-12-30')
    assert.match(a.ref ?? '', /^images\/[\d-]+\.png$/)
    assert.notEqual(a.ref, b.ref)
    assert.deepEqual(readFileSync(join(copy, 'content/2026/12', a.ref ?? '')), png)
    assert.equal((await paste('../../x')).status, 400)

    await fetch(`${base}/_write/day`, { method: 'POST', body: JSON.stringify({ date: '2026-12-30', rev: '', text: `![](${a.ref})` }) })
    assert.match(await (await fetch(`${base}/2026/12/30/`)).text(), new RegExp(`<img src="/2026/12/${a.ref}" width="\\d+"`))
    assert.deepEqual(Buffer.from(await (await fetch(`${base}/2026/12/${a.ref}`)).arrayBuffer()), png)

    // 立て直さなくても切り替わる
    config('r2')
    assert.match((await paste('2026-12-30')).error ?? '', /NIPPO_R2_BUCKET/)
    config('s3')
    assert.match((await paste('2026-12-30')).error ?? '', /"local" か "r2"/)
  } finally { child.kill() }
})

test('表は両端の | がなくても表になり、長さでセルの折り返しを分ける', () => {
  const html = (s: string) => renderTokens(parse(s).tokens, {} as RenderEnv) // 表だけなら env は使われない
  const rows = ['方法 | 向き', '--- | ---', '速い | 最初の描画に間に合わせたいもの']
  const out = html(rows.join('\n'))
  assert.match(out, /<td class="short">速い<\/td>\s*<td class="long">/)
  assert.equal(out, html(rows.map((r) => `| ${r} |`).join('\n')))
})
test('OG 画像の曜日の色は style.css と同じ', () => {
  const css = readFileSync(join(root, 'assets', 'style.css'), 'utf8')
  assert.deepEqual([...css.matchAll(/\[data-w="\d"\] \{ --day: (#\w+); \}/g)].map((m) => m[1]), DAY_COLORS)
})
test('OG 画像は見出しを切り詰め、多すぎる分と絵文字を落とす', () => {
  assert.equal(clip('あいうえお', 5), 'あいうえお')
  assert.equal(clip('あいうえおか', 5), 'あいうえ…')
  assert.deepEqual(wrap('短い。', 10, 2), ['短い。'])
  const long = wrap('長い文章を書く。'.repeat(20), 10, 3)
  assert.equal(long.length, 3)
  assert.ok(long[2].endsWith('…') && !long[2].endsWith('……'))
  const svg = ogSvg({ site: 'nippo', iso: '2026-12-31', headings: Array.from({ length: 8 }, (_, i) => ({ mark: '#', title: `🎍 <${i}>` })), text: '' })
  assert.ok(svg.includes('&lt;4&gt;') && !svg.includes('&lt;5&gt;') && !svg.includes('🎍'))
})
test('書体が取れないときは、共通の OG 画像を使う', () => {
  assert.ok(page('2026/12/30/index.html').includes(`<meta property="og:image" content="${base}/assets/og.png">`))
  assert.ok(!existsSync(join(site, '2026/12/30/og.png')))
})
test('検索は、変換中のキーを拾わない', () => {
  type Key = { key: string, isComposing?: boolean, keyCode?: number }
  type Handler = (e: object) => void
  // search.js が触るところだけの、にせの DOM
  const run = (k: Key) => {
    const on: Record<string, Handler> = {}
    const did: string[] = []
    const hit = { href: '/hit', classList: { contains: () => false, toggle: () => did.push('move') }, scrollIntoView() {} }
    const panel = { hidden: false, querySelector: (s: string) => s === '.hit' ? hit : null, querySelectorAll: () => [hit] }
    const input = { tagName: 'INPUT', addEventListener: (t: string, f: Handler) => { on[`input ${t}`] = f }, select: () => did.push('select') }
    const dlg = {
      open: true, showModal() {}, addEventListener() {}, close: () => did.push('close'),
      querySelector: (s: string) => s === '.search-input' ? input : panel,
    }
    const location = { set href(v: string) { did.push(`go ${v}`) } }
    const document = {
      querySelector: (s: string) => s === 'dialog.search' ? dlg : { addEventListener() {} },
      addEventListener: (t: string, f: Handler) => { on[`document ${t}`] = f },
    }
    runInNewContext(readFileSync(join(root, 'assets', 'search.js'), 'utf8'), { document, location, window: { fetch() {} } })
    const e = { isComposing: false, keyCode: 0, ...k, target: input, preventDefault: () => did.push('prevent') }
    on['input keydown'](e)
    on['document keydown'](e)
    return did
  }
  const keys = { Enter: ['prevent', 'go /hit'], ArrowDown: ['prevent', 'move'], ArrowUp: ['prevent', 'move'], Escape: ['prevent', 'close'], '/': ['prevent', 'select'] }
  for (const [key, did] of Object.entries(keys)) {
    assert.deepEqual(run({ key }), did, key)
    assert.deepEqual(run({ key, isComposing: true }), [], `${key} 変換中`)
    assert.deepEqual(run({ key, keyCode: 229 }), [], `${key} 229`) // Safari の確定
  }
})
