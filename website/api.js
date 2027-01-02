/* Everything the page asks of backend/server.py, which keeps the chats and talks
   to LM Studio and Strata. It knows nothing of the page: script.js calls window.Api and shows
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
    var error = new Error(body && body.error ? reason(body.error) :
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
    /* LM Studio's and then Strata's. */
    var size = /"n_prompt_tokens":(\d+),"n_ctx":(\d+)/.exec(text) ||
      /prompt \((\d+) tokens\) leaves no room to answer in the context \((\d+)\)/.exec(text);
    if (size) {
      return 'This chat is ' + Number(size[1]).toLocaleString() + ' tokens long, and the model was loaded with room for ' +
        Number(size[2]).toLocaleString() + '. Load it with a longer context in the Models tab.';
    }
    var inner = /"message":"((?:[^"\\]|\\.)*)"/.exec(text);
    return inner ? inner[1] : text;
  }

  /* Why a reply ended, as LM Studio and Strata call it. */
  var FINISH = { length: 'length', maxPredictedTokensReached: 'length', contextLengthReached: 'length', userStopped: 'stopped' };
  var FAILED = { failed: 'LM Studio could not finish the reply', modelUnloaded: 'The model was unloaded' };

  window.Api = {
    /* { backend, backends, address, threads, arguments, models, problem }. "backend" is
       the id of the one in use, or null while none is picked, and "backends" has
       { id, name, there } for each, with whether it is installed. "address" is LM
       Studio's. "threads" is how many the computer has, if that is known, and
       "arguments" whether llama.cpp's can be set from here. "problem" is what went
       wrong if the backend did not answer. backend/lmstudio.py has what is in a model. */
    models: function () { return get('/api/models'); },
    /* Puts a backend in use, for every device. */
    pick: function (id) { return send('POST', '/api/backend', { id: id }); },
    /* { load, asked, reply }: what a model was loaded with, the part of it that was
       asked for from here, and what its replies go by. settings.js has what is in them. */
    settings: function (id) { return get('/api/settings?' + new URLSearchParams({ id: id })); },
    /* Takes { model, settings }, returns { gpu, total, fits }, the first two in bytes.
       Strata has { text, fits }, with what it says of it. */
    estimate: function (wanted) { return send('POST', '/api/estimate', wanted); },
    /* How long a text is for a loaded model: { tokens } */
    count: function (id, text) { return send('POST', '/api/count', { id: id, text: text }); },
    /* Takes { model, settings, alone, again }, returns { id }. */
    load: function (wanted, signal) { return send('POST', '/api/load', wanted, signal); },
    unload: function (id) { return send('POST', '/api/unload', { id: id }); },

    /* { chats: [{ id, title, model, updated, version }] } */
    chats: function () { return get('/api/chats'); },
    /* { chat, version } */
    read: function (id) { return get(address(id)); },
    /* { version }. The version that goes in is null for a new chat. */
    save: function (id, chat, version) { return send('PUT', address(id), { chat: chat, version: version }); },
    remove: function (id) { return send('DELETE', address(id), {}); },

    /* Gets a reply to { model, settings, messages }. Calls "got" with each piece,
       { text } or { thinking }, and at the end with { finish, tokens, total }. */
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
          var piece = JSON.parse(data);
          if (piece.error) throw new Error(reason(piece.error));
          if (piece.finish) {
            if (FAILED[piece.finish]) throw new Error(FAILED[piece.finish]);
            done = true;
            piece.finish = FINISH[piece.finish] || 'stop';
          }
          got(piece);
        });
      }
      if (!done) throw new Error('The connection broke off before the reply was finished');
    }
  };
})();
