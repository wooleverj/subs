import { build } from 'esbuild'
import { rm } from 'node:fs/promises'

await rm('dist', { recursive: true, force: true })

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: 'dist/index.js',
  sourcemap: true,
  // Bundle the workspace shared package (published as TypeScript source), but
  // leave third-party runtime packages to Node's normal module resolution.
  external: ['express', 'cookie-parser', 'google-auth-library', 'pg', 'zod'],
  logLevel: 'info',
})

console.log('API bundled to api/dist')
