#!/usr/bin/env node
// site/ を Cloudflare Workers の Static Assets に直接アップロードする。Cloudflare 側ではビルドを走らせない。
//
//   node scripts/deploy.ts                → site.config.json の worker に公開する
//   node scripts/deploy.ts --workers-dev  → <worker>.<subdomain>.workers.dev でも見られるようにする
//   node scripts/deploy.ts --dry-run      → 送るファイルの一覧を出して終わる（通信しない）
//   node scripts/deploy.ts --force        → 同じ名前の、別のサイトの Worker があっても上書きする
//
// 元になった日記サイト（hibi）と同じアカウントに置くので、取り違えると日記が日報で上書きされる。
// そのため Worker 名に既定値を持たせず、このスクリプトが作った印（NIPPO_SITE）のない Worker には触らない。
//
// API トークンは「Workers スクリプト:編集」の権限のものを使う。設定は .env でも環境変数でもよい（環境変数が勝つ）。
//
// アップロードは三段階。
//   1. マニフェスト（パス → ハッシュ・サイズ）を送り、まだ持っていないファイルを教えてもらう
//   2. 足りないファイルだけを base64 で送る
//   3. 完了トークンを添えて Worker 本体を更新する

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname, extname, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, process.env.NIPPO_OUT || 'site')
const API = 'https://api.cloudflare.com/client/v4'

// .env があれば読む。すでに環境変数にあるものはそちらが勝つ。
const envFile = join(root, '.env')
if (existsSync(envFile)) process.loadEnvFile(envFile)

const die = (msg: string): never => {
  console.error(`deploy: ${msg}`)
  process.exit(1)
}

/* ---------------- 引数と設定 ---------------- */

const config = JSON.parse(readFileSync(join(root, 'site.config.json'), 'utf8'))
const name = String(config.worker || '').trim()
if (!name) die('site.config.json に worker（公開先の Worker 名）がない')
if (name === 'hibi') die('worker が hibi になっている。日記サイトを上書きするので中止した')
if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) die(`worker の名前が使えない: ${name}`)
let workersDev = false
let dryRun = false
let force = false

const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === '--workers-dev') {
    workersDev = true
  } else if (arg === '--dry-run') {
    dryRun = true
  } else if (arg === '--force') {
    force = true
  } else {
    die(`知らないオプション: ${arg}`)
  }
}

const accountId = dryRun ? '-' : process.env.CLOUDFLARE_ACCOUNT_ID || die('CLOUDFLARE_ACCOUNT_ID がない')
const token = dryRun ? '-' : process.env.CLOUDFLARE_API_TOKEN || die('CLOUDFLARE_API_TOKEN がない')

if (!existsSync(join(out, 'index.html'))) {
  die(`${relative(root, out)}/ にビルド結果がない（先に npm run build）`)
}

/* ---------------- ファイルの収集 ---------------- */

const MIME: Record<string, string> = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.xml': 'application/xml', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
  // 原稿。text/markdown や種類不明だと、ブラウザが開かずにダウンロードする
  '.md': 'text/plain; charset=utf-8',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
}

// Static Assets のハッシュ。base64 にした中身とドットなしの拡張子をつないで sha256 する。
const assetHash = (base64: string, ext: string) =>
  createHash('sha256').update(base64 + ext).digest('hex').slice(0, 32)

interface Asset { path: string, hash: string, size: number, type: string, base64: string }

function collect(dir: string): Asset[] {
  const files: Asset[] = []
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry)
    if (statSync(abs).isDirectory()) {
      files.push(...collect(abs))
      continue
    }
    const buf = readFileSync(abs)
    const base64 = buf.toString('base64')
    const ext = extname(abs)
    files.push({
      // マニフェストのキーは先頭スラッシュ付きの URL パス
      path: '/' + relative(out, abs).split(sep).join('/'),
      hash: assetHash(base64, ext.slice(1)),
      size: buf.length,
      type: MIME[ext.toLowerCase()] || 'application/octet-stream',
      base64,
    })
  }
  return files
}

const files = collect(out)
if (!files.length) die(`${relative(root, out)}/ が空`)

/* ---------------- API ---------------- */

interface ApiOptions {
  method?: string
  auth?: string
  body?: string | FormData
  headers?: Record<string, string>
  allow404?: boolean
}
interface ApiReply { success?: boolean, errors?: { code: number, message: string }[], result?: unknown }

// 応答の形は確かめていない。T の項目はどれも省略可能にして、使う側で無いときを扱う
async function api<T>(path: string, { method = 'POST', auth = token, body, headers = {}, allow404 = false }: ApiOptions = {}): Promise<T | null> {
  const res = await fetch(API + path, {
    method,
    headers: { authorization: `Bearer ${auth}`, ...headers },
    body,
  })
  if (allow404 && res.status === 404) return null
  const text = await res.text()
  let json: ApiReply
  try {
    json = JSON.parse(text)
  } catch {
    return die(`${method} ${path} が JSON を返さなかった（${res.status}）\n${text.slice(0, 400)}`)
  }
  if (!res.ok || json.success === false) {
    const errs = (json.errors || []).map((e) => `${e.code}: ${e.message}`).join('\n  ') || text.slice(0, 400)
    die(`${method} ${path} が失敗（${res.status}）\n  ${errs}`)
  }
  return json.result as T | null
}

