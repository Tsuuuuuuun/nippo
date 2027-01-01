// 書く画面のサーバ側。build.ts の --watch のときだけ、確認サーバに /_write として乗る。
// content/YYYY/MM/DD.md を一日ぶん丸ごと読み書きし、保存すると再ビルドを待ってから返す。
//
// 一日が一つのファイルなので、二つの画面で同じ日を開くと、後の保存が先の保存を消しうる。
// 読んだときの中身のハッシュ（rev）を保存のときに一緒に受け取り、変わっていたら 409 で断る。
//
// 写真の置き場は site.config.json の images で選ぶ。名前はどちらも YYYY-MM-DD-HH-MM-SS.jpg。
//   "local"  原稿の月フォルダの images/（content/YYYY/MM/images/）に置き、本文には images/… と書く。省いたときもこれ
//   "r2"     Cloudflare R2 の nippo/ の下に上げ、本文には公開 URL を書く
//            （hibi の写真は img/ なので、バケットを共用しても混ざらない）
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash, randomInt } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { messageOf } from '../lib/errors.ts'
import { formatDay } from '../lib/format.ts'
import type { Size } from '../lib/remote.ts'

/** 確認サーバ（lib/server.ts）から受け取るもの */
export interface EditorContext {
  content: string
  root: string
  rebuild: () => Promise<void>
  canDeploy: boolean
  measureImage: (buf: Buffer, label: string) => Size
  rememberImageSize: (url: string, size: Size) => void
}
interface R2 { bucket: string, accountId: string, token: string, url: string }
/** 画面から届いた JSON。中身は信用せず、使うところで確かめる */
interface DayRequest { date?: unknown, text?: unknown, rev?: unknown }

const HERE = path.dirname(fileURLToPath(import.meta.url))
const API = 'https://api.cloudflare.com/client/v4'
const IMAGE_EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png' } // 寸法を読めるものだけ
const MAX_IMAGE = 20 * 1024 * 1024
const MAX_TEXT = 4 * 1024 * 1024

const pad = (n: number) => String(n).padStart(2, '0')
const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** 日付はそのままファイルパスになる。実在する日付だけを通す */
export function dayFile(content: string, date: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof date === 'string' ? date : '')
  const d = m && new Date(`${date}T00:00:00Z`)
  if (!m || !d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) throw fail(400, `日付として読めない: ${date ?? 'なし'}`)
  return path.join(content, m[1], m[2], `${m[3]}.md`)
}
const fail = (status: number, message: string) => Object.assign(new Error(message), { status })
const statusOf = (e: unknown) => e instanceof Error && 'status' in e && typeof e.status === 'number' ? e.status : undefined

/** 今の中身とその rev。ファイルが無ければ rev は空 */
export function readDay(content: string, input: unknown) {
  const file = dayFile(content, input)
  const date = String(input) // dayFile を通ったので、日付の文字列
  if (!fs.existsSync(file)) return { date, exists: false, text: '', rev: '' }
  const raw = fs.readFileSync(file)
  return { date, exists: true, text: raw.toString('utf8'), rev: createHash('sha256').update(raw).digest('hex') }
}

/** 読んだときから変わっていなければ、整えて書く。確かめてから書くまでの間に await を挟まない。書いた中身と rev を返す */
export function writeDay(content: string, { date, text, rev }: DayRequest) {
  const now = readDay(content, date)
  if (typeof rev !== 'string') throw fail(400, 'rev がない')
  if (now.rev !== rev) throw fail(409, '開いたあとに、別の画面で保存されている')
  const body = formatDay(String(text ?? ''))
  if (!body) throw fail(400, '本文が空')
  const file = dayFile(content, date)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
  return readDay(content, date)
}

export function removeDay(content: string, { date, rev }: DayRequest) {
  const now = readDay(content, date)
  if (!now.exists) throw fail(404, 'その日の日報はない')
  if (now.rev !== rev) throw fail(409, '開いたあとに、別の画面で保存されている')
  fs.rmSync(dayFile(content, date))
}

/* ---------------- 写真 ---------------- */

