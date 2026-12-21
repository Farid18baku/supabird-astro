export interface PageInfo {
  title: string
  description?: string
  date: string
  canonical?: string
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function decode(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (match, name: string) => {
    if (name[0] === '#') {
      const code = name[1].toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))
      return code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    return entities[name.toLowerCase()] ?? match
  })
}

function attributes(tag: string): Record<string, string> {
  const found: Record<string, string> = {}
  for (const [, name, double, single, bare] of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    found[name.toLowerCase()] = decode(double ?? single ?? bare)
  }
  return found
}

/**
 * Reads title, description, canonical URL and publish date from a built page. Returns
 * undefined for pages that aren't dated articles (lists, tag pages, redirects, noindex).
 */
export function parsePage(html: string): PageInfo | undefined {
  const meta: Record<string, string> = {}
  let canonical: string | undefined
  const head = html.replace(/<!--[\s\S]*?-->/g, '')
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attributes(tag)
    const key = (a.property ?? a.name ?? a['http-equiv'])?.toLowerCase()
    if (key && a.content !== undefined) meta[key] ??= a.content
  }
  if (meta.refresh || /noindex/i.test(meta.robots ?? '')) return
  for (const [tag] of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attributes(tag)
    if (a.rel?.toLowerCase() === 'canonical' && a.href?.startsWith('http')) canonical = a.href
  }

  let date = meta['article:published_time'] ?? /"datePublished"\s*:\s*"([^"]+)"/.exec(head)?.[1]
  if (!date) {
    // A post has a heading and one or two dates (published, updated); a list of posts has more.
    const times = [...head.matchAll(/<time\b[^>]*>/gi)].map(([tag]) => attributes(tag).datetime).filter(Boolean)
    if (times.length >= 1 && times.length <= 2 && /<h1[\s>]/i.test(head)) date = times[0]
  }
  const title = (meta['og:title'] ?? decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? '')).trim()
  if (!date || !title) return
  return { title, description: (meta['og:description'] ?? meta.description)?.trim(), date, canonical }
}
