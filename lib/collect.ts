// 原稿を集める。content/YYYY/MM/DD.md を読み、日付の順に並べる。
import fs from 'node:fs'
import path from 'node:path'
import { parse } from './markdown.ts'
import type { Parsed } from './markdown.ts'

/** 読んだだけの一日 */
export interface Entry extends Parsed { iso: string, raw: Buffer }

const realDate = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso
}

const subdirs = (dir: string, re: RegExp) => fs.existsSync(dir)
  ? fs.readdirSync(dir).filter((f) => re.test(f) && fs.statSync(path.join(dir, f)).isDirectory()).sort() : []

/** 原稿のある月のディレクトリ。古い月から */
export function* monthDirs(content: string): Generator<{ key: string, dir: string }> {
  for (const y of subdirs(content, /^\d{4}$/)) {
    for (const m of subdirs(path.join(content, y), /^\d{2}$/)) yield { key: `${y}-${m}`, dir: path.join(content, y, m) }
  }
}

// 古い日から並べる。新しい順が要る一覧・検索・RSS は、使う側で反転する。
export function collect(content: string): Entry[] {
  const entries: Entry[] = []
  for (const { key, dir } of monthDirs(content)) {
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
