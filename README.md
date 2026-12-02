# mistral-php-middleman

> **Not affiliated with Mistral AI.** This is an independent, community-built
> helper. It is not endorsed by, sponsored by, or affiliated with Mistral AI.
> "Mistral" and "Agents SDK" are trademarks of their respective owner.

> **Scope:** this proxy targets the **Agents SDK v2 session API only**
> (`/v2/agents/sessions...` on the Mistral control plane). It does not cover
> the legacy v1 Agents/Conversations API (`/v1/...`).

A minimal PHP middleman between a browser-side JavaScript app and a Mistral
managed agent (Agents SDK, `agents deploy` / `agents serve`). The Mistral API key lives only in a gitignored `config.php` on
the server; the browser sends plain requests to `proxy.php`, which injects the
key and forwards everything (method, query, body, streaming) to
`https://api.mistral.ai`.

## Files

| File | Purpose |
|---|---|
| `config.example.php` | Template for the server-side config (committed) |
| `config.php` | Real config with the API key (**gitignored, never commit**) |
| `proxy.php` | Generic pass-through proxy with a path whitelist |
| `.htaccess` | Apache: root `/` serves an info/health response; clean paths like `/v2/agents/...` route into `proxy.php` (needs `mod_rewrite` + `AllowOverride`) |
| `nginx.conf.example` | The same routing for nginx (php-fpm), incl. SSE-friendly timeouts |
| `client.js` | Browser client for the v2 session API: SSE streaming, session id tracking, localStorage |

## Setup

1. On the server, next to `proxy.php`:
   ```sh
   cp config.example.php config.php
   # edit config.php and set mistral_api_key, agent_name (and allowed_origin)
   ```
2. Upload `proxy.php`, `config.php`, `.htaccess` to your PHP
   host (Apache with `mod_rewrite` enabled), and `client.js` to your JS app.
   With the `.htaccess`, both URL styles work: `proxy.php?endpoint=/v2/agents/sessions`
   and the clean path `/v2/agents/sessions`. Visiting `/` returns a
   small JSON info/health response.
3. In `config.php`, set `allowed_origin` to your JS app's origin instead of
   `'*'` before going to production. If another layer (web server, framework)
   already sends `Access-Control-Allow-Origin`, set `'allowed_origin' => null`
   so the proxy emits no CORS headers and the header is not duplicated.
4. Which upstream to forward to: `base_url` must be the service that
   implements the `/v2/agents/...` sessions API. For Mistral cloud managed
   agents that is `https://api.mistral.ai` — the control plane is
   `https://api.mistral.ai/v2/agents/...`. Set `'agent_name' => 'your-agent-name'`
   (the name is the stable handle; `ag-...` ids change on every redeploy).
   The browser calls `/v2/agents/sessions`; the proxy forwards to
   `https://api.mistral.ai/v2/agents/sessions` and injects `agent_name`
   into the POST body.
   **Do not** set `base_url` to the host where the middleman itself runs
   (your own app server): that host only exposes the middleman routes, so
   `/v2/agents/...` 404s there.

## Troubleshooting

- Upstream answers `404 {"detail":"Not Found"}` on `/v2/agents/...`: the
  proxy reached the wrong host (`base_url` points at the middleman's own
  server instead of `https://api.mistral.ai`), or `agent_name` is not a
  live agent name in that workspace. Prefer the agent **name**: it is the
  stable handle, while an `ag-...` id changes on every redeploy and can go
  stale. Fix `config.php`, not the client code.
- 401/403 from upstream: the `mistral_api_key` in `config.php` is missing,
  revoked, or its role cannot access the agent.
- `... has no default agent definition` from upstream: `agent_name` reached
  the server empty — the config key must be `'agent_name' => 'your-agent-name'`
  (an old `'agent_id'` key still works as a fallback), and the deployed
  `proxy.php` must be the version that injects it into the POST body. Redeploy
  the files from this repo and check `config.php`.
- 400 `endpoint not allowed` from the proxy itself: the browser used a path
  outside `allowed_prefixes` (`/v2/agents/`).

## Smoke test (run on the server that hosts the middleman; no API key needed
in the curl command, the proxy adds it)

```sh
curl https://<middleman-host>[path]/                              # info JSON
curl -X POST https://<middleman-host>[path]/v2/agents/sessions \
     -H 'Content-Type: application/json' -d '{}'                 # -> {"agent_session": {"agent_session_id": ...}}
```

`[path]` is the directory you uploaded the files to (empty if at the web
root, e.g. `/managed` if uploaded there — a subdirectory is fine). The
`.htaccess` rules are relative to that directory, so `/managed/v2/...` routes
to `/managed/proxy.php`. `client.js` defaults to the relative `proxy.php`,
which resolves against the page's URL — if your JS app is served from a
different directory or origin, set it explicitly:
`Middleman.configure({ proxyBase: '/managed' })` or a full URL.

## How the browser talks to the agent

The managed agent speaks the v2 session API: start a session, send turns,
follow the event stream. See [docs/js-integration.md](docs/js-integration.md)
for plain-JS instructions (what to send to start, how to keep the session id
to continue, how to show reasoning vs. the final message).

```html
<script src="client.js"></script>
<script>
  // Point the client at the PHP middleman. Only needed if it is not served
  // from the same origin as this page (the default is './proxy.php').
  Middleman.configure({ proxyBase: 'https://middleman.example.com' });

  // The agent id/name lives in config.php on the server; no agent id here.
  const sessionId = await Middleman.startSession();

  const { answer, reasoning, cursor } = await Middleman.sendMessage({
    sessionId,
    text: 'Hello!',
    onChunk: (delta) => console.log(delta),        // reply, streamed live
    onReasoning: (text) => console.log('thinking:', text),
    onFinal: (text) => console.log('final:', text)
  });

  // Next message in the same conversation:
  // await Middleman.sendMessage({ sessionId, text: '...', after: cursor, ... });

  // Read a stored session back: Middleman.getSession(sessionId)
</script>
```

## Security notes

- `config.php` is gitignored; only `config.example.php` is committed.
- The agent name is also server-side: the browser calls
  `/v2/agents/sessions` and `proxy.php` injects `agent_name` from
  `config.php` into the POST body.
- `proxy.php` only ever calls the `base_url` host from the config and only
  forwards paths under `allowed_prefixes` (`/v2/agents/` by default).
- The client's `Authorization` header is never forwarded; the key is injected
  server-side.
- Put the proxy behind HTTPS and restrict `allowed_origin` in production.
- `.htaccess` requires Apache with `AllowOverride` enabled; on nginx use
  `nginx.conf.example` (php-fpm `location` blocks, `fastcgi_read_timeout`
  raised for the SSE event stream).
