# dsh-web-search-searxng

A SearXNG-backed search provider for the DeepSeek Harness (DSH) web capability
seam (`ctx.web`). It routes the model-facing `web_search` tool to a self-hosted
[SearXNG](https://docs.searxng.org/) instance's JSON API instead of the built-in
DeepSeek search route.

It is meant for instances protected by HTTP Basic auth (or any custom
`Authorization` header): `baseURL` stays clean and the credential lives in an
`authHeader` configuration value.

## Compatibility

- DSH `>=0.3.0-rc.2` (`engines.dsh`), tested on `0.3.0-rc.2`; the
  `ctx.web.registerSearchProvider` API is unchanged in `0.4.0-rc.1`
- Node.js 20+ (uses global `fetch`, `AbortSignal.timeout`, `AbortSignal.any`)
- SearXNG with JSON output enabled in `search.formats`
- No npm dependencies and no build step

## Install

From npm (recommended):

```sh
dsh plugin --profile web add @marker689/dsh-web-search-searxng
```

Or directly from GitHub:

```sh
dsh plugin --profile web add github:Marker689/dsh-web-search-searxng
```

`dsh plugin` installs the package into the selected profile and mounts the
bundle's `web-search-searxng` row. The provider is inert until `baseURL` is
configured.

## Configure

Edit `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (usually
`~/.dsh/profiles/web/cordis.patch.yml`):

```yaml
- id: web
  config:
    fetchProvider: http
    searchProvider: searxng

- id: web-search-searxng
  config:
    baseURL: https://searxng.example.com
    authHeader: Basic <base64 of "user:password">
```

`baseURL` must be an absolute `http` or `https` URL without embedded
credentials, query, or fragment. If the instance does not require
authentication, omit `authHeader`.

The provider registers under the id `searxng`. Pinning
`web.searchProvider: searxng` makes `ctx.web` select it for every model route;
without the pin, adding another usable search provider can make selection
ambiguous.

Optional provider fields:

| Field | Default | Meaning |
| --- | --- | --- |
| `maxResults` | `10` | Per-search source cap (capped by the tool's own bound) |
| `maxPages` | `3` | Maximum result pages fetched when filling `maxResults` |
| `engines` | unset | Comma-separated SearXNG engine names to pin |
| `categories` | unset | SearXNG categories, e.g. `news,science` |
| `language` | unset | SearXNG language code, e.g. `en` |
| `timeRange` | unset | `day`, `week`, `month`, or `year` |
| `userAgent` | `deepseek-harness/dsh-web-search-searxng` | Request User-Agent |
| `timeoutMs` | `20000` | Per-request timeout in milliseconds |

If you already use an MCP SearXNG server, both can coexist, but only the
configured `ctx.web` provider powers the `web_search` tool.

## Behaviour

- Requests `<baseURL>/search?format=json` and reads the standard SearXNG JSON
  response (`results`, `answers`, `unresponsive_engines`).
- Maps results to `web_search` sources (`url`, `title`, `snippet`,
  `publishedAt`) and marks duplicate/trailing results as `truncated`.
- Reports degraded engine coverage in the tool's `content` block instead of
  silently presenting a thin result set.
- Sends `authHeader` verbatim as the `Authorization` header.
- Surfaces HTTP errors, including `401`/`403` with an auth hint, as tool errors.
  It never falls back to DeepSeek.

## Security note

`authHeader` is stored as plain text in the profile patch, like other profile
credentials; keep that file private (`chmod 600` if needed) and never commit it
to a public repository. `baseURL` deliberately rejects embedded URL credentials
because the provider passes it to `fetch` directly.

## Local test

```sh
node --test test/*.test.mjs
```

## License

MIT. Not affiliated with SearXNG or DeepSeek.
