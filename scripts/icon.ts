#!/usr/bin/env node
// assets/favicon.svg から apple-touch-icon.png（180×180）と og.png（1200×630）を書き出す。
// 印を変えたときだけ手で走らせて、出てきた PNG をコミットする。日ごとの OG 画像は lib/og.ts がビルドで作る。
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'

const assets = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets')
const svg = readFileSync(join(assets, 'favicon.svg'), 'utf8')
for (const [name, w, h] of [['apple-touch-icon', 180, 180], ['og', 1200, 630]] as const) {
  // 印は 32×32。横長の板では左右に広げた枠の中央に立て、地を同じ墨で塗る
  const vw = 32 * w / h
  const sized = svg.replace('viewBox="0 0 32 32"', `viewBox="${(32 - vw) / 2} 0 ${vw} 32" width="${w}" height="${h}"`)
  writeFileSync(join(assets, `${name}.png`), new Resvg(sized, { background: '#111111' }).render().asPng())
  console.log(`icon: assets/${name}.png (${w}×${h})`)
}
