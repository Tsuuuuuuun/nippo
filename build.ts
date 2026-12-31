// 静的サイトジェネレータ。content/YYYY/MM/DD.md を読み、site/ に一覧・日ページ・原稿の写し・RSS を書き出す。
// `node build.ts` で一回ビルド、`node build.ts --watch` で監視ビルド＋確認サーバ。
//
//   lib/collect.ts  原稿を集める
//   lib/render.ts   ページ・検索・RSS を作る
//   lib/server.ts   監視と確認サーバ（--watch のときだけ）
//
// ここは設定を読み、これらをつないで site/ に書く。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { collect, monthDirs } from './lib/collect.ts'
import { messageOf } from './lib/errors.ts'
import { monthPath, shortPath } from './lib/paths.ts'
import { remote } from './lib/remote.ts'
import { prepare, renderSite } from './lib/render.ts'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
// 既定は content/ → site/。npm run ref とテストは環境変数で別のディレクトリを指す
const CONTENT = path.resolve(ROOT, process.env.NIPPO_CONTENT || 'content')
const OUT = path.resolve(ROOT, process.env.NIPPO_OUT || 'site')
const store = remote(path.resolve(ROOT, process.env.NIPPO_CACHE || '.cache'))

function write(name: string, data: string | Buffer) {
  const file = path.join(OUT, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
}

function copyTree(from: string, to: string, skip: (file: string) => boolean = () => false) {
  for (const f of fs.readdirSync(from, { recursive: true, encoding: 'utf8' })) {
    const file = path.join(from, f)
    if (path.basename(f).startsWith('.') || skip(f) || !fs.statSync(file).isFile()) continue
    write(path.join(to, f), fs.readFileSync(file))
  }
}

async function build() {
  const started = performance.now()
  // 監視中に直しても効くよう、毎回読み直す
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8')) as Record<string, unknown>
  const config = { title: String(raw.title), baseUrl: String(raw.baseUrl || '').replace(/\/+$/, '') }

  const entries = await prepare(config, collect(CONTENT), CONTENT, store)
  const months = [...new Set(entries.map((e) => e.iso.slice(0, 7)))]

  // ここまでで失敗したら、前の site/ はそのまま残る
  const pages = renderSite(config, entries, months)
  fs.rmSync(OUT, { recursive: true, force: true })
  for (const [name, data] of pages) write(name, data)
  copyTree(path.join(ROOT, 'assets'), 'assets')
  // 原稿の隣に置いた画像など。.md は上で書いたものだけを出す
  for (const { key, dir } of monthDirs(CONTENT)) copyTree(dir, monthPath(key), (f) => f.endsWith('.md'))

  console.log(`built: ${entries.length} days, ${months.length} months → ${shortPath(ROOT, OUT)}/ (${(performance.now() - started).toFixed(0)}ms)`)
}

if (process.argv.includes('--watch')) {
  // 最初の原稿が壊れていても、サーバは立てる（直せば次のビルドで出る）
  await build().catch((e) => console.error('build error:', messageOf(e)))
  const { serve } = await import('./lib/server.ts')
  // 別の原稿を見ているとき（npm run ref など）は、公開させない
  const canDeploy = !process.env.NIPPO_CONTENT && !process.env.NIPPO_OUT
  serve({ root: ROOT, content: CONTENT, out: OUT, store, build, canDeploy })
} else {
  await build()
}
