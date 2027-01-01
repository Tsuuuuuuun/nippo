#!/usr/bin/env node
// その日の日報を作る。すでにあれば、空行を挟んで末尾に足す。
//
//   npm run new                              → 今日の content/YYYY/MM/DD.md を作る（空）
//   npm run new "今日やったこと。"           → 本文を入れて作る。あれば足す
//   npm run new -- -d 2026-12-29 "昨日の分"  → 日付を指定する
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { dayFile } from './editor.ts'
import { messageOf } from '../lib/errors.ts'
import { formatDay } from '../lib/format.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const d = new Date()
const pad = (n: number) => String(n).padStart(2, '0')
try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { date: { type: 'string', short: 'd' } } })
  const file = dayFile(join(root, process.env.NIPPO_CONTENT || 'content'), values.date || `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
  const body = positionals.join(' ').replace(/^[ \t\r\n]+/, '') // 全角の字下げは残す
  const added = formatDay(body) // 空の箇条書きだけなら、足すものはない
  const had = existsSync(file)
  const now = had ? formatDay(readFileSync(file, 'utf8')) : ''
  if (!had || added) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, formatDay(now ? `${now}\n${body}` : body))
  }
  console.log(`${relative(root, file)} ${!had ? 'を作成' : added ? 'に追記' : 'はすでにある'}`)
} catch (e) {
  console.error(`new: ${messageOf(e)}`)
  process.exit(1)
}