/** 写真の置き場。R2 でなければ null（手元に置く）。監視中に直しても効くよう、置くたびに読む */
function imagePlace(root: string): R2 | null {
  const { images = 'local' } = JSON.parse(fs.readFileSync(path.join(root, 'site.config.json'), 'utf8')) as { images?: unknown }
  if (images === 'local') return null
  if (images !== 'r2') throw fail(400, `site.config.json の images は "local" か "r2" にする: ${JSON.stringify(images)}`)
  const bucket = process.env.NIPPO_R2_BUCKET
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const token = process.env.NIPPO_R2_TOKEN || process.env.CLOUDFLARE_API_TOKEN
  const url = (process.env.NIPPO_R2_URL || '').replace(/\/+$/, '')
  const missing = [!bucket && 'NIPPO_R2_BUCKET', !accountId && 'CLOUDFLARE_ACCOUNT_ID', !token && 'CLOUDFLARE_API_TOKEN', !url && 'NIPPO_R2_URL'].filter(Boolean)
  if (!bucket || !accountId || !token || !url) {
    throw fail(400, `写真を R2 に置けない。.env に ${missing.join('・')} を書いて立て直すか、site.config.json の images を "local" にする`)
  }
  return { bucket, accountId, token, url }
}

// 名前は貼った日時。同じ秒に二枚入ったときだけ、後ろに短い乱数を足す
let lastStamp = ''
function stampName(ext: string) {
  const d = new Date()
  const stamp = [today(d), pad(d.getHours()), pad(d.getMinutes()), pad(d.getSeconds())].join('-')
  const dup = stamp === lastStamp
  lastStamp = stamp
  return stamp + (dup ? '-' + Array.from({ length: 3 }, () => randomInt(36).toString(36)).join('') : '') + ext
}

async function putR2(r2: R2, key: string, type: string, body: Buffer<ArrayBuffer>) {
  const res = await fetch(`${API}/accounts/${r2.accountId}/r2/buckets/${r2.bucket}/objects/${key}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${r2.token}`, 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable' },
    body,
  })
  const text = await res.text()
  let j: { success?: boolean, errors?: { message: string }[] } = {}
  try { j = JSON.parse(text) } catch {}
  if (!res.ok || j.success === false) {
    throw new Error(`R2 に置けなかった（${res.status}）${(j.errors || []).map((e) => e.message).join(', ') || text.slice(0, 200)}`)
  }
}

/* ---------------- サーバ ---------------- */

/** 書けるのは手元からだけ。確認サーバ自体は、同じ Wi-Fi のスマホからも見られる */
export const local = (req: IncomingMessage) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')

// 手元のブラウザで開いた別のサイトが、裏でここへ書き込みを送ることもできてしまう。
// ブラウザが付ける送り元を見て、このサーバのページ以外からの書き込みは断る。
function sameOrigin(req: IncomingMessage) {
  if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') return false
  if (!req.headers.origin) return true
  try { return new URL(req.headers.origin).host === (req.headers['x-forwarded-host'] || req.headers.host) } catch { return false }
}

export const INJECT = '<link rel="stylesheet" href="/_write/edit.css">\n<script src="/_write/edit.js" type="module"></script>\n'
const FILES: Record<string, string> = { 'edit.js': 'text/javascript; charset=utf-8', 'edit-keys.js': 'text/javascript; charset=utf-8', 'edit.css': 'text/css; charset=utf-8' }

const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(body))
}

function readBody(req: IncomingMessage, limit: number) {
  return new Promise<Buffer<ArrayBuffer>>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) {
        reject(fail(413, `大きすぎる（上限 ${Math.round(limit / 1024 / 1024)}MB）`))
        req.pause()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}
const readJson = async (req: IncomingMessage): Promise<DayRequest> => {
  let data: unknown
  try { data = JSON.parse(String(await readBody(req, MAX_TEXT))) } catch (e) { throw statusOf(e) ? e : fail(400, '読めない形で届いた') }
  if (typeof data !== 'object' || data === null) throw fail(400, '読めない形で届いた')
  return data
}

let deploying = false
const runDeploy = (root: string, res: ServerResponse) => new Promise<number>((resolve) => {
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'deploy.ts')], { cwd: root })
  child.stdout.on('data', (c) => res.write(c))
  child.stderr.on('data', (c) => res.write(c))
  child.on('error', (e) => { res.write(`deploy: ${e.message}\n`); resolve(1) })
  child.on('close', (code) => resolve(code ?? 1))
})

