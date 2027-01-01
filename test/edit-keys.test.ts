import { test } from 'node:test'
import assert from 'node:assert/strict'
import { enter, tab } from '../scripts/edit-keys.js'
import type { Edit } from '../scripts/edit-keys.js'
import { parse } from '../lib/markdown.ts'

// | がカーソル。二つあれば選択範囲。null はブラウザに任せる（または何も変わらない）
function press(key: (value: string, start: number, end: number) => Edit | null, marked: string) {
  const start = marked.indexOf('|')
  const end = Math.max(start, marked.lastIndexOf('|') - 1)
  const value = marked.replaceAll('|', '')
  const e = key(value, start, end)
  if (!e) return null
  const out = value.slice(0, e.from) + e.insert + value.slice(e.to)
  return e.start === e.end
    ? out.slice(0, e.start) + '|' + out.slice(e.start)
    : out.slice(0, e.start) + '|' + out.slice(e.start, e.end) + '|' + out.slice(e.end)
}
const check = (key: (v: string, s: number, e: number) => Edit | null, cases: [string, string | null][]) => {
  for (const [before, after] of cases) assert.equal(press(key, before), after, JSON.stringify(before))
}
const down = (v: string, s: number, e: number) => tab(v, s, e, false)
const up = (v: string, s: number, e: number) => tab(v, s, e, true)

test('Enter：箇条書き・番号・引用を続ける', () => check(enter, [
  ['- a|', '- a\n- |'],
  ['* a|', '* a\n* |'],
  ['  + a|', '  + a\n  + |'],
  ['- [x] a|', '- [x] a\n- [ ] |'],
  ['1. a|', '1. a\n2. |'],
  ['  9) a|', '  9) a\n  10) |'],
  ['> a|', '> a\n> |'],
  ['  >> a|', '  >> a\n  >> |'],
  ['> - a|', '> - a\n> - |'],
  ['1. [x] a|', '1. [x] a\n2. [ ] |'],
  ['> > a|', '> > a\n> > |'],
  ['- a|b\n- c', '- a\n- |b\n- c'],
  ['- a|b|c', '- a\n- |c'],
]))

test('Enter：続けないところは、ふつうの改行に任せる', () => check(enter, [
  ['a|', null],
  ['|', null],
  ['\n|', null],
  ['|- a', null],
  ['-| a', null],
  ['- a|\n- b|', null],
  ['- - -|', null],
  ['-a|', null],
  ['```\n- a|\n```', null],
  ['~~~\n```\n- a|', null],
  ['````\n```\n- a|', null],
  ['- ```js|', null],
  ['> ```\n> - a|', null],
  ['```\n- a\n```\n- b|', '```\n- a\n```\n- b\n- |'],
  ['> ```\n- b|', '> ```\n- b\n- |'],
  ['- a\n  - b\n    ```\n- c|', null], // 深い項目の中なら、4 つ以上の字下げでもコードブロック
  ['- a\n\n  続き\n\n    ```\n- c|', null],
  ['文章\n\n    ```\n- b|', '文章\n\n    ```\n- b\n- |'],
  ['```a``` b\n- b|', '```a``` b\n- b\n- |'],
]))

test('Enter：空の項目は記号を消し、入れ子なら一段戻す', () => check(enter, [
  ['- a\n- |\nb', '- a\n|\nb'],
  ['- |', '|'],
  ['2. |', '|'],
  ['- [ ] |', '|'],
  ['- [ ]|', '|'],
  ['> |', '|'],
  ['1. [ ] |', '|'],
  ['>> |', '> |'],
  ['> > |', '> |'],
  ['> - a\n> - |', '> - a\n> |'],
  ['- a\n  - b\n  - |', '- a\n  - b\n- |'],
  ['1. a\n   - b\n   - |', '1. a\n   - b\n2. |'],
  ['- [x] a\n  - |', '- [x] a\n- [ ] |'],
  ['- a\n\n段落\n\n  - |', '- a\n\n段落\n\n|'],
]))

