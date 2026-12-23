import path from 'node:path'
import { readFileSync, mkdirSync, renameSync, writeFileSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { frontendRepoPath } from '../services/repository.js'

export const stateDir = path.resolve(
  path.dirname(process.env.TASKS_FILE?.trim() || 'data/tasks.json'),
  'screener',
)
if (stateDir === frontendRepoPath || stateDir.startsWith(frontendRepoPath + path.sep))
  throw Error('私人研究存储不能放在前端仓库')
export function read<T>(file: string, fallback: T, ttlHours?: number): T {
  const dest = path.join(stateDir, file)
  try {
    if (ttlHours && Date.now() - statSync(dest).mtimeMs > ttlHours * 3600000) return fallback
    return JSON.parse(readFileSync(dest, 'utf8'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    throw err
  }
}
export function save(file: string, value: unknown) {
  write(file, JSON.stringify(value, null, 2) + '\n')
}
export function write(file: string, text: string) {
  const dest = path.join(stateDir, file),
    tmp = dest + '.' + randomUUID() + '.tmp'
  mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 })
  writeFileSync(tmp, text, { mode: 0o600 })
  renameSync(tmp, dest)
}
