// Browser-side client for the PHP middleman.
// Sends everything through proxy.php (the API key never reaches the browser),
// tracks the conversation/execution id and stores the full response text in
// localStorage once the stream is done.
(function (global) {
  'use strict';

  var STORAGE_PREFIX = 'middleman:conversation:';
  var STORAGE_INDEX = 'middleman:index';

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

  function extractDelta(payload) {
    if (!payload || typeof payload !== 'object') return null;
    if (payload.choices && payload.choices[0] && payload.choices[0].delta && typeof payload.choices[0].delta.content === 'string') {
      return payload.choices[0].delta.content;
    }
    if (payload.delta && typeof payload.delta.content === 'string') return payload.delta.content;
    if (typeof payload.content === 'string') return payload.content;
    return null;
  }

  function extractId(payload) {
    if (!payload || typeof payload !== 'object') return null;
    return payload.conversation_id || payload.execution_id || payload.id || null;
  }

  // Consumes an SSE response, returns { fullText, conversationId }.
  async function readSseStream(response, onChunk) {
    var reader = response.body.getReader();
    var decoder = new TextDecoder();
    var buffer = '';
    var fullText = '';
    var conversationId = null;
    var finished = false;

    while (!finished) {
      var chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      var sep;
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        var rawEvent = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        var lines = rawEvent.split('\n');
        for (var i = 0; i < lines.length; i++) {
          var line = lines[i];
          if (line.indexOf('data:') !== 0) continue;
          var data = line.slice(5).trim();
          if (data === '[DONE]') { finished = true; continue; }
          var payload;
          try {
            payload = JSON.parse(data);
          } catch (e) {
            fullText += data;
            if (onChunk) onChunk(data, null);
            continue;
          }
          var id = extractId(payload);
          if (id) conversationId = id;
          var delta = extractDelta(payload);
          if (delta !== null) {
            fullText += delta;
            if (onChunk) onChunk(delta, payload);
          }
        }
      }
    }
    return { fullText: fullText, conversationId: conversationId };
  }

  function storeConversation(id, fullText, meta) {
    if (!id) return;
    var record = {
      id: id,
      text: fullText,
      storedAt: new Date().toISOString(),
      meta: meta || null
    };
    try {
      localStorage.setItem(STORAGE_PREFIX + id, JSON.stringify(record));
      var index = listConversationIds();
      if (index.indexOf(id) === -1) {
        index.push(id);
        localStorage.setItem(STORAGE_INDEX, JSON.stringify(index));
      }
    } catch (e) { /* storage may be unavailable (private mode); ignore */ }
  }

  function listConversationIds() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_INDEX) || '[]');
    } catch (e) {
      return [];
    }
  }

  function getConversation(id) {
    try {
      var raw = localStorage.getItem(STORAGE_PREFIX + id);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  // Sends a chat completion to the managed agent through the middleman.
  // The agent id is configured server-side; the proxy rewrites the
  // 'default' placeholder below to the real id from config.php.
  // options: { messages, conversationId, onChunk, store (default true) }
  // Returns { fullText, conversationId, response }.
  async function chat(options) {
    var body = {
      messages: options.messages,
      stream: true
    };
    if (options.conversationId) body.conversation_id = options.conversationId;

    var response = await fetch(proxyUrl('/v1/agents/default/completions'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      throw new Error('Middleman returned HTTP ' + response.status + ': ' + (await response.text()));
    }

    var result = await readSseStream(response, options.onChunk);
    if (options.store !== false) {
      storeConversation(result.conversationId, result.fullText, null);
    }
    result.response = response;
    return result;
  }

  // Resumes a workflow execution stream (same as the old stream.php?session=&last=).
  // Returns { fullText, conversationId }.
  async function resumeExecution(executionId, lastEventId, onChunk) {
    var response = await fetch(proxyUrl('/v1/workflows/executions/' + encodeURIComponent(executionId) + '/stream', {
      last_event_id: lastEventId
    }), {
      method: 'GET',
      headers: { 'Accept': 'text/event-stream' }
    });
    if (!response.ok) {
      throw new Error('Middleman returned HTTP ' + response.status + ': ' + (await response.text()));
    }
    var result = await readSseStream(response, onChunk);
    storeConversation(result.conversationId || executionId, result.fullText, { executionId: executionId });
    return result;
  }

  var SESSION_PREFIX = 'middleman:session:';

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

  function handleSessionEvent(event, handlers, state) {
    var type = event.type || (event.payload && event.payload.type) || '';
    var payload = event.payload || event;
    if (handlers.onEvent) handlers.onEvent(event);
    if (payload.turn_id) state.turnId = payload.turn_id;
    if (type === 'text_delta') {
      var delta = payload.text || '';
      state.answer += delta;
      if (handlers.onChunk) handlers.onChunk(delta, event);
    } else if (type === 'entry_completed') {
      var entry = payload.entry || payload;
      var entryType = entry.type || '';
      var text = typeof entry.text === 'string' ? entry.text
        : (typeof entry.content === 'string' ? entry.content : '');
      if (entryType.indexOf('reasoning') !== -1 || entryType === 'thinking') {
        state.reasoning += text;
        if (handlers.onReasoning) handlers.onReasoning(text, event);
      } else if (entry.role === 'assistant') {
        state.answer = text || state.answer;
        if (handlers.onFinal) handlers.onFinal(text, event);
      }
    } else if (type === 'turn_ended') {
      state.done = true;
    }
  }

  // Start a session with the managed agent. Returns the session id,
  // which is the id you keep to continue the conversation.
  async function startSession(options) {
    var response = await fetch(proxyUrl('/v2/agents/default/sessions'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify((options && options.body) || {})
    });
    if (!response.ok) {
      throw new Error('Middleman returned HTTP ' + response.status + ': ' + (await response.text()));
    }
    var data = await response.json();
    var sessionId = data.id || data.session_id;
    storeSession(sessionId, {});
    return sessionId;
  }

  // Follow a session's event stream (SSE) until the turn ends or the stream
  // closes. after = last event id you saw (cursor) to resume without repeats.
  // Returns { answer, reasoning, cursor, turnId }.
  async function watchSession(sessionId, after, handlers) {
    handlers = handlers || {};
    var params = {};
    if (after) params.after = after;
    var response = await fetch(proxyUrl('/v2/agents/default/sessions/' + encodeURIComponent(sessionId) + '/events', params), {
      method: 'GET',
      headers: { 'Accept': 'text/event-stream' }
    });
    if (!response.ok) {
      throw new Error('Middleman returned HTTP ' + response.status + ': ' + (await response.text()));
    }

    var reader = response.body.getReader();
    var decoder = new TextDecoder();
    var buffer = '';
    var state = { answer: '', reasoning: '', cursor: after || null, turnId: null, done: false };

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
        var event;
        try { event = JSON.parse(data); } catch (e) { continue; }
        if (eventId) state.cursor = eventId;
        handleSessionEvent(event, handlers, state);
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
    var turnResponse = await fetch(proxyUrl('/v2/agents/default/sessions/' + encodeURIComponent(sessionId) + '/turns'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ input: [{ type: 'text', text: options.text }] })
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
    chat: chat,
    resumeExecution: resumeExecution,
    startSession: startSession,
    sendMessage: sendMessage,
    watchSession: watchSession,
    getSession: getSession,
    getConversation: getConversation,
    listConversationIds: listConversationIds
  };
})(window);
