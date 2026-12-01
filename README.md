# mistral-php-middleman

A minimal PHP middleman between a browser-side JavaScript app and a Mistral
managed agent. The Mistral API key lives only in a gitignored `config.php` on
the server; the browser sends plain requests to `proxy.php`, which injects the
key and forwards everything (method, query, body, streaming) to
`https://api.mistral.ai`.

## Files

| File | Purpose |
|---|---|
| `config.example.php` | Template for the server-side config (committed) |
| `config.php` | Real config with the API key (**gitignored, never commit**) |
| `proxy.php` | Generic pass-through proxy with a path whitelist |
| `.htaccess` | Root `/` serves an info/health response; clean paths like `/v2/agents/...` route into `proxy.php` (needs Apache with `mod_rewrite` and `AllowOverride`) |
| `stream.php` | Compatibility wrapper: `stream.php?session=<execution_id>&last=<n>` |
| `client.js` | Browser client: SSE streaming, conversation id tracking, localStorage |

## Setup

1. On the server, next to `proxy.php`:
   ```sh
   cp config.example.php config.php
   # edit config.php and set mistral_api_key, agent_id (and allowed_origin)
   ```
2. Upload `proxy.php`, `stream.php`, `config.php`, `.htaccess` to your PHP
   host (Apache with `mod_rewrite` enabled), and `client.js` to your JS app.
   With the `.htaccess`, both URL styles work: `proxy.php?endpoint=/v2/agents/default/sessions`
   and the clean path `/v2/agents/default/sessions`. Visiting `/` returns a
   small JSON info/health response.
3. In `config.php`, set `allowed_origin` to your JS app's origin instead of
   `'*'` before going to production.
4. Pointing at a custom managed-agent endpoint (e.g. your
   `https://agent-api.animatiestudiolim.nl/v2/`): set
   `'base_url' => 'https://agent-api.animatiestudiolim.nl'` (root without
   `/v2`) and `'agent_id' => 'animation-agent'` (the name works as the agent
   handle; the `ag-...` id also works). The browser then calls
   `/v2/agents/default/sessions` and the proxy forwards to
   `https://agent-api.animatiestudiolim.nl/v2/agents/animation-agent/sessions`.

## Smoke test (run on the server that hosts the middleman; no API key needed
in the curl command, the proxy adds it)

```sh
curl https://<middleman-host>/                                   # info JSON
curl -X POST https://<middleman-host>/v2/agents/default/sessions \
     -H 'Content-Type: application/json' -d '{}'                # -> session id
```

## How the browser talks to the agent

```html
<script src="client.js"></script>
<script>
  // Point the client at the PHP middleman. Only needed if it is not served
  // from the same origin as this page (the default is './proxy.php').
  Middleman.configure({ proxyBase: 'https://middleman.example.com' });

  // The agent id lives in config.php on the server; no agentId needed here.
  let conversationId = null;

  const { fullText, conversationId: id } = await Middleman.chat({
    conversationId,              // pass the id from the previous turn to continue
    messages: [{ role: 'user', content: 'Hello!' }],
    onChunk: (delta) => console.log(delta) // streamed as it arrives
  });
  conversationId = id;           // keep this for the next message
  console.log(fullText);         // complete text, also stored in localStorage
</script>
```

Resuming a workflow execution stream works like the old `stream.php`:

```js
await Middleman.resumeExecution(executionId, lastEventId, onChunk);
// or directly: fetch('stream.php?session=' + executionId + '&last=' + lastEventId)
```

Stored conversations can be read back with
`Middleman.getConversation(id)` and `Middleman.listConversationIds()`.

For the SDK-managed agent (`ag-...` id), the flow is session-based: start a
session, send turns, follow the event stream. See
[docs/js-integration.md](docs/js-integration.md) for plain-JS instructions
(what to send to start, how to keep the session id to continue, how to show
reasoning vs. the final message). The client exposes this as
`Middleman.startSession()`, `Middleman.sendMessage()` and
`Middleman.watchSession()`.

## Security notes

- `config.php` is gitignored; only `config.example.php` is committed.
- The agent id is also server-side: the browser calls
  `/v1/agents/default/completions` and `proxy.php` rewrites `default` to the
  `agent_id` from `config.php`.
- `proxy.php` only ever calls the `base_url` host from the config and only
  forwards paths under `allowed_prefixes` (`/v1/agents/`,
  `/v1/conversations/`, `/v1/workflows/` by default).
- The client's `Authorization` header is never forwarded; the key is injected
  server-side.
- Put the proxy behind HTTPS and restrict `allowed_origin` in production.
- `.htaccess` requires Apache with `AllowOverride` enabled; on nginx, translate
  the two rewrite rules to `location` blocks.