/** 確認サーバから呼ぶ。/_write を受け持ったら true を返す */
export function editorHandler(ctx: EditorContext) {
  const envFile = path.join(ctx.root, '.env')
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile)
  // 置き場が決まらなくても、文章は書けるのでサーバは立てる
  try {
    const r2 = imagePlace(ctx.root)
    console.log(r2 ? `images: R2 ${r2.bucket} → ${r2.url}/nippo/` : 'images: 原稿の月フォルダの images/')
  } catch (e) { console.error(`images: ${messageOf(e)}`) }
  return async function handle(req: IncomingMessage, res: ServerResponse, url: string): Promise<boolean> {
    if (!url.startsWith('/_write/')) return false
    try {
      if (!local(req)) throw fail(403, '書けるのはこの機械からだけ')
      if (req.method !== 'GET' && !sameOrigin(req)) throw fail(403, '別のサイトからの書き込みは受けない')
      await route(req, res, url.slice('/_write/'.length), ctx)
    } catch (e) {
      if (res.headersSent) res.end(`\n${messageOf(e)}\n--- ng\n`)
      else json(res, statusOf(e) || 500, { error: messageOf(e) })
    }
    return true
  }
}

async function route(
  req: IncomingMessage, res: ServerResponse, name: string,
  { content, rebuild, root, canDeploy, measureImage, rememberImageSize }: EditorContext,
) {
  const is = (method: string, path: string) => req.method === method && name === path

  if (req.method === 'GET' && Object.hasOwn(FILES, name)) {
    res.writeHead(200, { 'Content-Type': FILES[name], 'Cache-Control': 'no-store' }).end(fs.readFileSync(path.join(HERE, name)))
    return
  }

  // date を省くと今日。今日かどうかはこのサーバの時計で決める
  if (is('GET', 'day')) {
    const date = new URL(req.url ?? '/', 'http://localhost').searchParams.get('date') || today()
    return json(res, 200, { ...readDay(content, date), canDeploy })
  }

  if (is('POST', 'day') || is('DELETE', 'day')) {
    const data = await readJson(req)
    // 画面は開いたまま書き足せるので、保存したあとの中身と rev を返す。ビルドを待つ間に
    // 別の画面が保存しても、その中身を自分のものとして返さないよう、書いた時点のものを取っておく
    let saved: ReturnType<typeof readDay> | undefined
    if (req.method === 'POST') saved = writeDay(content, data)
    else removeDay(content, data)
    console.log(`${req.method === 'POST' ? 'saved' : 'deleted'}: ${data.date}`)
    // 書けた時点で保存は済んでいる。ビルドだけ失敗したら、そのことを分けて伝える
    let warning: string | undefined
    try { await rebuild() } catch (e) { warning = `保存はできたが、ビルドに失敗した: ${messageOf(e)}` }
    return json(res, 200, { ...(saved ?? readDay(content, data.date)), ok: true, warning })
  }

  // date は開いている日。手元に置くときの月フォルダになる
  if (is('POST', 'image')) {
    const r2 = imagePlace(root)
    const dir = path.join(path.dirname(dayFile(content, new URL(req.url ?? '/', 'http://localhost').searchParams.get('date'))), 'images')
    const type = String(req.headers['content-type']).split(';')[0]
    if (!Object.hasOwn(IMAGE_EXT, type)) throw fail(400, '写真は JPEG か PNG だけ')
    const buf = await readBody(req, MAX_IMAGE)
    let size: Size
    try { size = measureImage(buf, type) } catch (e) { throw fail(400, messageOf(e)) }
    const file = stampName(IMAGE_EXT[type])
    if (!r2) {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, file), buf, { flag: 'wx' }) // すでにある写真は上書きしない
      console.log(`added: ${path.join(dir, file)}`)
      return json(res, 200, { ref: `images/${file}` })
    }
    const key = `nippo/${file}`
    await putR2(r2, key, type, buf)
    rememberImageSize(`${r2.url}/${key}`, size)
    console.log(`added: ${r2.url}/${key}`)
    return json(res, 200, { ref: `${r2.url}/${key}` })
  }

  // 出力を一行ずつ流し、最後の一行だけを結果（--- ok / --- ng）にする
  if (is('POST', 'deploy')) {
    if (!canDeploy) throw fail(403, 'この確認サーバは content/ を見ていないので同期しない')
    if (deploying) throw fail(409, 'すでに同期している')
    deploying = true
    try {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
      res.write('ビルドしている…\n')
      await rebuild()
      res.end(await runDeploy(root, res) === 0 ? '--- ok\n' : '--- ng\n')
    } finally {
      deploying = false
    }
    return
  }

  throw fail(404, `知らない道: ${name}`)
}
