import { mkdir, readdir, rm } from 'node:fs/promises'
import path from 'node:path'

// Keep the directory itself: in development it is a Docker volume mount.
await mkdir('dist', { recursive: true })
for (const entry of await readdir('dist')) {
  await rm(path.join('dist', entry), { recursive: true, force: true })
}

await import('./build-ui.js')

const result = await Bun.build({
  entrypoints: [
    './src/index.ts',
    './src/scripts/import-screener.ts',
    './src/scripts/screener.ts',
    './src/scripts/rebuild-sectors.ts',
    './src/scripts/rebuild-valuations.ts',
  ],
  root: './src',
  outdir: './dist',
  target: 'bun',
  format: 'esm',
  packages: 'bundle',
  minify: true,
})

if (!result.success) {
  for (const log of result.logs) console.error(log)
  throw new Error('Bun 打包失败')
}

for (const output of result.outputs) console.log(`${output.path}: ${output.size} bytes`)
