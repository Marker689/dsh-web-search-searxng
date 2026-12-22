/**
 * SearXNG-backed search provider for the DeepSeek Harness web capability seam
 * (`ctx.web`). Registers a `searxng` search provider that queries the
 * configured SearXNG instance's JSON API, so the model-facing `web_search`
 * tool uses SearXNG instead of the built-in DeepSeek search route.
 *
 * The plugin has no bare imports and no external dependencies; it uses the
 * global `fetch` available in Node 20+.
 *
 * @module @marker689/dsh-web-search-searxng
 */

export const name = 'web-search-searxng-marker689'

/** The web seam this provider registers into. */
export const inject = ['web']

const PROVIDER_ID = 'searxng'
const DEFAULT_MAX_RESULTS = 10
const DEFAULT_MAX_PAGES = 3
const DEFAULT_TIMEOUT_MS = 20_000
const USER_AGENT = 'deepseek-harness/dsh-web-search-searxng'
const TIME_RANGES = new Set(['day', 'week', 'month', 'year'])

/** Build an Error carrying the WebError-style code the harness reports. */
function webError(message, code = 'WEB_PROVIDER_ERROR', cause) {
  const error = new Error(message, cause === undefined ? undefined : { cause })
  error.name = 'WebError'
  error.code = code
  return error
}

/** Validate an HTTP(S) SearXNG base URL without credentials, query or fragment. */
function normaliseBaseURL(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim().replace(/\/+$/, '')
  if (trimmed.length === 0) return ''
  try {
    const parsed = new URL(trimmed)
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && parsed.username.length === 0
      && parsed.password.length === 0
      && parsed.search.length === 0
      && parsed.hash.length === 0
    ) return trimmed
  } catch {
    // Not a parseable URL.
  }
  return ''
}

