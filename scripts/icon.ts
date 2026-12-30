#!/usr/bin/env node
// assets/favicon.svg から apple-touch-icon.png（180×180）と og.png（1200×630）を書き出す。
// 印を変えたときだけ手で走らせて、出てきた PNG をコミットする。ラスタライズは npx で呼ぶだけで、依存には入れない。
import { readFileSync, writeFileSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const svg = readFileSync(join(root, 'assets', 'favicon.svg'), 'utf8')
const tmp = mkdtempSync(join(tmpdir(), 'nippo-icon-'))
try {
  for (const [name, w, h] of [['apple-touch-icon', 180, 180], ['og', 1200, 630]]) {
    // 地は同じ墨なので、横長の板では印が中央に立つ
    const sized = svg.replace('<svg ', `<svg width="${w}" height="${h}" style="background:#111111" `)
    writeFileSync(join(tmp, `${name}.svg`), sized)
    const r = spawnSync('npx', ['-y', 'sharp-cli@5', '--input', join(tmp, `${name}.svg`), '--output', tmp, '--format', 'png',
      'resize', String(w), String(h), '--fit', 'contain', '--background', '#111111'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (r.status !== 0) { console.error('icon: sharp-cli が失敗した'); process.exit(1) }
    copyFileSync(join(tmp, `${name}.png`), join(root, 'assets', `${name}.png`))
    console.log(`icon: assets/${name}.png (${w}×${h})`)
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
