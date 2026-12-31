// 日ごとの OG 画像（1200×630 の PNG）。左端に曜日色の || を立て、大きく組んだ日付の下に章立てを並べる。
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Resvg } from '@resvg/resvg-js'

export interface OgDay {
  site: string
  iso: string
  /** 見出し。mark は # の並び。level は 0 が最上位、1 が一段深い見出し */
  headings: { mark: string, title: string, level?: number }[]
  /** 見出しのない日に、代わりに出す文章 */
  text: string
}

// 曜日ごとの色。assets/style.css の --day と同じ（ずれたらテストで落ちる）
export const DAY_COLORS = ['#C2470A', '#6A55A8', '#B8321F', '#1C6CB0', '#2B7A4B', '#8A6900', '#8A5A36']
const DOW = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

const W = 1200
const H = 630
const RIGHT = 1112
const CONTENT_X = 176
const SUB_X = 208
const BAR_TOP = 88
const BAR_H = 454
const LIST_TOP = 304
const LINE = 44
const ROWS = 6
const H1_SIZE = 30
const H2_SIZE = 25
const BODY_SIZE = 28
const BODY_LINE = 46
const BODY_ROWS = 5

const INK = '#111111'
const SUB = '#444444'
const GRAY = '#707070'

const xml = (s: string) => s.replace(/[\u0000-\u001f\ufffe\uffff]/g, ' ')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// 書体は等幅なので、字の種類だけで幅が決まる。半角は 0.5em、ほかは 1em
const segments = (s: string, granularity: 'grapheme' | 'word') =>
  [...new Intl.Segmenter('ja', { granularity }).segment(s)].map((x) => x.segment)
const width = (s: string) => segments(s, 'grapheme').reduce((n, c) => n + (/^[\u0020-\u024f\uff61-\uff9f]/.test(c) ? 0.5 : 1), 0)

/** em 幅に収まるところで切り、… を付ける */
export function clip(s: string, em: number): string {
  if (width(s) <= em) return s
  let out = ''
  for (const c of segments(s, 'grapheme')) {
    if (width(out + c) > em - 1) break
    out += c
  }
  return out.trimEnd() + '…'
}

/** 語の切れ目で折り返す。句読点や閉じ括弧は行の頭に置かない */
export function wrap(s: string, em: number, rows: number): string[] {
  const units: string[] = []
  for (const w of segments(s, 'word')) {
    if (units.length && /^[、。，．,.!?！？）」』】〕〉》)\]…ーぁぃぅぇぉっゃゅょァィゥェォッャュョ]/.test(w)) units[units.length - 1] += w
    else if (width(w) > em) units.push(...segments(w, 'grapheme')) // 一行より長い URL など
    else units.push(w)
  }
  const lines = ['']
  for (const u of units) {
    if (lines.at(-1) && width(lines.at(-1) + u.trimEnd()) > em) lines.push(u.trimStart())
    else lines[lines.length - 1] += u
  }
  if (lines.length <= rows) return lines
  return [...lines.slice(0, rows - 1), clip(lines[rows - 1].trimEnd() + '…'.repeat(em), em)]
}

// 絵文字は書体に無く、豆腐になるので落とす
const noEmoji = (s: string) => s.replace(/\p{RGI_Emoji}/gv, '').replace(/\s+/g, ' ').trim()

export function ogSvg({ site, iso, headings, text }: OgDay): string {
  const [year, month, day] = iso.split('-')
  const dowIndex = new Date(`${iso}T00:00:00Z`).getUTCDay()
  const color = DAY_COLORS[dowIndex]
  const dow = DOW[dowIndex]

  const shown = headings.length > ROWS ? headings.slice(0, ROWS - 1) : headings
  const rows: string[] = []
  if (headings.length) {
    shown.forEach((h, i) => {
      const y = LIST_TOP + i * LINE
      const lvl = h.level ?? (h.mark.length > 1 ? 1 : 0)
      const isTop = lvl === 0
      const x = isTop ? CONTENT_X : SUB_X
      const size = isTop ? H1_SIZE : H2_SIZE
      const em = (RIGHT - x) / size
      const title = clip(noEmoji(h.title), em - width(h.mark + ' '))
      const markColor = isTop ? color : GRAY
      const textColor = isTop ? INK : SUB
      const weight = isTop ? 700 : 400
      rows.push(`<text x="${x}" y="${y}" font-size="${size}" xml:space="preserve"><tspan fill="${markColor}" font-weight="400">${xml(h.mark)}</tspan> <tspan fill="${textColor}" font-weight="${weight}">${xml(title)}</tspan></text>`)
    })
    if (shown.length < headings.length) {
      rows.push(`<text x="${CONTENT_X}" y="${LIST_TOP + shown.length * LINE}" font-size="${H2_SIZE}" fill="${GRAY}" xml:space="preserve">…</text>`)
    }
  } else {
    const em = (RIGHT - CONTENT_X) / BODY_SIZE
    wrap(noEmoji(text), em, BODY_ROWS).forEach((t, i) => {
      rows.push(`<text x="${CONTENT_X}" y="${LIST_TOP + 4 + i * BODY_LINE}" font-size="${BODY_SIZE}" fill="${SUB}" font-weight="400" xml:space="preserve">${xml(t)}</text>`)
    })
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="M PLUS 1 Code">
<rect width="${W}" height="${H}" fill="#FFFFFF"/>
<rect x="88" y="${BAR_TOP}" width="10" height="${BAR_H}" fill="${color}"/>
<rect x="112" y="${BAR_TOP}" width="10" height="${BAR_H}" fill="${color}"/>
<text x="${CONTENT_X}" y="114" font-size="24" fill="${GRAY}" font-weight="400" letter-spacing="2.5" xml:space="preserve">${xml(year)}<tspan dx="18">${dow}</tspan></text>
<text x="${CONTENT_X - 6}" y="214" font-size="104" fill="${INK}" font-weight="700" xml:space="preserve"><tspan letter-spacing="6">${xml(month)}</tspan><tspan dx="12" fill="${color}" font-weight="400">/</tspan><tspan dx="12" letter-spacing="6">${xml(day)}</tspan></text>
${rows.join('\n')}
<text x="${RIGHT}" y="538" font-size="22" text-anchor="end" fill="${GRAY}" font-weight="400" letter-spacing="1.5" xml:space="preserve">${xml(site)}</text>
</svg>`
}

/** PNG にする。同じ中身なら dir に残した前の絵を使う */
export function ogPng(day: OgDay, fonts: string[], dir: string): Buffer {
  const svg = ogSvg(day)
  const file = path.join(dir, `${createHash('sha256').update(svg).digest('hex').slice(0, 16)}.png`)
  if (fs.existsSync(file)) return fs.readFileSync(file)
  // 手元の書体では補わない。機械で絵が変わるうえ、一字のために行全体が崩れることがある
  const png = new Resvg(svg, { font: { fontFiles: fonts, loadSystemFonts: false, defaultFontFamily: 'M PLUS 1 Code' } }).render().asPng()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, png)
  return png
}