/* ---------------- 1. マニフェスト ---------------- */

const manifest = Object.fromEntries(files.map((f) => [f.path, { hash: f.hash, size: f.size }]))

if (dryRun) {
  for (const f of files) console.log(`${f.hash}  ${String(f.size).padStart(7)}  ${f.type}  ${f.path}`)
  console.log(`dry-run: ${files.length} files → ${name}`)
  process.exit(0)
}

// 同名の Worker がすでにあるなら、このサイトのものか確かめる。印は下の metadata で付けている。
// ASSETS の有無だけでは hibi の Worker と見分けられない（同じ作りなので）。
const existing = await api<{ bindings?: { type: string, name: string }[] }>(`/accounts/${accountId}/workers/scripts/${name}/settings`, {
  method: 'GET',
  allow404: true,
})
if (existing && !force) {
  const ours = (existing.bindings || []).some((b) => b.type === 'plain_text' && b.name === 'NIPPO_SITE')
  if (!ours) {
    die(
      `Worker「${name}」はすでにあり、このサイトのものではない。\n` +
        `  site.config.json の worker を別の名前にするか、上書きしてよければ --force`
    )
  }
}
if (/^https?:\/\/example\.com/.test(config.baseUrl)) {
  console.log('注意: site.config.json の baseUrl が例のまま。RSS と共有用の URL が正しくならない')
}
console.log(existing ? `target: ${name}（更新）` : `target: ${name}（新規作成）`)

const session = await api<{ jwt?: string, buckets?: string[][] }>(`/accounts/${accountId}/workers/scripts/${name}/assets-upload-session`, {
  body: JSON.stringify({ manifest }),
  headers: { 'content-type': 'application/json' },
})

// buckets が空なら、全ファイルが Cloudflare 側に揃っている。session.jwt がそのまま完了トークン。
const buckets = session?.buckets || []
let completion = session?.jwt

/* ---------------- 2. 足りないファイルの送信 ---------------- */

if (buckets.length) {
  const byHash = new Map(files.map((f) => [f.hash, f]))
  const total = buckets.reduce((n, b) => n + b.length, 0)
  let done = 0

  for (const bucket of buckets) {
    const form = new FormData()
    for (const hash of bucket) {
      const file = byHash.get(hash) ?? die(`知らないハッシュが返ってきた: ${hash}`)
      // 中身は base64 の文字列そのものを送る（URL の base64=true と対応する）
      form.set(hash, new File([file.base64], hash, { type: file.type }))
    }
    const result = await api<{ jwt?: string }>(`/accounts/${accountId}/workers/assets/upload?base64=true`, {
      auth: session?.jwt,
      body: form,
    })
    // 最後のバケットの応答に完了トークンが入る
    if (result?.jwt) completion = result.jwt
    done += bucket.length
    console.log(`uploaded: ${done}/${total}`)
  }
} else {
  console.log('uploaded: 0/0（すべてキャッシュ済み）')
}

if (!completion) die('完了トークンが返ってこなかった')

/* ---------------- 3. Worker の更新 ---------------- */

// アセットにない URL も含めてすべてアセットルータに渡す。
// html_handling / not_found_handling の解決（末尾スラッシュ、404.html）はここで効く。
// 原稿（.md）は、アップロード時に付けた charset が配信で落ちて文字化けするので、ここで付け直す。
const worker = `export default {
  async fetch(request, env) {
    const res = await env.ASSETS.fetch(request)
    if (res.headers.get('content-type') !== 'text/plain') return res
    const fixed = new Response(res.body, res)
    fixed.headers.set('content-type', 'text/plain; charset=utf-8')
    return fixed
  },
}
`

const metadata = {
  main_module: 'main.js',
  compatibility_date: '2026-08-01',
  bindings: [
    { type: 'assets', name: 'ASSETS' },
    { type: 'plain_text', name: 'NIPPO_SITE', text: '1' },
  ],
  assets: {
    jwt: completion,
    config: {
      // /2026/08/30 を /2026/08/30/ に寄せる（Pages の既定と同じ挙動）
      html_handling: 'auto-trailing-slash',
      // どのアセットにも当たらない URL に 404.html を返す
      not_found_handling: '404-page',
      // ファイルがある URL は Worker を通らずに配信される。原稿だけは上の Worker を先に通す
      run_worker_first: ['/*.md'],
    },
  },
}

const form = new FormData()
form.set('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }))
form.set('main.js', new File([worker], 'main.js', { type: 'application/javascript+module' }))

await api(`/accounts/${accountId}/workers/scripts/${name}`, { method: 'PUT', body: form })

if (workersDev) {
  await api(`/accounts/${accountId}/workers/scripts/${name}/subdomain`, {
    body: JSON.stringify({ enabled: true, previews_enabled: false }),
    headers: { 'content-type': 'application/json' },
  })
}

console.log(`deployed: ${files.length} files → ${name}`)
