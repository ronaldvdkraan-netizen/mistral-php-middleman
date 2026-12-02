# Integrating from a plain-JS browser app

Everything below goes through the PHP middleman (`proxy.php`). The browser
never sees the API key or the agent name; the proxy injects `agent_name` from
`config.php` into session-creation requests.

The managed-agent v2 API (control plane `https://api.mistral.ai/v2/agents`)
has these routes:

| Route | Purpose |
|---|---|
| `POST /v2/agents/sessions` | create a session; body names the agent |
| `POST /v2/agents/sessions/{id}/commands` | send a message (starts a turn) |
| `GET /v2/agents/sessions/{id}/events?cursor=<cursor>` | live event stream (SSE) |
| `GET /v2/agents/sessions/{id}/events/history` | paged stored events |

## 1. What to send to start

```js
// 1. Start a session. The proxy adds agent_name + session_protocol server-side;
//    idempotency_key is required by the API — send your own stable UUID if you
//    retry this call (the proxy fills in a random one when absent).
let res = await fetch('proxy.php?endpoint=/v2/agents/sessions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ idempotency_key: crypto.randomUUID() })
});
let data = await res.json();
let sessionId = data.agent_session.id;   // <-- keep this, it is the conversation id

// 2. Send the first message as a command (starts a turn)
res = await fetch(
  'proxy.php?endpoint=/v2/agents/sessions/' + encodeURIComponent(sessionId) + '/commands',
  {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'message',
      command_id: crypto.randomUUID(),
      message: { role: 'user', parts: [{ type: 'text', text: 'Hello!' }] }
    })
  }
);
```

(With `client.js` loaded: `const id = await Middleman.startSession()` and
`await Middleman.sendMessage({ sessionId: id, text: 'Hello!' })`.)

## 2. How to get the id to continue the conversation

- The **session id** (`data.agent_session.id` from step 1) identifies the whole
  conversation. Store it (e.g. `localStorage`) and reuse it for every next
  `POST .../sessions/<sessionId>/commands`; history continues server-side.
- While following the event stream, every SSE event has an `id:` line. Keep
  the **last event id** as your cursor; pass it as `?cursor=<id>` to resume
  the stream without repeats or gaps.

```js
let res = await fetch(
  'proxy.php?endpoint=/v2/agents/sessions/' + sessionId + '/events&cursor=' + encodeURIComponent(cursor),
  { headers: { 'Accept': 'text/event-stream' } }
);
```

## 3. How to show reasoning and the final message

Read the event stream (SSE). Each `data:` frame is
`{"sequence": "...", "event": {"id": ..., "turn_id": ..., "payload": {"type": ..., ...}}}`.
Switch on `payload.type` (verified against the Agents SDK session-v1 wire format):

| Payload type | Meaning | UI action |
|---|---|---|
| `history_entry_added` | a message entry started; first text in its content blocks | append (`onChunk`); `payload.channel === "thinking"` → reasoning (`onReasoning`) |
| `history_entry_patched` | more text appended to a message being written (`patches`, JSON-patch `add` ops on `.../text`) | append the added text (`onChunk` / `onReasoning`) |
| `history_entry_completed` | an entry is final; full text in its content blocks | assistant + channel `message` → final reply (`onFinal`); channel `thinking` → reasoning done |
| `turn_terminated` | the turn ended; `payload` holds the final turn record | store the full answer + cursor |

A message entry looks like `{"type": "message", "payload": {"role": "assistant", "channel": "thinking" \| "message", "content": [{"type": "text", "text": "..."}]}}` — `channel: "thinking"` is the reasoning, `channel: "message"` (or absent) with `role: "assistant"` is the answer.

Plain-JS reading of the stream:

```js
function entryText(e) {
  const c = (e.payload && e.payload.content) || e.content || [];
  return Array.isArray(c) ? c.filter(b => b.type === 'text').map(b => b.text).join('') : '';
}
function patchedText(patches) {
  return (patches || []).map(p =>
    p.op === 'add' && typeof p.value === 'string' ? p.value
    : p.op === 'add' && p.value && p.value.type === 'text' ? p.value.text : '').join('');
}
function entryChannel(e) { return (e.payload && e.payload.channel) || null; }
function entryRole(e) { return (e.payload && e.payload.role) || e.role || null; }

async function followEvents(sessionId, cursor, onChunk, onReasoning, onFinal) {
  const res = await fetch(
    'proxy.php?endpoint=/v2/agents/sessions/' + sessionId + '/events' +
    (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    { headers: { 'Accept': 'text/event-stream' } }
  );
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', lastId = cursor || null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sep;
    while ((sep = buffer.indexOf('\n\n')) !== -1) {
      const raw = buffer.slice(0, sep); buffer = buffer.slice(sep + 2);
      let id = null, data = '';
      for (const line of raw.split('\n')) {
        if (line.startsWith('id:')) id = line.slice(3).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (id) lastId = id;
      if (!data || data === '[DONE]') continue;
      const frame = JSON.parse(data);
      const ev = frame.event || frame;
      const p = ev.payload || ev;
      const type = p.type || '';
      if (type === 'history_entry_added' || type === 'history_entry_patched') {
        const entry = p.entry || {};
        const text = entryText(entry) || patchedText(p.patches);
        if (text) (entryChannel(entry) === 'thinking' ? onReasoning : onChunk)(text);
      } else if (type === 'history_entry_completed') {
        const e = p.entry || {};
        const text = entryText(e);
        if (entryRole(e) === 'assistant') {
          if (entryChannel(e) === 'thinking') onReasoning(text); else onFinal(text);
        }
      } else if (type === 'turn_terminated') {
        return lastId; // store everything: session id, cursor, final answer
      }
    }
  }
  return lastId;
}
```

When the turn ends, persist the result so a page reload can resume:

```js
localStorage.setItem('middleman:session:' + sessionId, JSON.stringify({
  id: sessionId, cursor, answer, reasoning, updatedAt: new Date().toISOString()
}));
```

`client.js` implements all of this: `Middleman.startSession()`,
`Middleman.sendMessage({ sessionId, text, after, onChunk, onReasoning, onFinal })`,
`Middleman.watchSession(sessionId, after, handlers)`, and
`Middleman.getSession(sessionId)` to read the stored record back.

## Notes

- Route shapes verified against the Agents SDK 1.1.x sessions client
  (`POST /v2/agents/sessions`, `/sessions/{id}/commands`,
  `/sessions/{id}/events`). The middleman forwards any path under
  `/v2/agents/` (see `allowed_prefixes`).
- All event-stream calls must carry `Accept: text/event-stream`; the proxy
  then forwards chunks immediately instead of buffering.
- Set `allowed_origin` in `config.php` to your app's origin in production.
