/**
 * Small SupaBird REST client (https://api.supabird.io/v1/docs).
 * The same file is used by semantic-release-supabird, @supabird/astro and nuxt-supabird.
 */

export const DEFAULT_BASE_URL = 'https://api.supabird.io'

export type Network = 'x' | 'linkedin' | 'threads' | 'bluesky' | 'instagram' | 'tiktok' | 'all'

/**
 * `false` (default) saves a draft. `'next_slot'` takes the next free slot of your posting
 * calendar. `{ inMinutes }` schedules that many minutes from now.
 */
export type Schedule = false | 'next_slot' | { inMinutes: number }

export interface ClientOptions {
  apiKey?: string
  baseUrl?: string
  fetch?: typeof fetch
  userAgent?: string
  /** Retries of a 429, waiting `Retry-After` each time. Default 3. */
  maxRetries?: number
  /** Pause between job polls in ms. Default 3000. */
  pollIntervalMs?: number
  /** How long to wait for a background job in ms. Default 120000. */
  jobTimeoutMs?: number
  sleep?: (ms: number) => Promise<unknown>
}

export interface PostInput {
  text: string
  networks?: Network[]
  socialSet?: string
  mediaUrls?: string[]
  schedule?: Schedule
}

export interface Saved {
  status: 'draft' | 'scheduled'
  id?: string
  scheduledAt?: string
  /** Networks SupaBird skipped or warned about. */
  notes: string[]
}

export class SupaBirdError extends Error {
  status: number
  code: string
  retryAfter?: number

  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message)
    this.name = 'SupaBirdError'
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
  }
}

function explain(status: number, code: string, message: string, data: any): string {
  if (status === 401) {
    return `${message || 'The SupaBird API key is not valid.'} Check SUPABIRD_API_KEY (create a key in SupaBird at Profile > API & Apps).`
  }
  if (status === 402) {
    return `${message || 'This call needs a paid plan.'} The SupaBird API needs a Pro plan or a free trial.`
  }
  if (code === 'social_set_required') {
    const names = (Array.isArray(data?.social_sets) ? data.social_sets : [])
      .map((set: any) => (typeof set === 'string' ? set : set?.name))
      .filter(Boolean)
    return `${message} Set the socialSet option${names.length ? ` to one of: ${names.join(', ')}` : ''}.`
  }
  return message || `SupaBird API answered ${status}.`
}

export class SupaBirdClient {
  private options: ClientOptions

  constructor(options: ClientOptions = {}) {
    this.options = options
  }

  private sleep(ms: number): Promise<unknown> {
    return (this.options.sleep ?? ((t: number) => new Promise((r) => setTimeout(r, t))))(ms)
  }

