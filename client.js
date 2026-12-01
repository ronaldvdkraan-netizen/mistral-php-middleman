// Browser-side client for the PHP middleman.
// Sends everything through proxy.php (the API key never reaches the browser),
// works with the managed agent's v2 session API: start a session, send turns,
// follow the SSE event stream, and store the result per session id.
(function (global) {
  'use strict';

  var SESSION_PREFIX = 'middleman:session:';

  // Where the PHP middleman lives. Defaults to 'proxy.php' on the same
  // origin; override with Middleman.configure({ proxyBase: 'https://...' }).
  var proxyBase = 'proxy.php';

  function configure(options) {
    if (options && typeof options.proxyBase === 'string') {
      proxyBase = options.proxyBase.replace(/\/+$/, '') + '/proxy.php';
    }
  }

  function proxyUrl(endpoint, params) {
    var query = { endpoint: endpoint };
    if (params) {
      for (var k in params) {
        if (Object.prototype.hasOwnProperty.call(params, k) && params[k] !== undefined && params[k] !== null && params[k] !== '') {
          query[k] = params[k];
        }
      }
    }
    var parts = [];
    for (var key in query) {
      if (Object.prototype.hasOwnProperty.call(query, key)) {
        parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(query[key]));
      }
    }
    return proxyBase + '?' + parts.join('&');
  }

  function storeSession(sessionId, data) {
    if (!sessionId) return;
    try {
      var existing = getSession(sessionId) || {};
      var record = {
        id: sessionId,
        cursor: data.cursor !== undefined ? data.cursor : existing.cursor || null,
        answer: data.answer !== undefined ? data.answer : existing.answer || '',
        reasoning: data.reasoning !== undefined ? data.reasoning : existing.reasoning || '',
        updatedAt: new Date().toISOString()
      };
      localStorage.setItem(SESSION_PREFIX + sessionId, JSON.stringify(record));
    } catch (e) { /* storage may be unavailable; ignore */ }
  }

  function getSession(sessionId) {
    try {
      var raw = localStorage.getItem(SESSION_PREFIX + sessionId);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function entryText(entry) {
    var content = (entry && entry.payload && entry.payload.content) || entry.content || [];
    if (typeof content === 'string') return content;
    var out = '';
    for (var i = 0; i < content.length; i++) {
      if (content[i] && content[i].type === 'text' && typeof content[i].text === 'string') out += content[i].text;
    }
    return out;
  }

  function entryChannel(entry) {
    return (entry && entry.payload && entry.payload.channel) || null;
  }

  function entryRole(entry) {
    return (entry && entry.payload && entry.payload.role) || entry.role || null;
  }

  // Wire format (session v1): each SSE data frame is
  //   {"sequence": "...", "event": {"id": ..., "turn_id": ..., "payload": {"type": ..., ...}}}
  // Known payload types: history_entry_added / history_entry_patched /
  // history_entry_completed, turn_started / turn_updated / turn_terminated,
  // session_updated / session_terminated, callback_opened / callback_resolved, notice.
  function handleSessionEvent(frame, handlers, state) {
    var event = frame.event || frame;
    var payload = event.payload || event;
    var type = payload.type || event.type || '';
    if (handlers.onEvent) handlers.onEvent(event);
    if (event.turn_id) state.turnId = event.turn_id;
    if (type === 'history_entry_added' || type === 'history_entry_patched') {
      var entry = payload.entry;
      var entryId = payload.entry_id || (entry && entry.id);
      var text;
      if (type === 'history_entry_added') {
        text = entryText(entry);
        if (entryId) state.entries[entryId] = entry;
      } else {
        var patches = payload.patches || [];
        text = '';
        for (var i = 0; i < patches.length; i++) {
          var p = patches[i];
          if (p.op === 'add' && typeof p.value === 'string' && /\/text$/.test(p.path)) text += p.value;
          else if (p.op === 'add' && p.value && p.value.type === 'text' && typeof p.value.text === 'string') text += p.value.text;
        }
        entry = state.entries[entryId] || null;
      }
      if (!text) return;
      var channel = entryChannel(entry);
      var role = entryRole(entry);
      if (role === 'assistant' && channel === 'thinking') {
        state.reasoning += text;
        if (handlers.onReasoning) handlers.onReasoning(text, event);
      } else if (role === 'assistant' || role === null) {
        state.answer += text;
        if (handlers.onChunk) handlers.onChunk(text, event);
      }
    } else if (type === 'history_entry_completed') {
      var done = payload.entry || payload;
      var full = entryText(done);
      var ch = entryChannel(done);
      var r = entryRole(done);
      if (r === 'assistant' && ch === 'thinking') {
        state.reasoning = full || state.reasoning;
        if (handlers.onReasoning) handlers.onReasoning(state.reasoning, event);
      } else if (r === 'assistant') {
        state.answer = full || state.answer;
        if (handlers.onFinal) handlers.onFinal(state.answer, event);
      }
    } else if (type === 'turn_terminated' || type === 'session_terminated') {
      state.done = true;
    }
  }

  function uuid() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }

  // Start a session with the managed agent. Returns the session id,
  // which is the id you keep to continue the conversation.
  // The proxy injects agent_name from config.php into the POST body.
  async function startSession(options) {
    var body = (options && options.body) || {};
    if (!body.idempotency_key) body.idempotency_key = uuid();
    var response = await fetch(proxyUrl('/v2/agents/sessions'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      throw new Error('Middleman returned HTTP ' + response.status + ': ' + (await response.text()));
    }
    var data = await response.json();
    var sessionId = (data.agent_session && (data.agent_session.agent_session_id || data.agent_session.id))
      || data.agent_session_id || data.id || data.session_id;
    storeSession(sessionId, {});
    return sessionId;
  }

  // Follow a session's event stream (SSE) until the turn ends or the stream
  // closes. after = last event id you saw (cursor) to resume without repeats.
  // Returns { answer, reasoning, cursor, turnId }.
  async function watchSession(sessionId, after, handlers) {
    handlers = handlers || {};
    var params = {};
    if (after) params.cursor = after;
    var response = await fetch(proxyUrl('/v2/agents/sessions/' + encodeURIComponent(sessionId) + '/events', params), {
      method: 'GET',
      headers: { 'Accept': 'text/event-stream' }
    });
    if (!response.ok) {
      throw new Error('Middleman returned HTTP ' + response.status + ': ' + (await response.text()));
    }

    var reader = response.body.getReader();
    var decoder = new TextDecoder();
    var buffer = '';
    var state = { answer: '', reasoning: '', cursor: after || null, turnId: null, done: false, entries: {} };

    while (!state.done) {
      var chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      var sep;
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        var rawEvent = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        var eventId = null;
        var dataLines = [];
        var lines = rawEvent.split('\n');
        for (var i = 0; i < lines.length; i++) {
          if (lines[i].indexOf('id:') === 0) eventId = lines[i].slice(3).trim();
          else if (lines[i].indexOf('data:') === 0) dataLines.push(lines[i].slice(5).trim());
        }
        var data = dataLines.join('\n');
        if (data === '') continue;
        if (data === '[DONE]') { state.done = true; continue; }
        var frame;
        try { frame = JSON.parse(data); } catch (e) { continue; }
        var ev = frame.event || frame;
        if (ev.id || frame.sequence || eventId) state.cursor = ev.id || frame.sequence || eventId;
        handleSessionEvent(frame, handlers, state);
      }
    }
    return state;
  }

  // Send a message as a new turn in an existing session, then follow the
  // event stream until the turn ends.
  // options: { sessionId, text, after, onChunk, onReasoning, onFinal, onEvent, store }
  // Returns { sessionId, turnId, answer, reasoning, cursor }.
  async function sendMessage(options) {
    var sessionId = options.sessionId;
    var turnResponse = await fetch(proxyUrl('/v2/agents/sessions/' + encodeURIComponent(sessionId) + '/commands'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        type: 'message',
        command_id: uuid(),
        message: { role: 'user', parts: [{ type: 'text', text: options.text }] }
      })
    });
    if (!turnResponse.ok) {
      throw new Error('Middleman returned HTTP ' + turnResponse.status + ': ' + (await turnResponse.text()));
    }
    var turn = await turnResponse.json();

    var result = await watchSession(sessionId, options.after || null, {
      onChunk: options.onChunk,
      onReasoning: options.onReasoning,
      onFinal: options.onFinal,
      onEvent: options.onEvent
    });
    result.sessionId = sessionId;
    result.turnId = result.turnId || turn.id || turn.turn_id || null;
    if (options.store !== false) {
      storeSession(sessionId, { cursor: result.cursor, answer: result.answer, reasoning: result.reasoning });
    }
    return result;
  }

  global.Middleman = {
    configure: configure,
    proxyUrl: proxyUrl,
    startSession: startSession,
    sendMessage: sendMessage,
    watchSession: watchSession,
    getSession: getSession
  };
})(window);
