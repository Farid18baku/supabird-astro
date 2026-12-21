import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import supabird, { isPost, type Options } from '../src/index.js'
import { parsePage } from '../src/page.js'
import { mockApi } from './mock.js'

let api: Awaited<ReturnType<typeof mockApi>>
afterEach(async () => {
  vi.unstubAllEnvs()
  await api?.close()
})

const today = new Date().toISOString()
const page = (title: string, date = today) =>
  `<html><head><title>${title}</title><meta name="description" content="About &amp; more"></head><body><h1>${title}</h1><time datetime="${date}">d</time></body></html>`

async function site(posts: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'sb-'))
  for (const [path, html] of Object.entries(posts)) {
    await mkdir(join(root, 'dist', path), { recursive: true })
    await writeFile(join(root, 'dist', path, 'index.html'), html)
  }
  return { root, pages: Object.keys(posts).map((path) => ({ pathname: `${path}/` })) }
}

const logs: string[] = []
async function build({ root, pages }: Awaited<ReturnType<typeof site>>, options: Options = {}) {
  const hooks = supabird(options).hooks as any
  hooks['astro:config:done']({ config: { site: 'https://example.com', base: '/', root: pathToFileURL(`${root}/`) } })
  const logger = { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(`WARN ${m}`) }
  await hooks['astro:build:done']({ dir: pathToFileURL(`${join(root, 'dist')}/`), pages, logger })
}

const withKey = async (override?: Parameters<typeof mockApi>[0]) => {
  api = await mockApi(override)
  vi.stubEnv('SUPABIRD_API_KEY', 'sb_live_test')
  vi.stubEnv('SUPABIRD_API_URL', api.url)
}

describe('build', () => {
  it('saves one draft per new post and nothing on the next build', async () => {
    await withKey()
    const s = await site({ 'blog/new': page('New'), 'blog/old': page('Old', '2020-01-01'), about: page('About'), blog: page('Blog') })
    await build(s)
    await build(s)
    expect(api.writes().map((c) => [c.path, c.body])).toEqual([['/v1/drafts', { text: 'New\n\nhttps://example.com/blog/new/' }]])
    expect(JSON.parse(await readFile(join(s.root, '.supabird-shared.json'), 'utf8')).shared['https://example.com/blog/new/']).toMatchObject({ status: 'draft' })
  })

  it('does not repeat a post on a machine without the state file', async () => {
    await withKey()
    await build(await site({ 'blog/a': page('A') }))
    await build(await site({ 'blog/a': page('A') }))
    expect(api.writes()).toHaveLength(1)
  })

  it('limits a first build to maxPerBuild, newest first', async () => {
    await withKey()
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
    await build(await site({ 'blog/c': page('C', ago(3)), 'blog/a': page('A', ago(1)), 'blog/b': page('B', ago(2)) }), { maxPerBuild: 2 })
    expect(api.writes().map((c) => c.body.text.split('\n')[0])).toEqual(['A', 'B'])
  })

  it('schedules when turned on', async () => {
    await withKey()
    await build(await site({ 'blog/a': page('A') }), { schedule: 'next_slot', template: 'New: {title} {url}' })
    expect(api.writes()[0]).toMatchObject({ path: '/v1/posts', body: { next_slot: true, text: 'New: A https://example.com/blog/a/' } })
  })

  it('only logs without a key', async () => {
    api = await mockApi()
    vi.stubEnv('SUPABIRD_API_KEY', '')
    vi.stubEnv('SUPABIRD_API_URL', api.url)
    await build(await site({ 'blog/a': page('A') }))
    expect(api.calls).toHaveLength(0)
    expect(logs.join('\n')).toContain('dry run')
  })

  it.each([401, 402])('does not break the build on %s', async (status) => {
    await withKey(() => ({ status, body: { error: 'no' } }))
    await expect(build(await site({ 'blog/a': page('A') }))).resolves.toBeUndefined()
    expect(api.writes()).toHaveLength(0)
  })

  it('stops after social_set_required and tries again next build', async () => {
    let answer = 409
    await withKey((c) => (c.method === 'POST' && answer === 409 ? { status: 409, body: { error: 'social_set_required', message: 'Pick.' } } : undefined))
    const s = await site({ 'blog/a': page('A'), 'blog/b': page('B') })
    await build(s, { schedule: 'next_slot' })
    expect(api.writes()).toHaveLength(1)
    answer = 201
    await build(s, { schedule: 'next_slot' })
    expect(api.writes()).toHaveLength(3)
  })
})

describe('pages', () => {
  it('knows posts from lists', () => {
    expect(['blog/a/', 'blog/', 'blog/2/', 'about/', 'blog/tags/x/'].filter((p) => isPost(p, { exclude: ['/blog/tags'] }))).toEqual(['blog/a/'])
  })

  it('reads dates from meta, JSON-LD or a single time tag', () => {
    expect(parsePage('<meta property="article:published_time" content="2030-01-01"><title>T</title>')?.date).toBe('2030-01-01')
    expect(parsePage('<title>T</title><script type="application/ld+json">{"datePublished": "2030-01-02"}</script>')?.date).toBe('2030-01-02')
    expect(parsePage(page('A &quot;b&quot;'))).toMatchObject({ title: 'A "b"', description: 'About & more' })
    expect(parsePage('<title>List</title><h1>L</h1><time datetime="1"></time><time datetime="2"></time><time datetime="3"></time>')).toBeUndefined()
    expect(parsePage(`<meta name="robots" content="noindex">${page('A')}`)).toBeUndefined()
  })
})
