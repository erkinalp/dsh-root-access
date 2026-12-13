/*
 * dsh-root-access — per-session root access for DeepSeek Harness.
 * Copyright (C) 2026 the dsh-root-access authors
 *
 * This file is part of dsh-root-access.
 *
 * dsh-root-access is free software: you can redistribute it and/or modify
 * it under the terms of the Mozilla Public License, version 2.0, as
 * published by the Mozilla Foundation.
 *
 * dsh-root-access is distributed in the hope that it will be useful, but
 * WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the Mozilla
 * Public License, version 2.0, for more details.
 *
 * You should have received a copy of the Mozilla Public License, version 2.0,
 * along with dsh-root-access. If not, see <https://mozilla.org/MPL/2.0/>.
 *
 * SPDX-License-Identifier: MPL-2.0
 */

/**
 * Minimum publication self-check: the manifest contract, the bundle patch, the
 * MPL notices, and the shipped entry points. Run before `npm publish`.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const check = (ok, message) => { if (!ok) failures.push(message) }

for (const file of [
  'package.json', 'cordis.patch.yml', 'LICENSE', 'README.md', 'README.en.md', 'CHANGELOG.md',
  'lib/index.js', 'lib/executor.js', 'lib/fs-service.js', 'lib/helper.js', 'lib/relay.js', 'lib/permission.js', 'src/index.ts', 'src/permission.ts',
]) {
  check(existsSync(join(root, file)), `missing ${file}`)
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
check(pkg.name === 'dsh-root-access', 'package name must be dsh-root-access')
check(pkg.type === 'module', 'package must be ESM')
check(pkg.main === './lib/index.js', 'main must point at lib/index.js')
check(pkg.exports?.['./permission'] !== undefined, 'exports must declare ./permission')
check(pkg.license === 'MPL-2.0', 'license must be MPL-2.0')
check(pkg.dsh?.bundle?.patch === './cordis.patch.yml', 'dsh.bundle.patch must name the bundle patch')
check(typeof pkg.engines?.dsh === 'string' && pkg.engines.dsh.length > 0, 'engines.dsh is required')
check(pkg.files?.includes('cordis.patch.yml'), 'files must ship cordis.patch.yml')
check(pkg.files?.includes('src'), 'files must ship the MPL source')
check((pkg.keywords ?? []).includes('dsh') && (pkg.keywords ?? []).includes('dsh-plugin'), 'keywords must include dsh and dsh-plugin')
for (const entry of ['lib/index.js', 'lib/executor.js', 'lib/fs-service.js']) {
  check(pkg.files?.some(pattern => pattern.includes('lib/')) === true, 'files must ship lib/')
  check(existsSync(join(root, entry)), `missing build output ${entry}`)
}

const license = readFileSync(join(root, 'LICENSE'), 'utf8')
check(license.includes('Mozilla Public License Version 2.0'), 'LICENSE must be the MPL 2.0 text')

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
}
for (const file of [...walk(join(root, 'src')).filter(f => f.endsWith('.ts')), ...walk(join(root, 'tests')).filter(f => f.endsWith('.ts'))]) {
  check(readFileSync(file, 'utf8').includes('SPDX-License-Identifier: MPL-2.0'), `missing MPL notice: ${file}`)
}

const imported = new Set()
for (const file of walk(join(root, 'src')).filter(f => f.endsWith('.ts'))) {
  for (const match of readFileSync(file, 'utf8').matchAll(/from\s+'(@deepseek-ai\/[^']+)'/g)) {
    imported.add(match[1].split('/').slice(0, 2).join('/'))
  }
}
for (const name of imported) {
  check(pkg.peerDependencies?.[name], `host package ${name} must be a peerDependency`)
}

const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
for (const id of ['root-access', 'bash-sandbox', 'fs-sandbox', 'permission']) {
  check(patch.includes(`id: ${id}`), `bundle patch must carry the ${id} row`)
}
check(patch.includes('elevation: root'), 'bundle patch must add the root-access preset')
check(patch.includes('name: dsh-root-access/permission'), 'bundle patch must mount the self-contained permission service')

for (const [file, sections] of [
  ['README.md', ['## 安装', '## 功能', '## 配置', '## 示例', '## 许可证']],
  ['README.en.md', ['## Install', '## Features', '## Configuration', '## Example', '## License']],
]) {
  const text = readFileSync(join(root, file), 'utf8')
  for (const section of sections) check(text.includes(section), `${file} must contain ${section}`)
  check(text.length > 2_000, `${file} should be a complete reference (>2000 chars)`)
}

if (failures.length > 0) {
  console.error('selfcheck failed:')
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log('selfcheck: all checks passed')
