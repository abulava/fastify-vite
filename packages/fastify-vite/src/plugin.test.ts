import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import { join, sep } from 'node:path'
import { findCommonPath, makeAllPathsRelative, viteFastify } from './plugin.ts'
import type { SerializableViteConfig } from './types/vite-configs.ts'

describe('findCommonPath', () => {
  it('should throw an error for empty input', () => {
    expect(() => findCommonPath([])).toThrow()
  })

  it('should return the path itself when only one path is provided', () => {
    expect(findCommonPath(['a/b/c'.split('/').join(sep)])).toBe('a/b/c'.split('/').join(sep))
  })

  it('should find the common path among multiple paths', () => {
    expect(findCommonPath(['a/b/c'.split('/').join(sep), 'a/b/d'.split('/').join(sep)])).toBe(
      'a/b'.split('/').join(sep),
    )
  })

  it('should return an empty string if there is no common path', () => {
    expect(findCommonPath(['a/b/c'.split('/').join(sep), 'd/e/f'.split('/').join(sep)])).toBe('')
  })

  it('should handle paths of different lengths', () => {
    expect(findCommonPath(['a/b/c/d'.split('/').join(sep), 'a/b'.split('/').join(sep)])).toBe(
      'a/b'.split('/').join(sep),
    )
  })

  it('should handle more than two paths', () => {
    expect(
      findCommonPath([
        'a/b/c'.split('/').join(sep),
        'a/b/d'.split('/').join(sep),
        'a/b/e'.split('/').join(sep),
      ]),
    ).toBe('a/b'.split('/').join(sep))
  })

  it('should return the full path if all paths are identical', () => {
    expect(
      findCommonPath([
        'a/b/c'.split('/').join(sep),
        'a/b/c'.split('/').join(sep),
        'a/b/c'.split('/').join(sep),
      ]),
    ).toBe('a/b/c'.split('/').join(sep))
  })

  it('should work with root paths', () => {
    const paths = ['/a/b/c'.split('/').join(sep), '/a/b/d'.split('/').join(sep)]
    // In Windows, a root path starts with a drive letter (e.g., C:).
    // The current logic will consider the drive letter part of the common path.
    // This test ensures it behaves as expected on both platforms.
    if (sep === '\\') {
      expect(findCommonPath(paths)).toBe(`${paths[0].split(sep)[0]}${sep}a${sep}b`)
    } else {
      expect(findCommonPath(paths)).toBe('/a/b'.split('/').join(sep))
    }
  })

  it('should be case-sensitive', () => {
    expect(findCommonPath(['A/b/c'.split('/').join(sep), 'a/b/d'.split('/').join(sep)])).toBe('')
  })
})

// ----------------------------------------------------------------------------
// Module-level mocks for the integration tests of the plugin.
// `package-directory` is mocked so configResolved can resolve an application
// root without touching the real filesystem. `node:fs/promises#writeFile` is
// mocked so we can intercept the JSON written by `writeBundle`.
// ----------------------------------------------------------------------------
vi.mock('package-directory', () => ({
  packageDirectory: vi.fn(async () => '/app'),
}))

vi.mock('node:fs/promises', async (original) => ({
  ...(await original()),
  writeFile: vi.fn(async () => {}),
}))

