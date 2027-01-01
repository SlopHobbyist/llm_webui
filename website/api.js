/* Everything the page asks of backend/server.py, which keeps the chats and talks
   to LM Studio. It knows nothing of the page: script.js calls window.Api and shows
   what comes back. */
(function () {
  'use strict';

  async function open(path, options) {
    var response;
    try {
      response = await fetch(path, options);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new Error('No answer from backend/server.py');
    }
    if (response.ok) return response;
    var body = await response.json().catch(function () { return null; });
    var error = new Error(body && body.error ? body.error :
      'This needs the page to be served by backend/server.py. If it was updated, start it again.');
    /* The chat is not the one that was opened. */
    error.conflict = response.status === 409;
    throw error;
  }

  async function get(path) { return (await open(path)).json(); }

  function sending(method, body, signal) {
    return {
      method: method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal
    };
  }

  async function send(method, path, body, signal) {
    return (await open(path, sending(method, body, signal))).json();
  }

  function address(id) { return '/api/chat?' + new URLSearchParams({ id: id }); }

  /* LM Studio wraps an error of its engine in another one. */
  function reason(error) {
    var text = String(error && error.message || error);
    var size = /"n_prompt_tokens":(\d+),"n_ctx":(\d+)/.exec(text);
    if (size) {
      return 'This chat is ' + Number(size[1]).toLocaleString() + ' tokens long, and the model was loaded with room for ' +
        Number(size[2]).toLocaleString() + '. Load it with a longer context in the Models tab.';
    }
    var inner = /"message":"((?:[^"\\]|\\.)*)"/.exec(text);
    return inner ? inner[1] : text;
  }

  window.Api = {
    /* { address, models }. backend/lmstudio.py has what is in a model. */
    models: function () { return get('/api/models'); },
    /* Takes { model, context, alone, again }, returns { id }. */
    load: function (wanted, signal) { return send('POST', '/api/load', wanted, signal); },
    unload: function (id) { return send('POST', '/api/unload', { id: id }); },

    /* { chats: [{ id, title, model, updated, version }] } */
    chats: function () { return get('/api/chats'); },
    /* { chat, version } */
    read: function (id) { return get(address(id)); },
    /* { version }. The version that goes in is null for a new chat. */
    save: function (id, chat, version) { return send('PUT', address(id), { chat: chat, version: version }); },
    remove: function (id) { return send('DELETE', address(id), {}); },

    /* Gets a reply, calling "got" with each piece: { text, thinking, finish, usage },
       of which most are missing each time. */
    reply: async function (body, signal, got) {
      var response = await open('/api/reply', sending('POST', body, signal));
      var reader = response.body.getReader();
      var decoder = new TextDecoder();
      var rest = '';
      var done = false;
      for (;;) {
        var part;
        try {
          part = await reader.read();
        } catch (e) {
          if (e.name === 'AbortError') throw e;
          break;
        }
        if (part.done) break;
        var lines = (rest + decoder.decode(part.value, { stream: true })).split('\n');
        rest = lines.pop();
        lines.forEach(function (line) {
          if (line.indexOf('data:') !== 0) return;
          var data = line.slice(5).trim();
          if (data === '[DONE]') { done = true; return; }
          var event = JSON.parse(data);
          if (event.error) throw new Error(reason(event.error));
          var choice = event.choices && event.choices[0];
          var delta = choice && choice.delta || {};
          got({
            text: delta.content,
            thinking: delta.reasoning_content || delta.reasoning,
            finish: choice && choice.finish_reason,
            usage: event.usage
          });
        });
      }
      if (!done) throw new Error('The connection to LM Studio broke off before the reply was finished');
    }
  };
})();
