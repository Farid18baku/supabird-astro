import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { AstroIntegration } from 'astro'
import { parsePage, type PageInfo } from './page.js'
import { shareEntries, type Entry, type ShareOptions } from './entries.js'

export type { Network, Schedule } from './core.js'

export interface Options extends ShareOptions {
  /** Path prefixes of the pages that are posts. Default `['/blog/']`. */
  include?: string[]
  /** Paths to leave out. */
  exclude?: (string | RegExp)[]
  /** Where shared entries are remembered, from the project root. Default `.supabird-shared.json`. */
  stateFile?: string
  /** Set to false to turn the integration off, e.g. on preview deployments. */
  enabled?: boolean
}

export default function supabird(options: Options = {}): AstroIntegration {
  let site: string | undefined
  let base = '/'
  let root: URL
  return {
    name: '@supabird/astro',
    hooks: {
      'astro:config:done': ({ config }) => {
        site = config.site
        base = config.base
        root = config.root
      },
      'astro:build:done': async ({ dir, pages, logger }) => {
        if (options.enabled === false) return
        if (!site) {
          logger.warn('Set `site` in astro.config so posts can link to your pages. Nothing shared.')
          return
        }
        try {
          const entries: Entry[] = []
          for (const { pathname: path } of pages) {
            if (!isPost(path, options)) continue
            const info: PageInfo | undefined = parsePage(await readFile(pageFile(dir, path), 'utf8').catch(() => ''))
            if (!info) continue
            const url = info.canonical ?? new URL(`${base.replace(/\/*$/, '/')}${path}`, site).href
            entries.push({ url, title: info.title, description: info.description, date: info.date })
          }
          if (!entries.length) {
            logger.info(`No dated posts found under ${(options.include ?? ['/blog/']).join(', ')}.`)
            return
          }
          await shareEntries(entries, options, {
            client: {
              // Read here, at build time only. Nothing from it is written into the site.
              apiKey: process.env.SUPABIRD_API_KEY,
              baseUrl: process.env.SUPABIRD_API_URL,
              userAgent: '@supabird/astro',
            },
            statePath: fileURLToPath(new URL(options.stateFile ?? '.supabird-shared.json', root)),
            logger,
          })
        } catch (error) {
          // Sharing is extra: it must not break the deploy.
          logger.warn(`Nothing shared: ${(error as Error).message}`)
        }
      },
    },
  }
}

/** The HTML file of a built page, with either `build.format`. */
function pageFile(dir: URL, pathname: string): URL {
  const path = pathname.replace(/\/$/, '')
  const folder = new URL(path ? `${path}/index.html` : 'index.html', dir)
  return existsSync(folder) ? folder : new URL(`${path}.html`, dir)
}

export function isPost(pathname: string, options: Pick<Options, 'include' | 'exclude'>): boolean {
  const path = `/${pathname}`.replace(/\/*$/, '/')
  const prefixes = (options.include ?? ['/blog/']).map((p) => `/${p}/`.replace(/\/+/g, '/'))
  // The prefix itself is the list of posts, and /blog/2/ is a page of that list.
  if (!prefixes.some((p) => path.startsWith(p) && path !== p)) return false
  if (/\/\d{1,3}\/$/.test(path)) return false
  return !(options.exclude ?? []).some((rule) => (typeof rule === 'string' ? path.startsWith(`/${rule}/`.replace(/\/+/g, '/')) : rule.test(path)))
}
