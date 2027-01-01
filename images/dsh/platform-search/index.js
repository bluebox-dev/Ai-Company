// platform-search: a dsh web search provider backed by the platform's private SearXNG.
// The workspace never reaches SearXNG: it calls the platform's /search endpoint on the LLM proxy with
// its own workspace token, where the platform applies per-person limits and records usage.
// Registered with ctx.web (packages/web/web in dsh); the policy pins it as `web.searchProvider`.
export const name = 'platform-search'
export const inject = ['web']

const PROVIDER_ID = 'platform-searxng'

export function apply(ctx) {
  // DEEPSEEK_BASE_URL is the platform's LLM proxy (http://dsh-platform:8090/anthropic); the search
  // endpoint sits beside it. The token is the workspace's platform token, never a provider key.
  const base = process.env.DEEPSEEK_BASE_URL
  const token = process.env.DEEPSEEK_API_KEY
  const endpoint = base ? new URL('/search', base).href : undefined
  const provider = {
    id: PROVIDER_ID,
    title: 'Organisation web search',
    description: {
      en: "Searches the web through your organisation's private search service. Search terms are not sent to the model provider.",
      th: 'ค้นเว็บผ่านบริการค้นหาภายในองค์กร คำค้นไม่ถูกส่งไปยังผู้ให้บริการโมเดล',
    },
    available: () => Boolean(endpoint && token && token.startsWith('dshp_')),
    async search(request, signal) {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': token },
        body: JSON.stringify({ query: request.query, maxResults: request.maxResults ?? 8 }),
        signal,
      })
      let body = null
      try { body = await res.json() } catch { /* body is not JSON: reported by status below */ }
      if (!res.ok) throw new Error(body?.message ?? body?.error?.message ?? `Web search failed (HTTP ${res.status}).`)
      const sources = Array.isArray(body?.sources) ? body.sources.filter((s) => s && typeof s.url === 'string') : []
      return { sources, truncated: false }
    },
  }
  ctx.effect(() => ctx.web.registerSearchProvider(provider), 'platform-search: search provider')
}
