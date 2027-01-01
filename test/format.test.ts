import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatDay } from '../lib/format.ts'
import { parse, walk } from '../lib/markdown.ts'
import { readDay, writeDay } from '../scripts/editor.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
/** 整えた結果と、もう一度整えても変わらないことを確かめる */
const check = (input: string, expected: string) => {
  assert.equal(formatDay(input), expected)
  assert.equal(formatDay(expected), expected)
}
const same = (text: string) => check(text, text)

test('行末の空白を落とし、改行を LF にそろえ、改行一つで終える', () => {
  check('a  \nb\t \n \t\nc', 'a\nb\n\nc\n')
  check('a\r\nb  \r\n', 'a\nb\n')
  check('a\rb', 'a\nb\n')
  check('a\n\n\n', 'a\n')
  check('a　\nb　\n', 'a　\nb\n')
  check('a　\n　\n', 'a\n')
  check('> a  \n> \n> b', '> a\n>\n> b\n')
})

test('行末の \\ が改行の記法に変わらないよう、奇数個のあとの空白は一つ残す', () => {
  check('a\\ \nb\n', 'a\\ \nb\n')
  check('a\\ \t \nb\n', 'a\\ \nb\n')
  check('a\\\t \nb\n', 'a\\\t\nb\n')
  check('a\\\\\\  \nb\n', 'a\\\\\\ \nb\n')
  check('a\\\\  \nb\n', 'a\\\\\nb\n') // 偶数個は \ の文字どうしで閉じている
  check('a\\  \n', 'a\\\n') // 最後の行のあとには改行する相手がない
  same('a\\\nb\n') // 改行の記法として書いたものはそのまま
  const breaks = (s: string) => [...walk(parse(s).tokens)].filter((t) => t.type === 'hardbreak').length
  assert.equal(breaks(formatDay('a\\ \nb\n')), 0)
})

test('3行以上続く空行だけを1行にする', () => {
  same('a\n\nb\n')
  same('a\n\n\nb\n')
  check('a\n\n\n\nb\n', 'a\n\nb\n')
  check('a\n \n\t\n\n\n\nb\n', 'a\n\nb\n')
})

test('末尾の空の箇条書きを落とす', () => {
  for (const item of ['- ', '* ', '+ ', '- [ ] ', '- [ ]', '1. ', '12) ', '  - ']) check(`- a\n${item}`, '- a\n')
  check('- a\n- \n\n- [ ] \n\n', '- a\n')
  for (const blank of ['', ' \n\n', '- ', '1. \n- ']) check(blank, '')
})

test('末尾でない空の箇条書きと、空の箇条書きに似た行は残す', () => {
  check('- \n- a\n', '-\n- a\n')
  for (const text of ['- a\n\n---\n', '答えは\n42.\n', '- [x]\n', '- a\n-\n', '# \\-\n']) same(text)
})

test('コードブロックの中は変えない', () => {
  const body = 'a  \n\n\n\n\t b\t\n- \n'
  for (const fence of ['```', '~~~', '````']) same(`前\n\n${fence}js\n${body}${fence}\n\n後\n`)
  same('````\n```  \n\n\n\n```\n````\n')
  same('- 項目\n\n  ```\n  a  \n\n\n\n  b\n  ```\n')
  same('> ```\n> a  \n> ```\n')
  same('前\n\n    a  \n\n\n\n    b\n\n後\n')
  same('```\na  \n\n\n\n- \n') // 閉じ忘れ
  check('a  \n\n```\nb  \n```\n\n\n\nc  \n- ', 'a\n\n```\nb  \n```\n\nc\n')
})

test('記号・番号・表・見出しもどきは変えない', () => {
  same('* a\n* b\n\n- c\n\n+ d\n')
  same('1. a\n1. b\n5. c\n\n3) d\n')
  same('a | b\n--- | ---\n長いセル | c\n\n|a|b|\n|-|:-:|\n|1|22222|\n')
  same('#見出し\n＃見出し\n・項目\n　字下げ\n')
  for (const f of readdirSync(join(root, 'ref'))) same(readFileSync(join(root, 'ref', f), 'utf8'))
})

test('どんな並びでも、二度整えて変わらず、文字を消すだけ', () => {
  const parts = ['a', '-', '- ', '1. ', '1.', '- [ ] ', '```', '~~~', '> ', '>', '    ', '  ', '\t', '\n', '\n', '\n', '\n\n\n\n', '　', '#', '|', '---', '\\']
  let seed = 1
  const pick = (n: number) => { seed = seed * 48271 % 2147483647; return seed % n }
  for (let n = 0; n < 5000; n++) {
    const text = Array.from({ length: pick(16) }, () => parts[pick(parts.length)]).join('')
    const once = formatDay(text)
    assert.equal(formatDay(once), once, JSON.stringify(text))
    let at = 0
    for (const c of text + '\n') if (c === once[at]) at++
    assert.equal(at, once.length, JSON.stringify(text))
  }
})

test('書く画面と npm run new の保存で整える', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nippo-format-'))
  try {
    const date = '2026-01-01'
    const saved = writeDay(dir, { date, rev: '', text: 'a  \n\n\n\n- b\n- ' })
    assert.equal(saved.text, 'a\n\n- b\n')
    assert.deepEqual(saved, readDay(dir, date))
    assert.throws(() => writeDay(dir, { date, rev: saved.rev, text: '- ' }), { status: 400 })

    const add = (day: string, text: string) => {
      const r = spawnSync(process.execPath, [join(root, 'scripts/new.ts'), '-d', day, text], { env: { ...process.env, NIPPO_CONTENT: relative(root, dir) }, encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
      return [r.stdout.trim().split(' ').at(-1), readDay(dir, day).text]
    }
    assert.deepEqual(add(date, 'c  \n- '), ['に追記', 'a\n\n- b\n\nc\n'])
    assert.deepEqual(add(date, '* '), ['はすでにある', 'a\n\n- b\n\nc\n'])
    assert.deepEqual(add('2026-01-02', ' \n　新しい日  '), ['を作成', '　新しい日\n'])
    assert.deepEqual(add('2026-01-03', ''), ['を作成', ''])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