  async request<T = any>(
    method: 'GET' | 'POST',
    path: string,
    { query, body }: { query?: Record<string, string | number | undefined>; body?: unknown } = {},
  ): Promise<{ status: number; data: T }> {
    const { apiKey } = this.options
    if (!apiKey) {
      throw new SupaBirdError(401, 'missing_credentials', 'No SupaBird API key. Set the SUPABIRD_API_KEY environment variable.')
    }
    const url = new URL((this.options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '') + path)
    for (const [name, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== '') url.searchParams.set(name, String(value))
    }
    const maxRetries = this.options.maxRetries ?? 3

    for (let attempt = 0; ; attempt++) {
      const response = await (this.options.fetch ?? fetch)(url, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
          'User-Agent': this.options.userAgent ?? 'supabird-node',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const raw = await response.text()
      let data: any
      try {
        data = raw ? JSON.parse(raw) : undefined
      } catch {
        data = { message: raw.slice(0, 200) }
      }
      if (response.ok) return { status: response.status, data }

      const retryAfter = Number(response.headers.get('retry-after')) || undefined
      // A 429 was refused before anything happened, so sending it again is safe.
      if (response.status === 429 && attempt < maxRetries && (retryAfter ?? 5) <= 120) {
        await this.sleep((retryAfter ?? 5) * 1000)
        continue
      }
      const code = String(data?.error ?? `http_${response.status}`)
      throw new SupaBirdError(response.status, code, explain(response.status, code, String(data?.message ?? ''), data), retryAfter)
    }
  }

  /** `GET /v1/me`: the account behind the key. */
  async me(): Promise<{ name?: string; x_username?: string; plan?: string }> {
    return (await this.request('GET', '/v1/me')).data
  }

  /** Follows a `202 {job_id}` answer until the job ends. */
  private async settle(answer: { status: number; data: any }): Promise<any> {
    if (answer.status !== 202 || !answer.data?.job_id) return answer.data
    const id = answer.data.job_id
    const interval = this.options.pollIntervalMs ?? 3000
    const timeout = this.options.jobTimeoutMs ?? 120_000
    for (let waited = 0; ; waited += interval) {
      const job = (await this.request('GET', `/v1/jobs/${encodeURIComponent(id)}`)).data
      if (job.status === 'completed') return job.result ?? job
      if (job.status === 'failed') {
        throw new SupaBirdError(job.http_status ?? 500, 'job_failed', job.error || 'The SupaBird job failed.')
      }
      if (waited >= timeout) {
        // Not retried: the post may still be created.
        throw new SupaBirdError(504, 'job_timeout', `SupaBird job ${id} was still running. Check SupaBird before trying again.`)
      }
      await this.sleep(interval)
    }
  }

  /** Saves a draft, or schedules the post when `schedule` is set. It never posts right away. */
  async save(input: PostInput, now: Date = new Date()): Promise<Saved> {
    const schedule = input.schedule || false
    const body: Record<string, unknown> = { text: input.text }
    if (input.networks?.length) body.networks = input.networks
    if (input.socialSet) body.social_set = input.socialSet
    if (input.mediaUrls?.length) body.media_urls = input.mediaUrls

    if (schedule === 'next_slot') {
      body.next_slot = true
    } else if (schedule) {
      const minutes = Number(schedule.inMinutes)
      if (!Number.isFinite(minutes) || minutes < 1) {
        throw new SupaBirdError(400, 'invalid_schedule', 'schedule.inMinutes must be 1 or more.')
      }
      body.scheduled_at = new Date(now.getTime() + minutes * 60_000).toISOString()
    }

    const path = schedule ? '/v1/posts' : '/v1/drafts'
    const data = await this.settle(await this.request('POST', path, { body }))
    const notes = [
      ...(data?.warnings ?? []),
      ...(data?.cross_post?.skipped ?? []),
      ...(data?.cross_post?.warnings ?? []),
    ].map((n: any) => `${n.network}: ${n.message ?? n.reason ?? n.warning ?? ''}`)
    return { status: schedule ? 'scheduled' : 'draft', id: data?.id, scheduledAt: data?.scheduled_at ?? undefined, notes }
  }

  /** The texts of the newest drafts, scheduled and published posts: used to avoid duplicates. */
  async existingTexts(socialSet?: string): Promise<string[]> {
    const texts: string[] = []
    // Path, largest page the API allows, most pages to read.
    const lists: [string, number, number][] = [
      ['/v1/drafts', 50, 10],
      ['/v1/posts/scheduled', 100, 3],
      ['/v1/posts/published', 25, 8],
    ]
    for (const [path, limit, maxPages] of lists) {
      let cursor: string | undefined
      for (let page = 0; page < maxPages; page++) {
        const { data } = await this.request('GET', path, { query: { limit, cursor, social_set: socialSet } })
        for (const item of data?.data ?? []) texts.push(String(item.content ?? item.text ?? ''))
        if (!data?.has_more || !data.next_cursor) break
        cursor = data.next_cursor
      }
    }
    return texts
  }
}

/** True when one of the texts links to `url` (and not just to a longer URL that starts the same). */
export function mentions(texts: string[], url: string): boolean {
  const escaped = url.replace(/\/+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`${escaped}/?(?![\\w\\-/%#?=&]|\\.\\w)`)
  return texts.some((text) => pattern.test(text))
}

/**
 * Fills `{name}` placeholders. When the result is longer than `limit` characters (a link counts
 * as 23, as on X), the `shrink` value is cut with "…".
 */
export function fillTemplate(
  template: string,
  values: Record<string, string>,
  shrink: string[] = [],
  limit = 280,
): string {
  const render = () =>
    template
      .replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match)
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  const length = (text: string) => [...text.replace(/https?:\/\/\S+/g, 'x'.repeat(23))].length

  values = { ...values }
  let text = render()
  for (const key of shrink) {
    const excess = length(text) - limit
    if (excess <= 0) break
    const chars = [...(values[key] ?? '')]
    const keep = chars.length - excess - 1
    values[key] = keep > 0 ? `${chars.slice(0, keep).join('').trimEnd()}…` : ''
    text = render()
  }
  return text
}
