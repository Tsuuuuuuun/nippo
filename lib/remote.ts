// 外から取ってくるもの：リンクカードの題・説明・画像、X のポストの本文、画像の寸法。
// 取れたものは .cache/ に残し、二度目からはネットワークに出ない。
// 取れなくてもビルドは止めない。失敗は十分だけ覚えておき、保存のたびに待たされないようにする。
import fs from 'node:fs'
import path from 'node:path'
import { messageOf } from './errors.ts'

export interface Card { title: string, desc: string, image: string }
export interface Post { handle: string, date: string, text: string, media: boolean }
export interface Size { w: number, h: number }

const UA = { 'user-agent': 'Mozilla/5.0 (compatible; nippo-build)' }
const RETRY_AFTER = 10 * 60 * 1000
const failed = new Map<string, number>()

/** name.json に貯める取得口。fetchOne(key) の結果を key ごとに覚える */
function cached<T>(dir: string, name: string, label: string, fetchOne: (key: string) => Promise<T>) {
  const file = path.join(dir, `${name}.json`)
  let data: Record<string, T> | null = null
  // 自分で書いたファイルなので、形は確かめずに読む
  const load = () => (data ??= fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, T> : {})
  const save = () => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
  }
  return {
    get: (key: string): T | null => load()[key] ?? null,
    set(key: string, value: T) { load()[key] = value; save() },
    async resolve(keys: string[]) {
      const data = load()
      const need = [...new Set(keys)].filter((k) => !(k in data) && !(Date.now() - (failed.get(`${name}:${k}`) ?? NaN) < RETRY_AFTER))
      let got = 0
      await Promise.all(need.map(async (key) => {
        try {
          data[key] = await fetchOne(key)
          got++
        } catch (e) {
          failed.set(`${name}:${key}`, Date.now())
          console.warn(`${label}: 取れない ${key}（${messageOf(e)}）`)
        }
      }))
      if (got) save()
    },
  }
}

export type Store = ReturnType<typeof remote>

export function remote(dir: string) {
  return {
    dir,
    fonts: () => fetchFonts(path.join(dir, 'fonts')),
    cards: cached(dir, 'linkcard', 'カード', fetchOgp),
    posts: cached(dir, 'xpost', 'X', fetchXPost),
    sizes: cached(dir, 'imagesize', '画像の寸法', async (url) => {
      const res = await get(url)
      return imageSizeOf(Buffer.from(await res.arrayBuffer()), url)
    }),
  }
}

async function get(url: string) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(10000), headers: UA })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res
}

/* ---------------- OG 画像の書体 ---------------- */

// ページと同じ M PLUS 1 Code の 400 と 700。取れなければ null（OG 画像は共通のものになる）
async function fetchFonts(dir: string): Promise<string[] | null> {
  const files = [400, 700].map((w) => path.join(dir, `mplus1code-${w}.ttf`))
  if (files.every((f) => fs.existsSync(f))) return files
  if (Date.now() - (failed.get('fonts') ?? NaN) < RETRY_AFTER) return null
  try {
    // ブラウザを名乗らなければ、字を分割しない ttf が 400、700 の順に返る
    const css = await (await get('https://fonts.googleapis.com/css2?family=M+PLUS+1+Code:wght@400;700')).text()
    const urls = [...css.matchAll(/url\((https:[^)]+\.ttf)\)/g)].map((m) => m[1])
    if (urls.length !== files.length) throw new Error('ttf が二つ返ってこない')
    const data = await Promise.all(urls.map(async (u) => Buffer.from(await (await get(u)).arrayBuffer())))
    fs.mkdirSync(dir, { recursive: true })
    data.forEach((d, i) => fs.writeFileSync(files[i], d))
    return files
  } catch (e) {
    failed.set('fonts', Date.now())
    console.warn(`OG 画像: 書体が取れないので、共通の画像を使う（${messageOf(e)}）`)
    return null
  }
}

/* ---------------- リンクカード ---------------- */