import { writeFile } from 'node:fs/promises'
import { packageDirectory } from 'package-directory'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('makeAllPathsRelative', () => {
  const applicationRoot = '/app'

  it('keeps outDir relative to root when root === applicationRoot (working case)', () => {
    const input: SerializableViteConfig = {
      base: '/',
      root: '/app',
      build: { assetsDir: 'assets', outDir: '/app/dist/client' },
      fastify: { outDirs: { client: '/app/dist/client' } },
    }

    const result = makeAllPathsRelative(applicationRoot, input)

    expect(result.root).toBe('')
    expect(result.fastify?.outDirs?.client).toBe('dist/client')
    // Runtime round-trip invariant holds.
    expect(join(applicationRoot, result.root, result.fastify!.outDirs!.client)).toBe(
      '/app/dist/client',
    )
  })

  it('makes outDir relative to root when root differs from applicationRoot (BUG)', () => {
    const input: SerializableViteConfig = {
      base: '/',
      root: '/app/client',
      build: { assetsDir: 'assets', outDir: '/app/dist/client' },
      fastify: { outDirs: { client: '/app/dist/client' } },
    }

    const result = makeAllPathsRelative(applicationRoot, input)

    // The runtime joins applicationRoot + root + outDir, so outDir must be
    // relative to root, i.e. "../dist/client".
    expect(result.root).toBe('client')
    expect(result.fastify?.outDirs?.client).toBe('../dist/client')
    expect(join(applicationRoot, result.root, result.fastify!.outDirs!.client)).toBe(
      '/app/dist/client',
    )
  })

  it('makes SSR outDir relative to root when root differs from applicationRoot (BUG)', () => {
    const input: SerializableViteConfig = {
      base: '/',
      root: '/app/client',
      build: { assetsDir: 'assets', outDir: '/app/dist/client' },
      fastify: { outDirs: { ssr: '/app/dist/server' } },
    }

    const result = makeAllPathsRelative(applicationRoot, input)

    expect(result.root).toBe('client')
    expect(result.fastify?.outDirs?.ssr).toBe('../dist/server')
    expect(join(applicationRoot, result.root, result.fastify!.outDirs!.ssr)).toBe(
      '/app/dist/server',
    )
  })
})

describe('viteFastify plugin: configResolved + writeBundle', () => {
  it('writes a JSON whose outDirs are relative to root (BUG reproduction)', async () => {
    const plugin = viteFastify() as any
    await plugin.configResolved({
      base: '/',
      mode: 'production',
      root: '/app/client',
      build: { assetsDir: 'assets' },
      environments: {
        client: { build: { outDir: '/app/dist/client' } },
        ssr: {
          build: {
            outDir: '/app/dist/server',
            rollupOptions: { input: { index: '/app/client/index.js' } },
          },
        },
      },
    } as any)

    await plugin.writeBundle()

    const written = JSON.parse((writeFile as Mock).mock.calls[0][1] as string)

    // Runtime round-trip invariants. These fail on the current (buggy) code
    // because outDirs are computed relative to applicationRoot instead of root.
    expect(join('/app', written.root, written.fastify.outDirs.client)).toBe('/app/dist/client')
    expect(join('/app', written.root, written.fastify.outDirs.ssr)).toBe('/app/dist/server')
  })

  it('returns early in development mode without writing or resolving package root', async () => {
    const plugin = viteFastify({ clientModule: 'x' }) as any

    await plugin.configResolved({
      base: '/',
      mode: 'development',
      root: '/app/client',
      build: { assetsDir: 'assets' },
      environments: {},
    } as any)

    // In dev mode the JSON file must not be written and the application root
    // must not be resolved.
    expect(packageDirectory as Mock).not.toHaveBeenCalled()
    expect(writeFile as Mock).not.toHaveBeenCalled()
  })

  it('writes a correct default config when root === applicationRoot (regression)', async () => {
    const plugin = viteFastify() as any
    await plugin.configResolved({
      base: '/',
      mode: 'production',
      root: '/app',
      build: { assetsDir: 'assets' },
      environments: {
        client: { build: { outDir: '/app/dist/client' } },
        ssr: { build: { outDir: '/app/dist/server' } },
      },
    } as any)

    await plugin.writeBundle()

    const written = JSON.parse((writeFile as Mock).mock.calls[0][1] as string)

    expect(written.root).toBe('')
    expect(written.fastify.outDirs.client).toBe('dist/client')
    expect(written.fastify.outDirs.ssr).toBe('dist/server')

    // Round-trip invariants hold for the default (working) configuration.
    expect(join('/app', written.root, written.fastify.outDirs.client)).toBe('/app/dist/client')
    expect(join('/app', written.root, written.fastify.outDirs.ssr)).toBe('/app/dist/server')
  })
})
