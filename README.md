# @supabird/astro

An [Astro](https://astro.build) integration that shares your new blog posts with [SupaBird](https://supabird.io), your social media growth agent.

When your site builds, it finds the recently published posts and **saves a draft** in SupaBird for each one, with the title and the link. You review and schedule it there. It can also schedule the post for you, if you turn that on. It never posts right away.

## Requirements

- A SupaBird account on the **Pro plan or a free trial** (the [API](https://api.supabird.io/v1/docs) needs it).
- An API key: in SupaBird, **Profile → API & Apps**.
- Astro 5 or newer (tested with 7), Node.js 22 or newer, and `site` set in your Astro config.

## Install

```bash
npm install @supabird/astro
```

```js
// astro.config.mjs
import { defineConfig } from 'astro/config'
import supabird from '@supabird/astro'

export default defineConfig({
  site: 'https://example.com',
  integrations: [supabird()],
})
```

Then set the key as an **environment variable of your build** (your host's or CI's settings):

```bash
SUPABIRD_API_KEY=sb_live_...
```

The integration reads the process environment, not `.env` files. To try it locally:

```bash
SUPABIRD_API_KEY=sb_live_... npx astro build
```

Without a key it runs as a **dry run** and only logs what it would save.

The key is used by the build step only. It isn't added to your pages or scripts. Don't give it a `PUBLIC_` prefix.

## What counts as a new post

A page is shared when:

- its path is under `/blog/` (change with `include`),
- it has a publish date: `article:published_time`, JSON-LD `datePublished`, or a `<time datetime>` on a page with an `<h1>` (Astro's blog template has this),
- that date is within the last 7 days,
- it wasn't shared before.

The title comes from `og:title` or `<title>`, the link from the canonical URL.

## Options

```js
supabird({
  include: ['/blog/', '/news/'],
  template: 'New post: {title}\n\n{url}',
  networks: ['x', 'linkedin'],
})
```

| Option        | Default                   | Description |
| ------------- | ------------------------- | ----------- |
| `include`     | `['/blog/']`              | Path prefixes of your posts. |
| `exclude`     | `[]`                      | Paths (or regular expressions) to leave out, e.g. `'/blog/tags/'`. |
| `template`    | `{title}\n\n{url}`        | Post text. Also `{description}`. |
| `networks`    | X                         | `x`, `linkedin`, `threads`, `bluesky`, `instagram`, `tiktok`, `all`. Instagram and TikTok need media, which isn't sent: add it in SupaBird before scheduling. |
| `socialSet`   | your default set          | Name or id. Needed to schedule when you have several social sets. |
| `schedule`    | `false`                   | `false` saves a draft. `'next_slot'` schedules in the next free slot of your posting calendar. `{ inMinutes: 60 }` schedules an hour after the build. **Scheduled posts go public without a review**, and the build may finish before your site is deployed. |
| `maxAgeDays`  | `7`                       | Only posts dated within this many days. |
| `maxPerBuild` | `3`                       | At most this many per build, newest first. |
| `dryRun`      | `false`                   | Only log. |
| `stateFile`   | `.supabird-shared.json`   | Where shared posts are remembered. |
| `enabled`     | `true`                    | Turn off, e.g. on previews: `enabled: process.env.VERCEL_ENV !== 'preview'`. |

## No duplicates

Shared posts are written to `.supabird-shared.json`. Commit that file if your builds keep it. On CI, where it is lost after each build, the integration also looks for the link in your newest drafts, scheduled and published posts before saving, so a rebuild doesn't add a second one. If that check can't run, nothing is saved.

A SupaBird problem (wrong key, no plan, rate limit) is logged as a warning and never fails your build.

## License

MIT