const decodeEntities = (s: string | undefined) => String(s ?? '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&nbsp;/g, ' ').replace(/&mdash;/g, '—')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

// Shift_JIS や EUC-JP のページもあるので、宣言された文字コードで読む
function decodeHtml(buf: Buffer, type: string) {
  const name = type?.match(/charset=["']?([\w-]+)/i)?.[1]
    || buf.toString('latin1', 0, 4096).match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1] || 'utf-8'
  try { return new TextDecoder(name).decode(buf) } catch { return buf.toString('utf8') }
}

export function readOgp(html: string, base: string): Card {
  // property= / name= のどちらでも、属性の順が違っても拾う
  const meta = (name: string) => {
    const tag = html.match(new RegExp(`<meta\\b[^>]*\\b(?:property|name)=["']${name}["'][^>]*>`, 'i'))?.[0]
    return tag?.match(/\bcontent=(?:"([^"]*)"|'([^']*)')/i)?.slice(1).find((v) => v != null)
  }
  const clean = (s: string | undefined) => decodeEntities(s).replace(/\s+/g, ' ').trim()
  let image = clean(meta('og:image'))
  try { image = image && new URL(image, base).href } catch { image = '' }
  if (!/^https?:/.test(image)) image = ''
  return {
    title: clean(meta('og:title')) || clean(html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]),
    desc: clean(meta('og:description') || meta('description')),
    image,
  }
}

async function fetchOgp(url: string): Promise<Card> {
  const res = await get(url)
  const type = res.headers.get('content-type') || ''
  if (!/html/i.test(type)) throw new Error(`HTML ではない（${type || '種類不明'}）`)
  const html = decodeHtml(Buffer.from(await res.arrayBuffer()), type).slice(0, 500_000)
  const og = readOgp(html, res.url)
  if (!og.title) throw new Error('題がない')
  return og
}

/* ---------------- X のポスト ---------------- */

// oEmbed は本文・ハンドル・日付だけを返す。画像と動画は入ってこない。
async function fetchXPost(id: string): Promise<Post> {
  const res = await get('https://publish.twitter.com/oembed?omit_script=1&dnt=true&lang=ja&url=' +
    encodeURIComponent(`https://twitter.com/i/status/${id}`))
  const json = await res.json() as { html?: string, author_url?: string }
  const html = String(json.html || '')
  const body = html.match(/<p[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? ''
  const dm = html.match(/<a href="[^"]*"[^>]*>([^<]*)<\/a>\s*<\/blockquote>/)?.[1]?.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/)

  // 本文中のリンクは t.co で来る。読めないので元の URL に戻す
  const tco = [...new Set([...body.matchAll(/href="(https:\/\/t\.co\/\w+)"/g)].map((m) => m[1]))]
  const full = new Map(await Promise.all(tco.map(async (u): Promise<[string, string]> => [u, await expandTco(u)])))

  let media = false
  const text = decodeEntities(body
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<a href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (_, href: string, label: string) => {
      if (/^pic\.(?:twitter|x)\.com\//.test(label)) { media = true; return '' }
      const url = full.get(href)
      return url ? ' ' + url.replace(/^https?:\/\//, '').replace(/\/$/, '') : label
    })
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n').trim()
  return {
    handle: json.author_url ? '@' + json.author_url.split('/').pop() : '',
    date: dm ? `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}` : '',
    text,
    media,
  }
}

async function expandTco(url: string): Promise<string> {
  let current = url
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
      const next = res.headers.get('location')
      if (!next) return current === url ? '' : current
      current = new URL(next, current).href
      if (!/^https?:\/\/t\.co\//.test(current)) return current
    } catch { return '' }
  }
  return current
}

/* ---------------- 画像の寸法 ---------------- */

// 読み込み中に文章がずれないよう、width/height を必ず出す。JPEG/PNG のヘッダから読む。
export function imageSizeOf(buf: Buffer, label: string): Size {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2
    let orientation = 1
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1]
      if (marker === 0xe1) orientation = exifOrientation(buf, i + 4, i + 2 + buf.readUInt16BE(i + 2)) ?? orientation
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const h = buf.readUInt16BE(i + 5), w = buf.readUInt16BE(i + 7)
        // ブラウザは EXIF の向きどおりに回して描く。5〜8 は 90° 回るので縦横を入れ替える
        return orientation >= 5 && orientation <= 8 ? { w: h, h: w } : { w, h }
      }
      i += 2 + buf.readUInt16BE(i + 2)
    }
  }
  throw new Error(`画像サイズを読めない: ${label}（JPEG/PNG のみ対応）`)
}
// APP1 の中身（start〜end）が Exif なら、IFD0 の Orientation（0x0112）を返す。なければ null
function exifOrientation(buf: Buffer, start: number, end: number): number | null {
  if (end > buf.length || buf.toString('latin1', start, start + 6) !== 'Exif\0\0') return null
  const tiff = start + 6
  const le = buf.toString('latin1', tiff, tiff + 2) === 'II'
  const u16 = (o: number) => le ? buf.readUInt16LE(o) : buf.readUInt16BE(o)
  const u32 = (o: number) => le ? buf.readUInt32LE(o) : buf.readUInt32BE(o)
  const ifd = tiff + u32(tiff + 4)
  if (ifd + 2 > end) return null
  for (let n = u16(ifd), e = ifd + 2; n > 0 && e + 12 <= end; n--, e += 12) {
    if (u16(e) === 0x0112) return u16(e + 8)
  }
  return null
}
