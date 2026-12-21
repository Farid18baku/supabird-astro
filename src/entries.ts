/**
 * Turns new content entries of a site into SupaBird drafts, once each.
 * The same file is used by @supabird/astro and nuxt-supabird.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { SupaBirdClient, SupaBirdError, fillTemplate, mentions, type ClientOptions, type Network, type Schedule } from './core.js'

export interface Entry {
  url: string
  title: string
  description?: string
  date?: string | number | Date
}

export interface ShareOptions {
  /** Post text. Placeholders: `{title}`, `{description}`, `{url}`. Default `{title}\n\n{url}`. */
  template?: string
  /** Where the post goes once published. Default: X only. */
  networks?: Network[]
  /** Needed when your account has several social sets and you schedule. */
  socialSet?: string
  /** Default `false`: save a draft. */
  schedule?: Schedule
  /** Only entries dated within this many days are shared. Default 7. */
  maxAgeDays?: number
  /** At most this many new posts per build, newest first. Default 3. */
  maxPerBuild?: number
  /** Only log what would be saved. Always on when there is no API key. */
  dryRun?: boolean
}

export interface Logger {
  info: (message: string) => void
  warn: (message: string) => void
}

export interface ShareResult {
  url: string
  text: string
  status: 'draft' | 'scheduled' | 'dry-run' | 'duplicate' | 'failed'
}

type State = Record<string, { id?: string; status: string; at: string }>

async function readState(path: string): Promise<State> {
  try {
    return JSON.parse(await readFile(path, 'utf8')).shared ?? {}
  } catch (error: any) {
    if (error.code === 'ENOENT') return {}
    throw new Error(`Cannot read ${path}: ${error.message}. Fix or delete the file.`)
  }
}

async function writeState(path: string, shared: State) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify({ shared }, null, 2)}\n`)
}

/** Entries that are dated, recent and not in the future, newest first. */
export function recent(entries: Entry[], maxAgeDays: number, now: Date): Entry[] {
  const oldest = now.getTime() - maxAgeDays * 86_400_000
  return entries
    .map((entry) => ({ entry, time: entry.date === undefined ? Number.NaN : new Date(entry.date).getTime() }))
    // A day of slack for dates written without a time zone.
    .filter(({ time }) => time >= oldest && time <= now.getTime() + 86_400_000)
    .sort((a, b) => b.time - a.time)
    .map(({ entry }) => entry)
}

export async function shareEntries(
  entries: Entry[],
  options: ShareOptions,
  { client, statePath, logger, now = new Date() }: {
    client: ClientOptions
    statePath: string
    logger: Logger
    now?: Date
  },
): Promise<ShareResult[]> {
  const results: ShareResult[] = []
  const candidates = recent(entries, options.maxAgeDays ?? 7, now)
  if (!candidates.length) {
    logger.info(`No entries from the last ${options.maxAgeDays ?? 7} days to share.`)
    return results
  }
  const state = await readState(statePath)
  const fresh = candidates.filter((entry) => !state[entry.url])
  if (!fresh.length) {
    logger.info('Nothing new to share.')
    return results
  }

  const textOf = (entry: Entry) =>
    fillTemplate(
      options.template ?? '{title}\n\n{url}',
      { title: entry.title, description: entry.description ?? '', url: entry.url },
      ['description', 'title'],
    )
  const max = options.maxPerBuild ?? 3
  const dryRun = options.dryRun || !client.apiKey
  if (dryRun) {
    logger.info(client.apiKey ? 'Dry run: nothing is sent.' : 'SUPABIRD_API_KEY is not set: dry run, nothing is sent.')
    for (const entry of fresh.slice(0, max)) {
      const text = textOf(entry)
      logger.info(`Would ${options.schedule ? 'schedule' : 'save a draft'}:\n${text}`)
      results.push({ url: entry.url, text, status: 'dry-run' })
    }
    return results
  }

  const api = new SupaBirdClient(client)
  // If this fails nothing is created: a duplicate is worse than a missed draft.
  const existing = await api.existingTexts(options.socialSet)
  let created = 0
  for (const entry of fresh) {
    if (created >= max) {
      logger.info(`Stopped at maxPerBuild (${max}).`)
      break
    }
    const text = textOf(entry)
    if (mentions(existing, entry.url)) {
      state[entry.url] = { status: 'exists', at: now.toISOString() }
      await writeState(statePath, state)
      results.push({ url: entry.url, text, status: 'duplicate' })
      logger.info(`Already in SupaBird: ${entry.url}`)
      continue
    }
    try {
      const saved = await api.save(
        { text, networks: options.networks, socialSet: options.socialSet, schedule: options.schedule },
        now,
      )
      created++
      existing.push(text)
      state[entry.url] = { id: saved.id, status: saved.status, at: now.toISOString() }
      await writeState(statePath, state)
      results.push({ url: entry.url, text, status: saved.status })
      logger.info(`${saved.status === 'draft' ? 'Saved a draft' : `Scheduled for ${saved.scheduledAt}`}: ${entry.url}`)
      for (const note of saved.notes) logger.warn(note)
    } catch (error) {
      results.push({ url: entry.url, text, status: 'failed' })
      logger.warn(`Could not share ${entry.url}: ${(error as Error).message}`)
      // The next entry would fail the same way.
      if (error instanceof SupaBirdError && [401, 402, 409, 429].includes(error.status)) break
    }
  }
  return results
}