/** Build the JSON search URL for one page. */
function buildSearchUrl(baseURL, query, options, pageno) {
  const url = new URL(baseURL)
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/search`
  url.search = ''
  url.hash = ''
  url.searchParams.set('q', query)
  url.searchParams.set('format', 'json')
  if (Number.isInteger(pageno) && pageno > 1) url.searchParams.set('pageno', String(pageno))
  if (typeof options.categories === 'string' && options.categories.trim().length > 0) {
    url.searchParams.set('categories', options.categories.trim())
  }
  if (typeof options.engines === 'string' && options.engines.trim().length > 0) {
    url.searchParams.set('engines', options.engines.trim())
  }
  if (typeof options.language === 'string' && options.language.trim().length > 0) {
    url.searchParams.set('language', options.language.trim())
  }
  const timeRange = typeof options.timeRange === 'string' ? options.timeRange.trim() : ''
  if (TIME_RANGES.has(timeRange)) url.searchParams.set('time_range', timeRange)
  return url
}

/** Read SearXNG's unresponsive engines signal as readable labels. */
function readUnresponsiveEngines(body) {
  if (!Array.isArray(body?.unresponsive_engines)) return []
  const labels = []
  for (const entry of body.unresponsive_engines) {
    if (typeof entry === 'string') {
      if (entry.trim().length > 0) labels.push(entry.trim())
      continue
    }
    if (!Array.isArray(entry)) continue
    const engine = typeof entry[0] === 'string' ? entry[0].trim() : ''
    const reason = typeof entry[1] === 'string' ? entry[1].trim() : ''
    if (engine.length > 0) labels.push(reason.length > 0 ? `${engine} (${reason})` : engine)
  }
  return labels
}

/** Read the short free-text answers SearXNG resolved directly. */
function readAnswers(body) {
  if (!Array.isArray(body?.answers)) return []
  const answers = []
  for (const entry of body.answers) {
    const value = typeof entry === 'string' ? entry : entry?.answer
    if (typeof value === 'string' && value.trim().length > 0) answers.push(value.trim())
  }
  return [...new Set(answers)]
}

/** Map one SearXNG JSON page into the seam's source shape. */
function mapResults(body) {
  const raw = Array.isArray(body?.results) ? body.results : []
  const sources = []
  const seen = new Set()
  for (const item of raw) {
    if (item == null || typeof item !== 'object') continue
    const url = typeof item.url === 'string' ? item.url.trim() : ''
    if (url.length === 0 || seen.has(url)) continue
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      continue
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue
    if (parsed.username.length > 0 || parsed.password.length > 0) continue
    seen.add(url)
    const title = typeof item.title === 'string' && item.title.trim().length > 0 ? item.title.trim() : undefined
    const content = typeof item.content === 'string' && item.content.trim().length > 0 ? item.content.trim() : undefined
    const publishedRaw = typeof item.publishedDate === 'string'
      ? item.publishedDate
      : typeof item.pubdate === 'string' ? item.pubdate : undefined
    const publishedAt = publishedRaw !== undefined && publishedRaw.trim().length > 0 ? publishedRaw.trim() : undefined
    sources.push({
      url,
      ...title !== undefined ? { title } : {},
      ...content !== undefined ? { snippet: content } : {},
      ...publishedAt !== undefined ? { publishedAt } : {},
    })
  }
  return {
    sources,
    unresponsiveEngines: readUnresponsiveEngines(body),
    answers: readAnswers(body),
  }
}

/** Compose the optional content block rendered above the source list. */
function buildSearchContent({ unresponsiveEngines, answers, truncated, timeRange }) {
  const lines = []
  if (answers.length > 0) lines.push(answers.join('\n'))
  if (unresponsiveEngines.length > 0) {
    lines.push(
      `Search coverage was degraded — these engines returned nothing: ${unresponsiveEngines.join(', ')}. ` +
      'Missing or thin results may reflect that rather than the web itself.',
    )
  }
  if (truncated) lines.push('More results are available for this query.')
  if (timeRange.length > 0) lines.push(`Freshness filter applied: ${timeRange}.`)
  return lines.length > 0 ? lines.join('\n\n') : undefined
}

/** Fetch and parse one SearXNG JSON page. */
async function fetchJson(url, options, signal) {
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_TIMEOUT_MS
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const combined = signal === undefined ? timeoutSignal : AbortSignal.any([signal, timeoutSignal])
  let response
  try {
    response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        accept: 'application/json',
        'user-agent': typeof options.userAgent === 'string' && options.userAgent.trim().length > 0
          ? options.userAgent.trim()
          : USER_AGENT,
        ...typeof options.authHeader === 'string' && options.authHeader.trim().length > 0
          ? { authorization: options.authHeader.trim() }
          : {},
      },
      signal: combined,
    })
  } catch (error) {
    if (signal?.aborted === true) throw webError('SearXNG search aborted', 'WEB_ABORTED', error)
    if (error?.name === 'TimeoutError') throw webError('SearXNG request timed out', 'WEB_PROVIDER_ERROR', error)
    throw webError(`SearXNG request failed: ${String(error)}`, 'WEB_PROVIDER_ERROR', error)
  }
  if (!response.ok) {
    let detail = ''
    try {
      const text = await response.text()
      if (text.trim().length > 0) detail = `: ${text.slice(0, 200).trim()}`
    } catch {
      // Ignore an unreadable error body.
    }
    const hint = response.status === 401 || response.status === 403
      ? ' Check the configured authHeader.'
      : ''
    throw webError(`SearXNG returned HTTP ${response.status}${detail}.${hint}`, 'WEB_PROVIDER_ERROR')
  }
  try {
    return await response.json()
  } catch (error) {
    throw webError('SearXNG returned an unprocessable response body', 'WEB_PROVIDER_ERROR', error)
  }
}

/** Register the SearXNG search provider with `ctx.web`. */
export function apply(ctx, config) {
  const options = config !== null && typeof config === 'object' ? config : {}
  const baseURL = normaliseBaseURL(options.baseURL)
  const provider = {
    id: PROVIDER_ID,
    title: 'SearXNG',
    description: {
      en: 'Searches through the configured self-hosted SearXNG instance (JSON API).',
      ru: 'Поиск через настроенный самостоятельно размещённый экземпляр SearXNG (JSON API).',
    },
    available: () => baseURL.length > 0,
    async search(request, signal) {
      if (baseURL.length === 0) throw webError('SearXNG baseURL is not configured', 'WEB_PROVIDER_ERROR')
      if (signal?.aborted === true) throw webError('SearXNG search aborted', 'WEB_ABORTED')
      const configuredMax = Number.isInteger(options.maxResults) && options.maxResults > 0
        ? options.maxResults
        : DEFAULT_MAX_RESULTS
      const wanted = Number.isInteger(request.maxResults) && request.maxResults > 0
        ? Math.min(request.maxResults, configuredMax)
        : configuredMax
      const maxPages = Number.isInteger(options.maxPages) && options.maxPages > 0
        ? options.maxPages
        : DEFAULT_MAX_PAGES
      const seen = new Set()
      const sources = []
      const unresponsive = new Set()
      let answers = []
      let dropped = false
      for (let pageno = 1; pageno <= maxPages; pageno += 1) {
        if (signal?.aborted === true) throw webError('SearXNG search aborted', 'WEB_ABORTED')
        const pageUrl = buildSearchUrl(baseURL, request.query, options, pageno)
        const body = await fetchJson(pageUrl, options, signal)
        if (body == null || typeof body !== 'object' || !Array.isArray(body.results)) {
          throw webError('SearXNG returned a response without a results array', 'WEB_PROVIDER_ERROR')
        }
        const page = mapResults(body)
        for (const label of page.unresponsiveEngines) unresponsive.add(label)
        if (pageno === 1) answers = page.answers
        let added = 0
        for (const source of page.sources) {
          if (seen.has(source.url)) continue
          seen.add(source.url)
          added += 1
          if (sources.length < wanted) sources.push(source)
          else dropped = true
        }
        if (added === 0 || sources.length >= wanted) break
      }
      const dead = [...unresponsive]
      if (sources.length === 0 && dead.length > 0) {
        throw webError(
          `SearXNG returned no results and ${dead.length} engine(s) failed on this query: ${dead.join(', ')}. ` +
          'Coverage was incomplete, so this is not evidence that no results exist — retry or narrow the query.',
          'WEB_PROVIDER_ERROR',
        )
      }
      const content = buildSearchContent({
        unresponsiveEngines: dead,
        answers,
        truncated: dropped,
        timeRange: typeof options.timeRange === 'string' ? options.timeRange.trim() : '',
      })
      return {
        ...content !== undefined ? { content } : {},
        sources,
        truncated: dropped,
      }
    },
  }
  ctx.web.registerSearchProvider(provider)
}
