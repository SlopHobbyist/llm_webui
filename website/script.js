/* Page behavior. It loads after the Wavefront script, which has already turned
   each number input into a stepper by the time this runs, and after api.js and
   markdown.js. */
(function () {
  'use strict';

  function find(selector, root) { return (root || document).querySelector(selector); }

  function each(selector, run, root) {
    Array.prototype.forEach.call((root || document).querySelectorAll(selector), run);
  }

  function make(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  /* A button with an icon in it. The label is a tooltip, and what it is read as. */
  function iconButton(name, label, run) {
    var button = make('button', 'button button-icon button-icon-sm');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.appendChild(UI.icon(name, 'icon-sm'));
    button.addEventListener('click', run);
    return button;
  }

  function textButton(label, className, run) {
    var button = make('button', 'button ' + className, label);
    button.type = 'button';
    button.addEventListener('click', run);
    return button;
  }

  function fail(error) { UI.toast(error.message, { variant: 'danger', duration: 8000 }); }

  /* Runs something that takes a while, with its button showing that. */
  async function busy(button, work) {
    button.disabled = true;
    button.classList.add('is-loading');
    try {
      await work();
    } catch (error) {
      fail(error);
    }
    button.disabled = false;
    button.classList.remove('is-loading');
  }

  function copyJson(value) { return JSON.parse(JSON.stringify(value)); }

  function recall(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
  }
  function store(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  /* Keeps a switch as the visitor left it. Until they touch it, it is as the
     markup has it. */
  function remember(input, key) {
    var saved = recall(key);
    if (saved !== null) input.checked = saved;
    input.addEventListener('change', function () { store(key, input.checked); });
  }

  /* The clipboard is only there on https and localhost, and this page is mostly
     opened at the address of another computer. */
  function copyText(text) {
    function done() { UI.toast('Copied'); }
    function byHand() {
      var scratch = make('textarea');
      scratch.value = text;
      scratch.readOnly = true;
      scratch.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(scratch);
      scratch.select();
      var copied = document.execCommand('copy');
      scratch.remove();
      if (copied) done(); else fail(new Error('This browser does not let the page copy'));
    }
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, byHand);
    else byHand();
  }

  var panel = document.getElementById('panel-chat');
  var log = document.getElementById('log');
  var column = find('.talk-column');
  var composer = find('.talk-composer');
  var messageBox = document.getElementById('message');
  var modelBox = document.getElementById('model');
  var modelToggle = find('[data-model-toggle]');
  var alone = document.getElementById('alone');
  var enterSends = document.getElementById('enter-sends');
  var openThinking = document.getElementById('open-thinking');

  /* A phone's Enter key is the only way to start a new line there. Asking for a
     mouse does not tell: a desktop with a touch screen can say it has none. */
  var phone = /Android|iPhone|iPad|Mobile/.test(navigator.userAgent);
  enterSends.checked = !phone;
  remember(alone, 'llm-alone');
  remember(enterSends, 'llm-enter-sends');
  remember(openThinking, 'llm-open-thinking');

  /* --- State ----------------------------------------------------------------- */
  /* What a chat has. Its file has all but "id" and "version", and the fields that
     start with an underscore.

       title, model     model is the key of one
       options          system, thinking, limit, and sampling, as in the Options
       messages         { role: 'user', text, images: [{ name, url }], files: [{ name, text }] }
                        { role: 'assistant', versions: [version], current: index }

     A version is one try at a reply: text, thinking, model, and when it is done
     thought (seconds), tokens, speed, wait, total (of the chat) and finish, or
     error. */
  var chat = null;
  var chats = [];
  var models = [];
  /* The reply that is being written: { chat, message, version, stage, stop, paint }.
     There is one at a time, and it goes on while another chat is open. */
  var running = null;
  /* The model that is being loaded from here, if any. */
  var loading = null;

  function newId() {
    var bytes = crypto.getRandomValues(new Uint8Array(12));
    return Array.prototype.map.call(bytes, function (byte) { return byte.toString(16).padStart(2, '0'); }).join('');
  }

  function findModel(key) { return models.find(function (model) { return model.key === key; }); }

  function newChat() {
    var last = recall('llm-last') || {};
    var model = findModel(last.model) || models.find(function (model) { return model.loaded.length; }) || models[0];
    return {
      id: newId(),
      version: null,
      title: '',
      model: model ? model.key : last.model || '',
      options: last.options || { system: '', thinking: null, limit: 0, sampling: { on: false } },
      messages: []
    };
  }

  function current(message) { return message.versions[message.current]; }

  /* --- Saving ------------------------------------------------------------------ */
  /* A chat is saved by one request at a time. What changes meanwhile is saved
     right after. */
  async function save(target) {
    if (!target.messages.length || target._gone) return;
    if (target._saving) { target._again = true; return; }
    target._saving = true;
    try {
      do {
        target._again = false;
        try {
          var answer = await Api.save(target.id, {
            title: target.title, model: target.model, options: target.options, messages: target.messages
          }, target.version);
          target.version = answer.version;
        } catch (error) {
          if (!error.conflict) throw error;
          /* Both are kept: the one that is there, and this one beside it. */
          target.id = newId();
          target.version = null;
          target.title += ' (copy)';
          target._again = true;
          if (target === chat) showAddress();
          UI.toast('This chat was changed on another device. Yours is now a copy', { duration: 8000 });
        }
        /* Deleted while it was being saved. */
        if (target._gone) await Api.remove(target.id);
      } while (target._again && !target._gone);
    } catch (error) {
      fail(new Error('The chat is not saved: ' + error.message));
    }
    target._saving = false;
    refreshChats();
  }

  var saveSoon = (function () {
    var timer;
    return function (target) {
      clearTimeout(timer);
      timer = setTimeout(function () { save(target); }, 600);
    };
  })();

  /* --- The list of chats --------------------------------------------------------- */
  var list = find('.talk-chats');
  var chatSearch = find('[data-chat-search]');
  /* The id of the chat whose name is being typed. The list waits for that. */
  var renaming = null;

  function when(seconds) {
    var midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    var days = Math.ceil((midnight / 1000 - seconds) / 86400);
    return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days <= 7 ? 'Last 7 days' : 'Older';
  }

  /* The open chat's name, at the top of the page and on the browser's tab. */
  function showTitle() {
    find('[data-title]').textContent = chat.title || 'New chat';
    document.title = chat.title || 'LLM WebUI';
  }

  function drawChats() {
    showTitle();
    if (renaming) return;
    var focused = list.contains(document.activeElement) && document.activeElement.closest('.talk-chat');
    var focusedId = focused && focused.dataset.id;
    var wanted = chatSearch.value.trim().toLowerCase();
    var heading = '';
    list.textContent = '';
    chats.forEach(function (about) {
      if (about.title.toLowerCase().indexOf(wanted) < 0) return;
      if (when(about.updated) !== heading) {
        heading = when(about.updated);
        list.appendChild(make('p', 'talk-when', heading));
      }
      var row = list.appendChild(make('div', 'talk-chat'));
      row.dataset.id = about.id;
      var button = row.appendChild(make('button', 'nav-item'));
      button.type = 'button';
      button.title = about.title;
      button.appendChild(make('span', '', about.title));
      button.addEventListener('click', function () { openChat(about.id); });
      if (about.id === chat.id) {
        row.classList.add('is-open');
        button.setAttribute('aria-current', 'true');
      }
      if (running && running.chat.id === about.id) {
        var spinner = row.appendChild(make('span', 'spinner spinner-sm'));
        spinner.setAttribute('role', 'img');
        spinner.setAttribute('aria-label', 'Being answered');
      }
      row.append(
        iconButton('edit', 'Rename', function () { rename(row, about); }),
        iconButton('delete', 'Delete', function () { deleteChat(about); })
      );
      if (about.id === focusedId) button.focus({ preventScroll: true });
    });
    if (!list.firstChild) list.appendChild(make('p', 'talk-when', chats.length ? 'No chats match' : 'No saved chats yet'));
  }

  async function refreshChats() {
    try {
      chats = (await Api.chats()).chats;
    } catch (error) { return; }
    drawChats();
  }

  chatSearch.addEventListener('input', drawChats);

  /* The chat itself if the page has it, and otherwise its file. */
  async function fetchChat(id) {
    if (chat && chat.id === id) return chat;
    if (running && running.chat.id === id) return running.chat;
    var answer = await Api.read(id);
    return Object.assign(answer.chat, { id: id, version: answer.version });
  }

  function rename(row, about) {
    var input = make('input', 'input');
    input.value = about.title;
    input.setAttribute('aria-label', 'Name of the chat');
    renaming = about.id;
    row.replaceChildren(input);
    input.focus();
    input.select();

    var ended = false;
    async function end(keep) {
      if (ended) return;
      ended = true;
      var title = input.value.trim();
      renaming = null;
      if (keep && title && title !== about.title) {
        about.title = title;
        drawChats();
        try {
          var target = await fetchChat(about.id);
          target.title = title;
          showTitle();
          await save(target);
        } catch (error) { fail(error); }
      } else {
        drawChats();
      }
    }
    input.addEventListener('blur', function () { end(true); });
    input.addEventListener('keydown', function (event) {
      if (event.isComposing) return;
      if (event.key === 'Enter') { event.preventDefault(); end(true); }
      if (event.key === 'Escape') end(false);
    });
  }

  async function deleteChat(about) {
    try {
      var target = await fetchChat(about.id);
      if (running && running.chat === target) running.stop.abort();
      target._gone = true;
      await Api.remove(target.id);
    } catch (error) { return fail(error); }
    if (target === chat) startChat();
    refreshChats();
    UI.toast('Deleted “' + about.title + '”', {
      duration: 8000,
      action: 'Undo',
      onAction: async function () {
        target._gone = false;
        target.version = null;
        await save(target);
      }
    });
  }

  /* --- Opening a chat -------------------------------------------------------------- */
  /* The address has the chat's id, so that a reload comes back to it. */
  function showAddress() {
    history.replaceState(null, '', chat.messages.length ? '#' + chat.id : location.pathname);
  }

  function show(next) {
    chat = next;
    showAddress();
    fillModels();
    showOptions();
    draw();
    drawChats();
    toEnd();
    view('chat');
  }

  function startChat() {
    show(newChat());
    /* On a phone this would bring up the keyboard. */
    if (!phone) messageBox.focus();
  }

  async function openChat(id) {
    if (chat && chat.id === id) return view('chat');
    try {
      show(await fetchChat(id));
    } catch (error) {
      fail(error);
      refreshChats();
    }
  }

  each('[data-new]', function (button) { button.addEventListener('click', startChat); });

  /* --- Which part shows, and the Options ---------------------------------------------- */
  var narrow = matchMedia('(max-width: 1024px)');
  var optionsToggle = find('[data-options-toggle]');
  var showsOptions = recall('llm-options') !== false;

  function view(name) { panel.dataset.view = name; }

  function applyOptions() {
    panel.classList.toggle('has-options', showsOptions);
    optionsToggle.setAttribute('aria-pressed', String(showsOptions && !narrow.matches));
    optionsToggle.classList.toggle('is-active', showsOptions && !narrow.matches);
  }
  applyOptions();
  narrow.addEventListener('change', applyOptions);

  optionsToggle.addEventListener('click', function () {
    if (narrow.matches) return view('options');
    showsOptions = !showsOptions;
    store('llm-options', showsOptions);
    applyOptions();
  });
  each('[data-view-to]', function (button) {
    button.addEventListener('click', function () { view(button.getAttribute('data-view-to')); });
  });

  /* --- The divider between the list and the chat ---------------------------------------- */
  (function () {
    var root = document.documentElement;
    var part = find('.talk-list');
    var divider = make('div', 'pane-divider');
    divider.tabIndex = 0;
    divider.title = 'Drag to resize, double-click to reset';
    divider.setAttribute('role', 'separator');
    divider.setAttribute('aria-orientation', 'vertical');
    divider.setAttribute('aria-label', 'Resize the chat list');
    part.after(divider);

    function token(name) { return parseFloat(getComputedStyle(root).getPropertyValue(name)); }
    function most() {
      var main = find('.talk-main').getBoundingClientRect().width;
      return Math.max(token('--list-min'), part.offsetWidth + main - token('--main-min'));
    }
    function move(width) {
      root.style.setProperty('--list', Math.round(Math.min(most(), Math.max(token('--list-min'), width))) + 'px');
    }
    function keep() { store('llm-list-width', token('--list')); }

    var drag = null;
    divider.addEventListener('pointerdown', function (event) {
      if (event.button !== 0) return;
      event.preventDefault();
      divider.focus({ preventScroll: true });
      divider.setPointerCapture(event.pointerId);
      drag = { x: event.clientX, from: part.offsetWidth, moved: false };
      divider.classList.add('is-dragging');
      root.classList.add('is-resizing');
    });
    divider.addEventListener('pointermove', function (event) {
      if (!drag || (!drag.moved && event.clientX === drag.x)) return;
      drag.moved = true;
      move(drag.from + event.clientX - drag.x);
    });
    /* Fires however the drag ends: let go, canceled or interrupted. */
    divider.addEventListener('lostpointercapture', function () {
      if (drag && drag.moved) keep();
      drag = null;
      divider.classList.remove('is-dragging');
      root.classList.remove('is-resizing');
    });
    divider.addEventListener('dblclick', function () {
      root.style.removeProperty('--list');
      try { localStorage.removeItem('llm-list-width'); } catch (e) {}
    });
    divider.addEventListener('keydown', function (event) {
      var to = { ArrowLeft: part.offsetWidth - 16, ArrowRight: part.offsetWidth + 16 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      move(to);
      keep();
    });
  })();

  /* --- Options --------------------------------------------------------------------------- */
  var system = document.getElementById('system');
  var limit = document.getElementById('limit');
  var sampling = document.getElementById('sampling');
  var thinkingField = find('[data-thinking]');
  /* What LM Studio calls each of the sampling fields. */
  var SAMPLERS = {
    temperature: 'temperature',
    'top-p': 'top_p',
    'top-k': 'top_k',
    'min-p': 'min_p',
    'repeat-penalty': 'repeat_penalty'
  };
  /* Set while fields are filled in, which is not the visitor changing them. */
  var filling = false;

  /* Writes a number the way the field's step prints it, within its limits. "input"
     has the kit refresh its step buttons. */
  function setNumber(field, value) {
    var places = (String(field.step).split('.')[1] || '').length;
    field.value = Math.min(Number(field.max), Math.max(Number(field.min), value)).toFixed(places);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /* A slider and a box that share one value. */
  each('[data-slider-box]', function (row) {
    var slider = find('.slider', row);
    var box = find('.number-input-field', row) || find('.input', row);
    slider.addEventListener('input', function () { setNumber(box, Number(slider.value)); });
    box.addEventListener('input', function () {
      if (box.value !== '' && !isNaN(box.value)) slider.value = box.value;
    });
  });

  function keepLast() { store('llm-last', { model: chat.model, options: chat.options }); }

  /* A number that is being typed can be empty for a moment. */
  function number(field) { return field.value === '' || isNaN(field.value) ? Number(field.defaultValue) : Number(field.value); }

  function readOptions() {
    if (filling) return;
    var wanted = { on: sampling.checked };
    Object.keys(SAMPLERS).forEach(function (id) { wanted[id] = number(document.getElementById(id)); });
    chat.options = {
      system: system.value,
      thinking: chat.options.thinking,
      limit: number(limit),
      sampling: wanted
    };
    keepLast();
    saveSoon(chat);
  }

  function showOptions() {
    filling = true;
    var options = chat.options;
    system.value = options.system || '';
    setNumber(limit, options.limit || 0);
    sampling.checked = Boolean(options.sampling && options.sampling.on);
    sampling.closest('.switched').querySelector('details').open = sampling.checked;
    Object.keys(SAMPLERS).forEach(function (id) {
      var field = document.getElementById(id);
      var value = options.sampling && options.sampling[id];
      setNumber(field, typeof value === 'number' ? value : Number(field.defaultValue));
    });
    showThinking();
    filling = false;
  }

  /* What the chat has the model do, out of what the model can. */
  function thinkingFor(model) {
    var can = model ? model.thinking : { options: [] };
    return can.options.indexOf(chat.options.thinking) > -1 ? chat.options.thinking : can.default;
  }

  function showThinking() {
    var model = findModel(chat.model);
    var group = find('.segmented', thinkingField);
    /* One that always thinks leaves nothing to pick. */
    thinkingField.hidden = !model || model.thinking.options.length < 2;
    group.textContent = '';
    if (thinkingField.hidden) return;
    model.thinking.options.forEach(function (name) {
      var button = textButton(name, '', function () {
        chat.options.thinking = name;
        readOptions();
        each('.button', function (other) { other.setAttribute('aria-pressed', String(other === button)); }, group);
      });
      button.setAttribute('aria-pressed', String(name === thinkingFor(model)));
      group.appendChild(button);
    });
  }

  [system, limit].concat(Object.keys(SAMPLERS).map(function (id) { return document.getElementById(id); }))
    .forEach(function (field) {
      field.addEventListener('input', readOptions);
      field.addEventListener('change', readOptions);
    });
  sampling.addEventListener('change', function () {
    /* Its settings open when it is switched on, and fold away when it is not in use. */
    sampling.closest('.switched').querySelector('details').open = sampling.checked;
    readOptions();
  });

  /* --- Models ------------------------------------------------------------------------------ */
  var grid = find('.models-grid');
  var modelSearch = find('[data-model-search]');
  var unloadAll = find('[data-unload-all]');
  var offline = find('[data-offline]');

  function size(bytes) { return (bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0) + ' GB'; }
  function room(tokens) { return tokens % 1024 ? tokens.toLocaleString() : tokens / 1024 + 'K'; }

  /* The dropdown above the chat. */
  function fillModels() {
    modelBox.textContent = '';
    [['Loaded', true], ['Not loaded', false]].forEach(function (kind) {
      var group = make('optgroup');
      group.label = kind[0];
      models.forEach(function (model) {
        if (Boolean(model.loaded.length) !== kind[1]) return;
        var option = make('option', '', model.name + (model.parameters && model.name.indexOf(model.parameters) < 0 ? ' · ' + model.parameters : ''));
        option.value = model.key;
        group.appendChild(option);
      });
      if (group.firstChild) modelBox.appendChild(group);
    });
    if (!findModel(chat.model)) {
      var missing = make('option', '', models.length && chat.model ? chat.model + ' (no longer there)' : 'Pick a model');
      missing.value = chat.model;
      modelBox.prepend(missing);
    }
    modelBox.value = chat.model;
    showModel();
  }

  /* All that depends on the model and on whether it is loaded. */
  function showModel() {
    var model = findModel(chat.model);
    var loaded = Boolean(model && model.loaded.length);
    var wait = Boolean(loading || (running && running.stage === 'load'));
    modelToggle.textContent = loaded ? 'Unload' : 'Load';
    modelToggle.disabled = !model || wait;
    modelToggle.classList.toggle('is-loading', wait);
    find('[data-empty-hint]').textContent = !models.length ? '' : !model ? 'Pick a model above to begin.' :
      loaded ? model.name + ' is loaded and ready.' :
        model.name + ' loads when you send the first message.';
    showUsage();
    showAttached();
  }

  function showUsage() {
    var model = findModel(chat.model);
    var most = model && model.loaded.length ? model.loaded[0].context : 0;
    var last = chat.messages.filter(function (message) { return message.role === 'assistant'; }).pop();
    var used = last && current(last).total;
    find('[data-usage]').textContent =
      used && most ? used.toLocaleString() + ' of ' + most.toLocaleString() + ' tokens used' :
        used ? used.toLocaleString() + ' tokens used' :
          most ? 'Room for ' + most.toLocaleString() + ' tokens' : '';
  }

  modelBox.addEventListener('change', function () {
    chat.model = modelBox.value;
    keepLast();
    showThinking();
    showModel();
    saveSoon(chat);
  });

  function contextFor(key) { return (recall('llm-context') || {})[key] || null; }

  async function loadModel(key, again) {
    loading = key;
    drawModels();
    showModel();
    try {
      await Api.load({ model: key, context: contextFor(key), alone: alone.checked, again: again });
    } catch (error) { fail(error); }
    loading = null;
    await refreshModels();
  }

  async function unloadModel(model) {
    for (var i = 0; i < model.loaded.length; i++) await Api.unload(model.loaded[i].id);
  }

  modelToggle.addEventListener('click', function () {
    var model = findModel(chat.model);
    if (!model.loaded.length) return loadModel(model.key, false);
    busy(modelToggle, async function () {
      try { await unloadModel(model); } finally { await refreshModels(); }
    }).then(showModel);
  });

  function drawModels() {
    var wanted = modelSearch.value.toLowerCase().split(/[\s_.-]+/).filter(Boolean);
    var busyNow = loading || (running && running.stage === 'load' && running.chat.model);
    var shown = 0;
    grid.textContent = '';
    /* The loaded ones come first. */
    models.slice().sort(function (a, b) { return Boolean(b.loaded.length) - Boolean(a.loaded.length); }).forEach(function (model) {
      var about = (model.name + ' ' + model.key + ' ' + model.publisher + ' ' + model.parameters + ' ' + model.quantization).toLowerCase();
      if (!wanted.every(function (word) { return about.indexOf(word) > -1; })) return;
      shown++;
      grid.appendChild(modelCard(model, busyNow));
    });
    var loaded = models.filter(function (model) { return model.loaded.length; });
    unloadAll.disabled = !loaded.length || Boolean(busyNow);
    find('[data-models-status]').textContent = shown + (shown === 1 ? ' model' : ' models') +
      (loaded.length ? ', ' + loaded.length + ' loaded' : ', none loaded');
  }

  function modelCard(model, busyNow) {
    var loaded = model.loaded[0];
    var card = make('article', 'card model' + (loaded ? ' is-loaded' : ''));
    var head = card.appendChild(make('div'));
    head.append(make('h2', 'text-subtitle model-name', model.name), make('p', 'text-caption text-muted model-key', model.key));

    var chips = card.appendChild(make('div', 'chip-set'));
    if (loaded) chips.appendChild(make('span', 'chip chip-success', 'Loaded, ' + room(loaded.context) + ' context'));
    [model.parameters, model.quantization, model.size ? size(model.size) : '',
      model.vision ? 'Sees images' : '', model.thinking.options.length ? 'Thinks' : ''].forEach(function (text) {
      if (text) chips.appendChild(make('span', 'chip', text));
    });

    var actions = card.appendChild(make('div', 'model-actions'));
    var field = actions.appendChild(make('div', 'field'));
    var label = field.appendChild(make('label', 'field-label', 'Context length'));
    var picker = field.appendChild(make('select', 'select'));
    label.htmlFor = picker.id = 'context-' + models.indexOf(model);
    picker.appendChild(make('option', '', 'LM Studio\'s setting')).value = '';
    var sizes = [4096, 8192, 16384, 32768, 65536, 131072, 262144].filter(function (tokens) { return tokens < model.context; });
    sizes.concat(model.context || []).forEach(function (tokens) {
      picker.appendChild(make('option', '', room(tokens) + (tokens === model.context ? ' (most)' : ''))).value = tokens;
    });
    picker.value = contextFor(model.key) || '';
    picker.addEventListener('change', function () {
      var all = recall('llm-context') || {};
      if (picker.value) all[model.key] = Number(picker.value);
      else delete all[model.key];
      store('llm-context', all);
      if (loaded) drawModels();
    });

    var load = textButton(loaded ? 'Reload' : 'Load', loaded ? 'button-outlined' : 'button-filled', function () { loadModel(model.key, true); });
    /* Loading it again is only of use for another length. */
    if (!loaded || (contextFor(model.key) && contextFor(model.key) !== loaded.context)) actions.appendChild(load);
    load.disabled = Boolean(busyNow);
    load.classList.toggle('is-loading', busyNow === model.key);
    if (loaded) {
      var unload = actions.appendChild(textButton('Unload', 'button-outlined', function () {
        busy(unload, async function () {
          try { await unloadModel(model); } finally { await refreshModels(); }
        });
      }));
      unload.disabled = Boolean(busyNow);
    }
    return card;
  }

  var modelsBefore = '';
  async function refreshModels() {
    try {
      var answer = await Api.models();
      models = answer.models;
      find('[data-address]').textContent = answer.address;
      offline.hidden = true;
    } catch (error) {
      find('.banner-text', offline).textContent = error.message;
      offline.hidden = false;
      return;
    }
    /* Drawing them again would close a dropdown that is open. */
    var now = JSON.stringify([models, loading, running && running.stage]);
    if (now === modelsBefore) return;
    modelsBefore = now;
    if (!chat) return;
    /* The page opened before LM Studio did. */
    if (!chat.model && !chat.messages.length) chat.model = newChat().model;
    fillModels();
    showThinking();
    drawModels();
  }

  modelSearch.addEventListener('input', drawModels);
  find('[data-refresh]').addEventListener('click', function (event) { busy(event.currentTarget, refreshModels); });
  find('.button', offline).addEventListener('click', function (event) { busy(event.currentTarget, refreshModels); });
  unloadAll.addEventListener('click', function () {
    busy(unloadAll, async function () {
      try {
        for (var i = 0; i < models.length; i++) await unloadModel(models[i]);
      } finally { await refreshModels(); }
    }).then(drawModels);
  });

  /* --- Drawing the messages -------------------------------------------------------------------- */
  var down = find('.talk-down');
  function atEnd() { return log.scrollHeight - log.scrollTop - log.clientHeight < 48; }
  function toEnd() { log.scrollTop = log.scrollHeight; }
  /* Follows a reply as it grows, until the visitor scrolls up. */
  var following = true;
  log.addEventListener('scroll', function () {
    following = atEnd();
    down.hidden = following;
  }, { passive: true });
  down.addEventListener('click', toEnd);

  function draw() {
    column.textContent = '';
    chat.messages.forEach(function (message, index) {
      column.appendChild(message.role === 'user' ? drawSaid(message, index) : drawReply(message, index));
    });
    find('.talk-empty').hidden = chat.messages.length > 0;
    showButtons();
    showUsage();
    following = atEnd();
    down.hidden = following;
  }

  function showButtons() {
    find('[data-send]').hidden = Boolean(running);
    find('[data-stop]').hidden = !running;
  }

  function fileChip(file) {
    var chip = make('span', 'attached');
    if (file.url) {
      var image = chip.appendChild(make('img'));
      image.src = file.url;
      image.alt = '';
    } else {
      chip.appendChild(UI.icon('description', 'icon-sm'));
    }
    chip.appendChild(make('span', 'text-truncate', file.name));
    return chip;
  }

  function drawSaid(message, index) {
    var element = make('article', 'said');
    element.setAttribute('aria-label', 'You');
    if (message.images.length || message.files.length) {
      var beside = element.appendChild(make('div', 'said-with'));
      message.images.forEach(function (file) {
        var image = make('img');
        image.src = file.url;
        image.alt = file.name;
        beside.appendChild(image);
      });
      message.files.forEach(function (file) { beside.appendChild(fileChip(file)); });
    }
    if (message.text) element.appendChild(make('div', 'message-bubble', message.text));
    var tools = element.appendChild(make('div', 'reply-tools'));
    if (index === chat.messages.length - 1) {
      tools.appendChild(iconButton('refresh', 'Get a reply', function () { getReply(); }));
    }
    tools.append(
      iconButton('content_copy', 'Copy', function () { copyText(message.text); }),
      iconButton('edit', 'Edit', function () { editMessage(element, message, index); }),
      iconButton('delete', 'Delete', function () { removeMessage(index); })
    );
    return element;
  }

  function drawReply(message, index) {
    var version = current(message);
    var live = Boolean(running && running.version === version);
    var last = index === chat.messages.length - 1;
    var element = make('article', 'reply');
    element.setAttribute('aria-label', 'Reply');
    var model = findModel(version.model);
    element.appendChild(make('p', 'text-caption text-muted', model ? model.name : version.model));

    var wait = element.appendChild(make('p', 'reply-wait text-body-2 text-muted'));
    wait.append(make('span', 'spinner spinner-sm'), make('span'));

    var thinking = element.appendChild(make('details', 'panel reply-thinking'));
    var summary = thinking.appendChild(make('summary', 'panel-summary'));
    summary.append(make('span', 'spinner spinner-sm'), make('span'));
    var thoughts = thinking.appendChild(make('div', 'panel-content'));
    thinking.open = live && openThinking.checked;

    var text = element.appendChild(make('div', 'prose reply-text'));
    var problem = element.appendChild(make('p', 'text-body-2 text-danger'));

    function paint() {
      var busyNow = Boolean(running && running.version === version);
      wait.hidden = !busyNow || Boolean(version.text || version.thinking);
      wait.lastChild.textContent = busyNow && running.stage === 'load' ? 'Loading the model' : 'Reading the chat';
      thinking.hidden = !version.thinking;
      summary.firstChild.hidden = !busyNow || Boolean(version.text);
      summary.lastChild.textContent = busyNow && !version.text ? 'Thinking' :
        version.thought ? 'Thought for ' + (version.thought < 10 ? version.thought.toFixed(1) : Math.round(version.thought)) + ' s' : 'Thoughts';
      if (thoughts.textContent !== version.thinking.trim()) {
        var below = thoughts.scrollHeight - thoughts.scrollTop - thoughts.clientHeight < 24;
        thoughts.textContent = version.thinking.trim();
        if (below) thoughts.scrollTop = thoughts.scrollHeight;
      }
      Markdown.show(text, version.text);
      text.hidden = !version.text;
      problem.textContent = version.error || '';
      problem.hidden = !version.error;
    }
    paint();
    if (live) {
      running.paint = paint;
      return element;
    }

    var tools = element.appendChild(make('div', 'reply-tools'));
    if (message.versions.length > 1) {
      var which = tools.appendChild(make('span', 'reply-which'));
      var step = function (by) {
        if (running && running.message === message) return;
        message.current += by;
        redraw();
        saveSoon(chat);
      };
      var back = iconButton('chevron_left', 'Previous version', function () { step(-1); });
      var next = iconButton('chevron_right', 'Next version', function () { step(1); });
      back.disabled = message.current === 0;
      next.disabled = message.current === message.versions.length - 1;
      which.append(back, message.current + 1 + ' / ' + message.versions.length, next);
    }
    tools.append(
      iconButton('content_copy', 'Copy', function () { copyText(version.text); }),
      iconButton('refresh', 'Write another version', function () { getReply(index); })
    );
    if (last && version.text) tools.appendChild(iconButton('play_arrow', 'Continue this reply', function () { getReply(index, true); }));
    tools.append(
      iconButton('edit', 'Edit', function () { editMessage(element, message, index); }),
      iconButton('delete', 'Delete', function () { removeMessage(index); })
    );
    var facts = [];
    if (version.speed) facts.push(version.speed.toFixed(1) + ' tokens/s');
    if (version.tokens) facts.push(version.tokens.toLocaleString() + ' tokens');
    if (version.wait) facts.push(version.wait.toFixed(2) + ' s to start');
    if (version.finish === 'length') facts.push('ran out of room');
    if (version.finish === 'stopped') facts.push('stopped');
    if (facts.length) tools.appendChild(make('span', 'text-caption text-muted', facts.join(' · ')));
    return element;
  }

  /* Keeps the place in the log. */
  function redraw() {
    var place = log.scrollTop;
    var end = atEnd();
    draw();
    if (end) toEnd(); else log.scrollTop = place;
  }

  column.addEventListener('click', function (event) {
    var button = event.target.closest('[data-copy-code]');
    if (button) copyText(find('code', button.closest('.reply-code')).textContent);
  });

  /* --- Changing messages --------------------------------------------------------------------------- */
  /* Everything that loses a message can be undone for a while. */
  function offerUndo(label, target, before) {
    UI.toast(label, {
      duration: 8000,
      action: 'Undo',
      onAction: function () {
        if (running && running.chat === target) running.stop.abort();
        target.messages = before;
        if (chat === target) { showAddress(); redraw(); }
        save(target);
      }
    });
  }

  /* While a reply is written, the messages of its chat stay as they are. */
  function held() {
    if (!running || running.chat !== chat) return false;
    UI.toast('Stop the reply first');
    return true;
  }

  function removeMessage(index) {
    if (held()) return;
    var before = copyJson(chat.messages);
    chat.messages.splice(index, 1);
    redraw();
    if (chat.messages.length) {
      save(chat);
      offerUndo('Message deleted', chat, before);
    } else {
      /* An empty chat is not kept. */
      var emptied = chat;
      Api.remove(emptied.id).then(refreshChats, fail);
      emptied.version = null;
      offerUndo('Message deleted', emptied, before);
    }
  }

  function editMessage(element, message, index) {
    if (held()) return;
    var said = message.role === 'user';
    var holder = said ? message : current(message);
    var form = make('div', 'edit');
    var box = form.appendChild(make('textarea', 'textarea'));
    box.value = holder.text;
    box.setAttribute('aria-label', 'Message');
    box.rows = Math.min(20, holder.text.split('\n').length + 1);

    function keep() {
      if (held()) return false;
      holder.text = box.value;
      save(chat);
      return true;
    }
    function send() {
      if (running) return UI.toast('Another reply is still being written');
      var before = copyJson(chat.messages);
      var lost = chat.messages.length - index - 1;
      if (!keep()) return;
      chat.messages.length = index + 1;
      if (lost) offerUndo('Sent again. What came after it is gone', chat, before);
      getReply();
    }

    var actions = form.appendChild(make('div', 'edit-actions'));
    actions.appendChild(textButton('Cancel', 'button-text', redraw));
    actions.appendChild(textButton('Save', said ? 'button-outlined' : 'button-filled', function () { if (keep()) redraw(); }));
    if (said) actions.appendChild(textButton('Send again', 'button-filled', send));
    box.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') redraw();
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        if (said) send(); else if (keep()) redraw();
      }
    });
    element.replaceChildren(form);
    box.focus();
  }

  /* --- Getting a reply ------------------------------------------------------------------------------- */
  /* Some models put their thinking in the text, between tags. Some leave out the
     first tag, since their template has it. */
  function splitThinking(text) {
    var match = /^\s*<think(?:ing)?>([\s\S]*?)(?:<\/think(?:ing)?>\s*|$)/.exec(text);
    if (match) return { thinking: match[1].trim(), text: text.slice(match[0].length) };
    match = /^([\s\S]*?)<\/think>\s*/.exec(text);
    if (match) return { thinking: match[1].trim(), text: text.slice(match[0].length) };
    return { thinking: '', text: text };
  }

  function said(message, sees) {
    var text = message.files.map(function (file) {
      return 'File: ' + file.name + '\n````\n' + file.text + '\n````\n\n';
    }).join('') + message.text;
    var images = sees ? message.images : [];
    return images.map(function (image) { return { type: 'image_url', image_url: { url: image.url } }; })
      .concat(text ? [{ type: 'text', text: text }] : []);
  }

  /* The chat as LM Studio takes it. Most models want turns that alternate, so two
     in a row, which a deleted message leaves, become one. */
  function conversation(target, messages, sees) {
    var turns = [];
    messages.forEach(function (message) {
      var text = message.role === 'assistant' && current(message).text;
      var parts = message.role === 'user' ? said(message, sees) : text ? [{ type: 'text', text: text }] : [];
      if (!parts.length) return;
      var last = turns[turns.length - 1];
      if (last && last.role === message.role) last.content = last.content.concat(parts);
      else turns.push({ role: message.role, content: parts });
    });
    turns.forEach(function (turn) {
      var onlyText = turn.content.every(function (part) { return part.type === 'text'; });
      if (onlyText) turn.content = turn.content.map(function (part) { return part.text; }).join('\n\n');
    });
    if (target.options.system.trim()) turns.unshift({ role: 'system', content: target.options.system });
    return turns;
  }

  function request(target, model, messages) {
    var options = target.options;
    var body = { messages: conversation(target, messages, model.vision) };
    if (options.limit) body.max_tokens = options.limit;
    if (options.sampling.on) {
      Object.keys(SAMPLERS).forEach(function (id) { body[SAMPLERS[id]] = options.sampling[id]; });
    }
    /* Without it the model does what it does by default. */
    if (model.thinking.options.indexOf(options.thinking) > -1) {
      body.reasoning_effort = { off: 'none', on: 'medium' }[options.thinking] || options.thinking;
    }
    return body;
  }

  /* Without an index, it is a new reply at the end. With one, it is another version
     of the reply there, or the same version made longer. */
  async function getReply(index, longer) {
    if (running) return UI.toast('Another reply is still being written');
    var target = chat;
    var model = findModel(target.model);
    if (!model) return UI.toast('Pick a model first');

    var message;
    var version;
    if (index === undefined) {
      message = { role: 'assistant', versions: [], current: 0 };
      target.messages.push(message);
      index = target.messages.length - 1;
    } else {
      message = target.messages[index];
      if (index < target.messages.length - 1) {
        offerUndo('What came after this reply is gone', target, copyJson(target.messages));
        target.messages.length = index + 1;
      }
    }
    if (longer) {
      version = current(message);
      delete version.error;
      delete version.finish;
    } else {
      /* One that came to nothing is not worth keeping. */
      message.versions = message.versions.filter(function (old) { return old.text || old.thinking; });
      version = { text: '', thinking: '', model: model.key };
      message.versions.push(version);
      message.current = message.versions.length - 1;
    }

    var mine = running = {
      chat: target, message: message, version: version, stop: new AbortController(), stage: 'load', paint: function () {}
    };
    var raw = version.text;
    var thoughtBefore = version.thinking;
    var thinking = '';
    var pieces = 0;
    var tokensBefore = longer && version.tokens || 0;
    var started, first, last;

    function settle() {
      var parts = splitThinking(raw);
      version.text = parts.text;
      version.thinking = thoughtBefore + thinking + parts.thinking;
    }
    function paint() {
      if (target !== chat) return;
      var follow = following;
      mine.paint();
      if (follow) toEnd();
    }
    /* Drawn a few times a second, and not for each word. */
    var timer = null;
    function paintSoon() {
      if (timer) return;
      timer = setTimeout(function () { timer = null; settle(); paint(); }, 60);
    }
    /* So that little is lost if the page is closed. */
    var saving = setInterval(function () { save(target); }, 10000);

    draw();
    toEnd();
    drawChats();
    showModel();
    save(target);

    try {
      var loaded = await Api.load({ model: model.key, context: contextFor(model.key), alone: alone.checked }, mine.stop.signal);
      if (!model.loaded.length) refreshModels();
      mine.stage = 'wait';
      showModel();
      paint();
      var body = request(target, model, target.messages.slice(0, longer ? index + 1 : index));
      body.model = loaded.id;
      started = performance.now();
      await Api.reply(body, mine.stop.signal, function (piece) {
        if (piece.usage) {
          version.tokens = tokensBefore + piece.usage.completion_tokens;
          version.total = piece.usage.total_tokens;
          pieces = piece.usage.completion_tokens;
        }
        if (piece.finish) version.finish = piece.finish;
        if (!piece.text && !piece.thinking) return;
        last = performance.now();
        if (!first) first = last;
        if (!piece.usage) pieces++;
        if (piece.thinking) thinking += piece.thinking;
        if (piece.text) raw += piece.text;
        if (!version.thought && !longer) {
          settle();
          if (version.text && version.thinking) version.thought = (last - first) / 1000;
        }
        paintSoon();
      });
      if (!raw && !thinking) version.error = 'The model answered with nothing';
    } catch (error) {
      if (error.name === 'AbortError') version.finish = 'stopped';
      else version.error = error.message;
    }

    clearTimeout(timer);
    clearInterval(saving);
    settle();
    version.text = version.text.trimEnd();
    if (first) {
      version.wait = (first - started) / 1000;
      if (!version.tokens || version.finish === 'stopped') version.tokens = tokensBefore + pieces;
      if (pieces > 1 && last > first) version.speed = (pieces - 1) / ((last - first) / 1000);
    }
    running = null;
    if (target === chat) {
      /* A panel the visitor opened stays open. */
      var open = find('.talk-column > :last-child .reply-thinking');
      var wasOpen = open && open.open;
      var follow = following;
      var place = log.scrollTop;
      draw();
      var now = find('.talk-column > :last-child .reply-thinking');
      if (now && wasOpen) now.open = true;
      if (follow) toEnd(); else log.scrollTop = place;
      find('[data-status]').textContent = version.error || 'The reply is finished';
    } else if (!target._gone) {
      UI.toast(version.error ? 'The reply in “' + target.title + '” failed' : '“' + target.title + '” has its reply');
      showButtons();
    }
    save(target);
    drawChats();
    refreshModels();
    showModel();
  }

  find('[data-stop]').addEventListener('click', function () { if (running) running.stop.abort(); });

  /* --- Attachments ---------------------------------------------------------------------------------------- */
  var attached = [];
  var attachedRow = find('.talk-attached');
  var picker = find('[data-files]');
  /* More than this is made smaller by the models anyway, and only slows them down. */
  var MOST_PIXELS = 1536;
  var MOST_TEXT = 2e6;

  function showAttached() {
    attachedRow.textContent = '';
    attached.forEach(function (file) {
      var chip = attachedRow.appendChild(fileChip(file));
      chip.appendChild(iconButton('close', 'Remove ' + file.name, function () {
        attached.splice(attached.indexOf(file), 1);
        showAttached();
      }));
    });
    var model = chat && findModel(chat.model);
    if (model && !model.vision && attached.some(function (file) { return file.url; })) {
      attachedRow.appendChild(make('p', 'text-body-2 text-danger', model.name + ' cannot see images'));
    }
    attachedRow.hidden = !attached.length;
  }

  async function readImage(file) {
    var bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch (e) {
      throw new Error('This browser cannot read ' + file.name);
    }
    var scale = Math.min(1, MOST_PIXELS / Math.max(bitmap.width, bitmap.height));
    var canvas = make('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    var context = canvas.getContext('2d');
    /* JPEG has no transparency, which would come out black. */
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { name: file.name || 'image', url: canvas.toDataURL('image/jpeg', 0.9) };
  }

  async function readText(file) {
    if (file.size > MOST_TEXT) throw new Error(file.name + ' is too large');
    var text = await file.text();
    if (text.indexOf('\0') > -1 || text.indexOf('\ufffd') > -1) throw new Error(file.name + ' is neither an image nor a text file');
    return { name: file.name, text: text.replace(/\r\n/g, '\n') };
  }

  async function attach(files) {
    for (var i = 0; i < files.length; i++) {
      try {
        /* An SVG is text, which more models can read. */
        var image = /^image\//.test(files[i].type) && files[i].type !== 'image/svg+xml';
        attached.push(await (image ? readImage : readText)(files[i]));
      } catch (error) { fail(error); }
    }
    showAttached();
    messageBox.focus();
  }

  find('[data-attach]').addEventListener('click', function () { picker.click(); });
  picker.addEventListener('change', function () {
    attach(Array.from(picker.files));
    picker.value = '';
  });
  messageBox.addEventListener('paste', function (event) {
    var files = Array.from(event.clipboardData.files);
    /* A copied table can come with a picture of itself. */
    if (!files.length || event.clipboardData.getData('text/plain')) return;
    event.preventDefault();
    attach(files);
  });
  var main = find('.talk-main');
  ['dragenter', 'dragover'].forEach(function (type) {
    main.addEventListener(type, function (event) {
      if (Array.from(event.dataTransfer.types).indexOf('Files') < 0) return;
      event.preventDefault();
      composer.classList.add('is-dragover');
    });
  });
  main.addEventListener('dragleave', function (event) {
    if (!main.contains(event.relatedTarget)) composer.classList.remove('is-dragover');
  });
  main.addEventListener('drop', function (event) {
    composer.classList.remove('is-dragover');
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    attach(Array.from(event.dataTransfer.files));
  });

  /* --- Sending ---------------------------------------------------------------------------------------------- */
  function titleFor(message) {
    var line = message.text.trim().split('\n')[0] || (message.files.concat(message.images)[0] || {}).name || 'Untitled';
    return line.length > 60 ? line.slice(0, 60).replace(/\s+\S*$/, '') + '…' : line;
  }

  function setMessage(text) {
    messageBox.value = text;
    messageBox.dispatchEvent(new Event('input', { bubbles: true }));
  }

  composer.addEventListener('submit', function (event) {
    event.preventDefault();
    var text = messageBox.value.trim();
    if (!text && !attached.length) return;
    if (running) return UI.toast('Another reply is still being written');
    if (!findModel(chat.model)) return UI.toast('Pick a model first');
    var message = {
      role: 'user',
      text: text,
      images: attached.filter(function (file) { return file.url; }),
      files: attached.filter(function (file) { return !file.url; })
    };
    attached = [];
    setMessage('');
    showAttached();
    if (!chat.messages.length) chat.title = titleFor(message);
    chat.messages.push(message);
    showAddress();
    keepLast();
    getReply();
  });

  messageBox.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' || event.isComposing || event.shiftKey) return;
    if (!enterSends.checked && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    composer.requestSubmit();
  });

  /* --- Keeping up with LM Studio and other devices ------------------------------------------------------------- */
  async function catchUp() {
    if (document.hidden) return;
    await Promise.all([refreshModels(), refreshChats()]);
    var target = chat;
    var about = chats.find(function (about) { return about.id === target.id; });
    /* An edit or a reply that is under way here comes first. */
    if (!about || !target.version || about.version === target.version || target._saving ||
      (running && running.chat === target) || find('.edit')) return;
    try {
      var answer = await Api.read(target.id);
      if (chat !== target || target._saving || (running && running.chat === target) || find('.edit')) return;
      Object.assign(target, answer.chat, { version: answer.version });
      fillModels();
      showOptions();
      redraw();
    } catch (e) { /* It is tried again the next time. */ }
  }
  document.addEventListener('visibilitychange', catchUp);
  window.addEventListener('focus', catchUp);
  setInterval(function () { if (!document.hidden) refreshModels(); }, 15000);

  /* --- Start ------------------------------------------------------------------------------------------------------ */
  (async function () {
    var id = location.hash.slice(1);
    chat = newChat();
    await Promise.all([refreshModels(), refreshChats()]);
    if (/^[a-z0-9]{12,40}$/.test(id) && chats.some(function (about) { return about.id === id; })) await openChat(id);
    else startChat();
    drawModels();
  })();
})();