test('Tab：上の項目の記号の幅だけ下げる', () => check(down, [
  ['- a\n- |', '- a\n  - |'],
  ['1. a\n- b|', '1. a\n   - b|'],
  ['10. a\n- b|', '10. a\n    - b|'],
  ['1. a\n   - b\n   - c|', '1. a\n   - b\n     - c|'],
  ['1. a\n  - b|', '1. a\n   - b|'],
  ['1. a\n\n段落\n\n- b|', '1. a\n\n段落\n\n  - b|'],
  ['1. a\n```\n- x\n```\n- b|', '1. a\n```\n- x\n```\n  - b|'],
  ['1. a\n   ```\n- x\n   ```\n- b|', '1. a\n   ```\n- x\n   ```\n   - b|'],
  ['1. a\n   ```\n   x\n   ```\n段落\n- b|', '1. a\n   ```\n   x\n   ```\n段落\n  - b|'],
  ['1. a\n> q\n- b|', '1. a\n> q\n  - b|'],
  ['a|b', '  a|b'],
  ['|', '  |'],
  ['> 1. a\n> - b|', '> 1. a\n>    - b|'],
  ['- a\n> b|', '- a\n  > b|'],
  ['> 1. a\n|> - b', '> 1. a\n|>    - b'],
  ['> 1. a\n|> - b\n>\n> - c|', '> 1. a\n|>    - b\n>\n>    - c|'],
  ['> 1. a\n|>\n> - b|', '> 1. a\n|>\n>    - b|'],
  ['> ```\n> |a\n>\n> b|\n> ```', '> ```\n>   |a\n>\n>   b|\n> ```'],
  ['```\n|> a\n> b|\n```', '```\n  |> a\n  > b|\n```'],
  ['1. a\n|- b\n\n  - c|\nd', '1. a\n   |- b\n\n     - c|\nd'],
  ['1. a\n|- b\n|- c', '1. a\n   |- b\n|- c'],
  ['```\na|b\n```', '```\na  |b\n```'],
  ['```\n|a\nb|\n```', '```\n  |a\n  b|\n```'],
]))

test('Tab：番号は移った先で振り直す', () => {
  check(down, [
    ['1. a\n2. b|', '1. a\n   1. b|'],
    ['1. a\n   1. x\n2. b|', '1. a\n   1. x\n   2. b|'],
    ['1. a\n|2. b\n3. c|', '1. a\n   |1. b\n   2. c|'],
    ['9. a\n10. b|', '9. a\n   1. b|'],
    ['3. a|', '  3. a|'],
    ['9. a\n|10. b', '9. a\n   |1. b'],
    ['9. a\n1|0. b', '9. a\n   |1. b'],
    ['9. a\n|10. b\n|11. c', '9. a\n   |1. b\n|11. c'],
    ['1. a\n\n   続き\n2. b|', '1. a\n\n   続き\n   1. b|'],
    ['1. a\n\n   # 見出し\n2. b|', '1. a\n\n   # 見出し\n   1. b|'],
    ['1. a\n   1. x\n\n      続き\n2. b|', '1. a\n   1. x\n\n      続き\n   2. b|'],
    ['1. a\n|2. b\n- x\n1. d|', '1. a\n   |1. b\n   - x\n   1. d|'],
    ['1. a\n|2. b\n3) c\n4) d|', '1. a\n   |1. b\n   1) c\n   2) d|'],
  ])
  check(up, [
    ['1. a\n   1. b|', '1. a\n2. b|'],
    ['9. a\n   1. b|', '9. a\n10. b|'],
    ['9. a\n   |1. b', '9. a\n|10. b'],
    ['9. a\n|   1. b\n   |2. c', '9. a\n|10. b\n|11. c'],
  ])
})

test('Shift+Tab：親の位置まで戻し、0 より左には行かない', () => check(up, [
  ['- a\n  - b|', '- a\n- b|'],
  ['1. a\n   - b|', '1. a\n- b|'],
  ['10. a\n    - b|', '10. a\n- b|'],
  ['> - a\n>   - b|', '> - a\n> - b|'],
  ['   a|', ' a|'],
  [' a|', 'a|'],
  ['\ta|', 'a|'],
  ['  |  a', '|  a'],
  ['- a|', null],
  ['1. a\n|   - b\n     - c|', '1. a\n|- b\n  - c|'],
  ['```\n    a|\n```', '```\n  a|\n```'],
  ['> ```\n>     a|\n> ```', '> ```\n>   a|\n> ```'],
  ['|- a\n  - b|', null],
  ['| - a\n   - b|', '|- a\n  - b|'],
]))

test('Tab で下げた項目は、実際の描画でも入れ子になる', () => {
  for (const src of ['- a\n- b|', '1. a\n- b|', '1. a\n2. b|', '10. a\n11. b|', '100) a\n- b|', '> 1. a\n> 2. b|', '1. a\n\n   続き\n2. b|', '1. a\n\n   # 見出し\n2. b|']) {
    const { tokens } = parse(press(down, src)!.replace('|', ''))
    const items = tokens.filter((t) => t.type === 'list_item_open').map((t) => t.level)
    assert.equal(items.length, 2, src)
    assert.equal(items[1] - items[0], 2, src)
  }
})
