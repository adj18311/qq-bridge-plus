# Web_Search module

`Web_Search` owns the optional `web_search` and `web_fetch` tools and the two
preset fragments listed in `manifest.json`. The module id remains `web-search`;
the host must use an explicit module entry. The directory name `Web_Search` (underscore + capital S) differs from the module id `web-search` (hyphen + lowercase), so the default entry rule `<selectableRoot>/<id>/index.mjs` resolves to `Selectable/web-search/index.mjs`, which does not exist. This is **not** a case-sensitivity issue and cannot be rescued by a case-insensitive filesystem; the explicit entry is required on every platform, including Windows:

```json
{ "id": "web-search", "enabled": true, "entry": "Web_Search/index.mjs" }
```

The MCP server remains a separate process named `web-search-safe`. Its thin host
loads this module's `registerTools({ registerTool, hostPaths })` and supplies the
resolved `projectRoot`, `basicRoot`, and optional `configFile`.

## Paths and configuration

`registerTools` dynamically imports the shared
`<basicRoot>/src/safe-fetch.js`; it does not carry a second copy of the SSRF,
redirect, or allowed-port policy. The resolved `configFile` is used by both
search configuration (`webSearch`) and `webFetch.allowFakeIp`. When no explicit
config file is provided, both use `<projectRoot>/config.json`. Read/parse errors
for the fetch flag retain the existing fail-closed default (`allowFakeIp: false`).

The search API is exported from `web-search.mjs` as
`webSearch(query, { root, configFile, config, provider, deps })`. `root` retains
its compatibility meaning as the config root; `configFile` overrides the
derived `<root>/config.json`. A direct production call that does not inject
backends must also pass `basicRoot`, which is the sole locator for shared
`safe-fetch.js`. `createWebSearch(deps)` binds injected backends for offline
callers. `registerTools` accepts optional `deps` for isolated tests; production
calls omit it and use the Basic implementation.

## Lifecycle and safety

`create()` performs no config reads, filesystem writes, or safe-fetch imports.
`start()` only registers the QQ chat and v2 prompt fragments in staging; the
MCP process handles actual tool registration separately. Both tools are
read-only. Search terms are sanitized, results and fetched content are marked
as untrusted and truncated, and `web_fetch` checks the allowed port before
calling shared safe-fetch with redirect-port enforcement enabled.

The two `prompt/*.yml` files are owned by the prompt-fragments work item. They
are raw text fragments, not YAML objects. Keep their paths, preset assignments,
and headings aligned with `manifest.json` and `index.mjs`.
