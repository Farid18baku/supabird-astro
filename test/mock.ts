/** A small stand-in for the SupaBird API, served over real HTTP. */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface Call {
  method: string
  path: string
  query: Record<string, string>
  body: any
  auth?: string
}

export interface Reply {
  status: number
  body?: unknown
  headers?: Record<string, string>
}

export async function mockApi(override: (call: Call) => Reply | undefined = () => undefined) {
  const calls: Call[] = []
  const drafts: string[] = []
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => (raw += chunk))
    request.on('end', () => {
      const url = new URL(request.url!, 'http://mock')
      const call: Call = {
        method: request.method!,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        body: raw ? JSON.parse(raw) : undefined,
        auth: request.headers.authorization,
      }
      calls.push(call)
      const route = `${call.method} ${call.path}`
      // The page-size limits of the real API.
      const max = ({ '/v1/drafts': 50, '/v1/posts/scheduled': 100, '/v1/posts/published': 25 } as Record<string, number>)[call.path]
      const reply =
        override(call) ??
        (call.method === 'GET' && Number(call.query.limit ?? 1) > max
          ? { status: 400, body: { error: 'invalid_request', message: `limit must be a whole number from 1 to ${max}.` } }
          : undefined) ??
        (route === 'GET /v1/me'
          ? { status: 200, body: { name: 'Test', x_username: 'test', plan: 'pro' } }
          : route === 'GET /v1/drafts'
            ? { status: 200, body: { data: drafts.map((content, i) => ({ id: `d${i}`, content })), has_more: false } }
            : call.method === 'GET' && call.path.startsWith('/v1/posts/')
              ? { status: 200, body: { data: [], has_more: false } }
              : route === 'POST /v1/drafts'
                ? (drafts.push(call.body.text), { status: 201, body: { id: `d${drafts.length - 1}` } })
                : route === 'POST /v1/posts'
                  ? { status: 201, body: { id: 'p1', scheduled_at: call.body.scheduled_at ?? '2030-01-01T09:00:00Z' } }
                  : { status: 404, body: { error: 'not_found', message: 'Not found' } })
      response.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers })
      response.end(JSON.stringify(reply.body ?? {}))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    drafts,
    writes: () => calls.filter((c) => c.method === 'POST'),
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}
