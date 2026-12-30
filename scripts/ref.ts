#!/usr/bin/env node
// 記法の見本を開く。ref/ の md を今日・昨日・…の日報として、一時ディレクトリに組み立てる。
// content/ と site/ には触らない。ref/ を直すと作り直す。
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, watch } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = join(root, 'ref')
const tmp = mkdtempSync(join(tmpdir(), 'nippo-ref-'))
const content = join(tmp, 'content')
const pad = (n: number) => String(n).padStart(2, '0')

const sync = () => readdirSync(src).filter((f) => f.endsWith('.md')).sort().forEach((f, i) => {
  const d = new Date()
  d.setDate(d.getDate() - i)
  const dir = join(content, String(d.getFullYear()), pad(d.getMonth() + 1))
  mkdirSync(dir, { recursive: true })
  cpSync(join(src, f), join(dir, `${pad(d.getDate())}.md`))
})
sync()

const child = spawn(process.execPath, [join(root, 'build.ts'), '--watch'], {
  cwd: root, stdio: 'inherit',
  env: { ...process.env, NIPPO_CONTENT: content, NIPPO_OUT: join(tmp, 'site'), PORT: process.env.PORT || '8890' },
})
watch(src, () => sync())
process.on('exit', () => { child.kill(); rmSync(tmp, { recursive: true, force: true }) })
process.on('SIGINT', () => process.exit())
process.on('SIGTERM', () => process.exit())
