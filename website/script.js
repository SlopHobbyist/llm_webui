/* Page behavior. It loads after the Wavefront script, which has already turned
   each number input into a stepper by the time this runs, and after api.js,
   markdown.js and settings.js. */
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
       options          system, thinking, preset (the name of one), and set, which has what
                        was changed of settings.js's REPLY
       messages         { role: 'user', text, images: [{ name, url }], files: [{ name, text }] }
                        { role: 'assistant', versions: [version], current: index }

     A version is one try at a reply: text, thinking, model, and when it is done
     thought (seconds), tokens, speed, wait, total (of the chat) and finish, or
     error. */
  var chat = null;
  var chats = [];
  var models = [];
  /* What the server said along with the models, as in Api.models. */
  var server = { backend: null, backends: [] };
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
      options: upgrade(last.options),
      messages: []
    };
  }

  /* The options as they are now, out of ones that an earlier version saved. */
  function upgrade(options) {
    options = options || {};
    if (options.set) return options;
    var set = {};
    var old = options.sampling || {};
    if (options.limit) set['llm.prediction.maxPredictedTokens'] = { checked: true, value: options.limit };
    if (old.on) {
      set['llm.prediction.temperature'] = old.temperature;
      set['llm.prediction.topKSampling'] = old['top-k'];
      set['llm.prediction.topPSampling'] = { checked: true, value: old['top-p'] };
      set['llm.prediction.minPSampling'] = { checked: true, value: old['min-p'] };
      set['llm.prediction.repeatPenalty'] = { checked: true, value: old['repeat-penalty'] };
    }
    return { system: options.system || '', thinking: options.thinking || null, preset: '', set: set };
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

  /* The open chat's name, on the browser's tab. */
  function showTitle() {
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
    answer.chat.options = upgrade(answer.chat.options);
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
  var editor = document.getElementById('editor');
  var thinkingField = find('[data-thinking]');

  function keepLast() { store('llm-last', { model: chat.model, options: chat.options }); }

  function keepOptions() {
    keepLast();
    saveSoon(chat);
    showPreset();
    markSections();
  }

  /* What the backend has for the chat's model while that is loaded, as in Api.settings,
     and which model that was. It is asked for once for each time a model is loaded. */
  var given = { load: {}, asked: {}, reply: {} };
  var givenFor = '';
  /* What the backend has for a model by itself, as far as that shows. */
  function byItself(config, model) {
    return function (key) {
      return key in config.asked || config.load[key] === undefined ? model && model.usual[key] : config.load[key];
    };
  }
  async function refreshGiven() {
    var model = findModel(chat.model);
    var now = model && model.loaded.length ? JSON.stringify(model.loaded[0]) : '';
    if (now === givenFor) return;
    givenFor = now;
    given = { load: {}, asked: {}, reply: {} };
    if (now) {
      try {
        var answer = await Api.settings(model.loaded[0].id);
        if (givenFor !== now) return;
        given = answer;
      } catch (e) { if (givenFor === now) givenFor = ''; }
    }
    showFields();
    countSystem();
  }

  /* What the fields for a model have to know of it. */
  function aboutModel(model) {
    return {
      backend: model ? model.backend : 'LM Studio',
      lacks: model ? model.lacks : [],
      context: model ? model.context : 0,
      threads: server.threads,
      arguments: server.arguments,
      drafts: models.filter(function (other) { return model && other.backend === model.backend && other.size < model.size; })
    };
  }

  var refreshFields = [];
  var fieldsFor = '';
  /* The fields are only made again when what they know of the model is different. */
  function showFields() {
    var about = aboutModel(findModel(chat.model));
    var now = JSON.stringify([about, chat.model]);
    if (now !== fieldsFor) {
      fieldsFor = now;
      refreshFields = Object.keys(Settings.REPLY).map(function (name) {
        return Settings.fields(find('[data-fields="' + name + '"]'), Settings.REPLY[name], {
          settings: function () { return chat.options.set; },
          given: function (key) { return given.reply[key]; },
          changed: keepOptions,
          about: about
        });
      });
      /* A draft model is part of how the model is loaded, and not of the chat. */
      var drafting = loadSettings(chat.model);
      refreshFields.push(Settings.fields(find('[data-fields="drafting"]'), Settings.DRAFTING, {
        settings: function () { return drafting; },
        given: function (key) { return byItself(given)(key); },
        changed: function () {
          keepLoadSettings(chat.model, drafting);
          showDrafting();
          markSections();
        },
        about: about
      }));
    } else {
      refreshFields.forEach(function (refresh) { refresh(); });
    }
    showDrafting();
    markSections();
  }

  function showDrafting() {
    var model = findModel(chat.model);
    /* Strata's presets say what drafts. */
    find('[data-section="drafting"]').hidden = Boolean(model && model.backend !== 'LM Studio');
    var wanted = loadSettings(chat.model);
    var loaded = Boolean(model && model.loaded.length);
    /* Until it is known what the model was loaded with, there is nothing to compare. */
    var differs = loaded && Object.keys(given.load).length > 0 && !Settings.sameDrafting(
      function (key) { return given.load[key]; },
      function (key) { return wanted[key] === undefined ? byItself(given)(key) : wanted[key]; });
    find('[data-drafting-hint]').textContent = differs ? 'The model was loaded with something else here. Load it again to use this.' :
      'This counts for the model in every chat, and is set when the model is loaded.';
    find('[data-drafting-reload]').hidden = !differs;
    find('[data-drafting-reload]').disabled = Boolean(loading || running);
  }
  find('[data-drafting-reload]').addEventListener('click', function () { loadModel(chat.model, true); });

  /* A dot on each section in which something is set. */
  function markSections() {
    each('[data-section]', function (section) {
      section.classList.toggle('is-set', section.dataset.section === 'system' ? Boolean(system.value.trim()) :
        Boolean(find('.setting.is-set', section)) || (section.dataset.section === 'reasoning' && !thinkingField.hidden && Boolean(chat.options.thinking)));
    });
  }

  each('[data-section]', function (section) {
    var open = recall('llm-sections') || { system: true, settings: true };
    section.open = Boolean(open[section.dataset.section]);
    section.addEventListener('toggle', function () {
      var all = recall('llm-sections') || { system: true, settings: true };
      all[section.dataset.section] = section.open;
      store('llm-sections', all);
    });
  });

  function showOptions() {
    system.value = chat.options.system;
    showThinking();
    showFields();
    showPreset();
    countSystem();
  }

  /* --- The system prompt --- */
  var countSystem = (function () {
    var timer;
    var place = find('[data-system-count]');
    return function () {
      clearTimeout(timer);
      var model = findModel(chat.model);
      var text = system.value;
      if (!text.trim() || !model || !model.loaded.length) { place.textContent = ''; return; }
      timer = setTimeout(async function () {
        try {
          var tokens = (await Api.count(model.loaded[0].id, text)).tokens;
          if (system.value === text) place.textContent = tokens.toLocaleString() + (tokens === 1 ? ' token' : ' tokens');
        } catch (e) { place.textContent = ''; }
      }, 500);
    };
  })();

  function keepSystem() {
    chat.options.system = system.value;
    keepOptions();
    countSystem();
  }
  system.addEventListener('input', keepSystem);

  function openEditor() {
    if (find('dialog[open]')) return;
    find('.textarea', editor).value = system.value;
    UI.openDialog(editor);
  }
  find('[data-editor]').addEventListener('click', openEditor);
  find('.textarea', editor).addEventListener('input', function (event) {
    system.value = event.target.value;
    keepSystem();
  });
  document.addEventListener('keydown', function (event) {
    if (event.key.toLowerCase() !== 'e' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || panel.hidden) return;
    event.preventDefault();
    openEditor();
  });

  /* --- Presets --- */
  /* Options under a name, on this device. */
  var presetBox = Dropdown.make(find('[data-preset]'), { id: 'preset', label: 'Preset', changed: usePreset });
  var presetForm = find('.talk-preset-name');

  function presets() { return recall('llm-presets') || {}; }
  function content(options) {
    /* In one order, so that two can be compared. */
    var set = {};
    Object.keys(options.set).sort().forEach(function (key) { set[key] = options.set[key]; });
    return { system: options.system, thinking: options.thinking || null, set: set };
  }
  function presetBefore() {
    var all = presets();
    return Object.hasOwn(all, chat.options.preset) ? all[chat.options.preset] : content(upgrade());
  }

  function showPreset() {
    var all = presets();
    var name = Object.hasOwn(all, chat.options.preset) ? chat.options.preset : '';
    var changed = !Settings.same(content(chat.options), content(presetBefore()));
    presetBox.show([''].concat(Object.keys(all).sort()).map(function (other) {
      return { value: other, label: (other || 'No preset') + (other === name && changed ? ' (changed)' : '') };
    }), name);
    find('[data-preset-discard]').hidden = !changed;
    find('[data-preset-save]').disabled = !name || !changed;
    find('[data-preset-delete]').disabled = !name;
  }

  function usePreset(name) {
    var before = copyJson(chat.options);
    var target = chat;
    chat.options.preset = name;
    chat.options = Object.assign(copyJson(content(presetBefore())), { preset: name });
    showOptions();
    keepOptions();
    if (Settings.same(content(before), content(chat.options))) return;
    UI.toast(name ? 'Uses “' + name + '”' : 'Options cleared', {
      action: 'Undo',
      onAction: function () {
        target.options = before;
        save(target);
        if (target !== chat) return;
        showOptions();
        keepLast();
      }
    });
  }
  find('[data-preset-discard]').addEventListener('click', function () { usePreset(chat.options.preset); });

  function keepPreset(name) {
    var all = presets();
    all[name] = content(chat.options);
    store('llm-presets', all);
    chat.options.preset = name;
    keepOptions();
    UI.toast('Saved “' + name + '”');
  }
  function namePreset(shows) {
    presetForm.hidden = !shows;
    find('.talk-preset-actions').hidden = shows;
    if (shows) { presetForm.reset(); find('.input', presetForm).focus(); } else find('[data-preset-new]').focus();
  }
  find('[data-preset-new]').addEventListener('click', function () { namePreset(true); });
  find('[data-preset-cancel]').addEventListener('click', function () { namePreset(false); });
  presetForm.addEventListener('keydown', function (event) { if (event.key === 'Escape') namePreset(false); });
  presetForm.addEventListener('submit', function (event) {
    event.preventDefault();
    var name = find('.input', presetForm).value.trim();
    if (!name) return;
    if (Object.hasOwn(presets(), name)) return UI.toast('There is a preset with that name already');
    namePreset(false);
    keepPreset(name);
  });
  find('[data-preset-save]').addEventListener('click', function () { keepPreset(chat.options.preset); });
  find('[data-preset-delete]').addEventListener('click', function () {
    var name = chat.options.preset;
    var all = presets();
    var gone = all[name];
    delete all[name];
    store('llm-presets', all);
    showPreset();
    UI.toast('Deleted “' + name + '”', {
      duration: 8000,
      action: 'Undo',
      onAction: function () {
        var now = presets();
        now[name] = gone;
        store('llm-presets', now);
        showPreset();
      }
    });
  });

  /* --- Thinking --- */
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
        keepOptions();
        each('.button', function (other) { other.setAttribute('aria-pressed', String(other === button)); }, group);
      });
      button.setAttribute('aria-pressed', String(name === thinkingFor(model)));
      group.appendChild(button);
    });
  }

  /* The parts of "openai/gpt-oss-20b" as LM Studio has them in the names of settings. */
  function camel(text) {
    return text.split(/[^a-zA-Z0-9]+/).filter(Boolean).map(function (word, index) {
      return index ? word[0].toUpperCase() + word.slice(1) : word[0].toLowerCase() + word.slice(1);
    }).join('');
  }

  /* The settings for how much the model thinks. */
  function thinkingSettings(model, wanted) {
    var set = {};
    /* Without it the model does what it does by default. */
    if (model.thinking.options.indexOf(wanted) < 0) return set;
    if (model.backend === 'Strata') return { 'strata.effort': wanted };
    var thinks = wanted !== 'off';
    set['llm.prediction.reasoning.enableThinking'] = thinks;
    /* The models that LM Studio has a page for can have settings of their own. */
    if (model.key.indexOf('/') > -1) {
      var own = 'ext.virtualModel.customField.' + model.key.split('/').map(camel).join('.') + '.';
      set[own + 'enableThinking'] = thinks;
      if (thinks && wanted !== 'on') set[own + 'reasoningEffort'] = wanted;
    }
    return set;
  }

  /* --- Models ------------------------------------------------------------------------------ */
  var modelTable = find('.models-list > .table');
  var modelSearch = find('[data-model-search]');
  var unloadAll = find('[data-unload-all]');
  var offline = find('[data-offline]');

  function size(bytes) { return (bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0) + ' GB'; }
  function room(tokens) { return tokens % 1024 ? tokens.toLocaleString() : tokens / 1024 + 'K'; }

  /* The dropdown above the chat. */
  function fillModels() {
    var options = [];
    [['Loaded', true], ['Not loaded', false]].forEach(function (kind) {
      models.forEach(function (model) {
        if (Boolean(model.loaded.length) !== kind[1]) return;
        options.push({
          value: model.key,
          label: model.name + (model.parameters && model.name.indexOf(model.parameters) < 0 ? ' · ' + model.parameters : ''),
          group: kind[0]
        });
      });
    });
    if (!findModel(chat.model)) {
      options.unshift({ value: chat.model, label: models.length && chat.model ? missing(chat.model) : 'Pick a model' });
    }
    modelBox.show(options, chat.model);
    showModel();
  }

  /* What to call a model that is not in the list. Strata's have their name in the key. */
  function missing(key) {
    var id = /^strata:/.test(key) ? 'strata' : 'lmstudio';
    var other = id !== server.backend && server.backends.find(function (one) { return one.id === id; });
    return key.replace(/^strata:/, '') + (other ? ' (needs ' + other.name + ')' : ' (no longer there)');
  }

  /* All that depends on the model and on whether it is loaded. */
  function showModel() {
    var model = findModel(chat.model);
    var loaded = Boolean(model && model.loaded.length);
    var wait = Boolean(loading || (running && running.stage === 'load'));
    showBackends();
    modelToggle.textContent = loaded ? 'Unload' : 'Load';
    modelToggle.disabled = !model || wait;
    modelToggle.classList.toggle('is-loading', wait);
    find('[data-empty-hint]').textContent = !models.length ? '' : !model ? 'Pick a model above to begin.' :
      loaded ? model.name + ' is loaded and ready.' :
        model.name + ' loads when you send the first message.';
    find('[data-load-settings]').disabled = !model || wait;
    showUsage();
    showAttached();
    showDrafting();
    refreshGiven();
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

  var modelBox = Dropdown.make(find('[data-model]'), { id: 'model', label: 'Model', changed: function (key) {
    chat.model = key;
    keepLast();
    showThinking();
    showFields();
    showModel();
    saveSoon(chat);
  } });

  /* What is remembered for loading each model, by the names in settings.js's LOAD. */
  var CONTEXT = 'llm.load.contextLength';
  (function () {
    /* An earlier version only had the context. */
    var old = recall('llm-context');
    if (!old) return;
    var all = recall('llm-load') || {};
    Object.keys(old).forEach(function (key) {
      if (!all[key]) { all[key] = {}; all[key][CONTEXT] = old[key]; }
    });
    store('llm-load', all);
    try { localStorage.removeItem('llm-context'); } catch (e) {}
  })();

  function loadSettings(key) { return (recall('llm-load') || {})[key] || {}; }
  function keepLoadSettings(key, settings) {
    var all = recall('llm-load') || {};
    if (Object.keys(settings).length) all[key] = settings;
    else delete all[key];
    store('llm-load', all);
  }
  /* Without what can only be set on the computer that the server runs on. */
  function allowed(settings) {
    var copy = Object.assign({}, settings);
    if (!server.arguments) delete copy['llm.load.llama.argumentsOverride'];
    return copy;
  }

  /* "settings" is what to load it with this time, if not with what is remembered. */
  async function loadModel(key, again, settings) {
    loading = key;
    drawModels();
    showModel();
    try {
      await Api.load({ model: key, settings: allowed(settings || loadSettings(key)), alone: alone.checked, again: again });
    } catch (error) { fail(new Error('The model is not loaded: ' + error.message)); }
    loading = null;
    /* Shown again even if the same models are loaded as before. */
    modelsBefore = '';
    givenFor = '';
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

  /* --- How a model is loaded --- */
  var loadDialog = document.getElementById('load');
  var loadRemember = document.getElementById('load-remember');
  var loadAdvanced = document.getElementById('load-advanced');
  var loadMemory = find('.load-memory', loadDialog);
  var loadGo = find('[data-load-go]', loadDialog);
  /* { model, settings } while the dialog is open. */
  var asked = null;

  function showAdvanced() { loadDialog.classList.toggle('has-advanced', loadAdvanced.checked); }
  remember(loadAdvanced, 'llm-load-advanced');
  loadAdvanced.addEventListener('change', showAdvanced);
  showAdvanced();

  var estimate = (function () {
    var timer;
    var count = 0;
    return function () {
      clearTimeout(timer);
      var mine = ++count;
      timer = setTimeout(async function () {
        if (!asked) return;
        var text;
        var fits = true;
        try {
          var answer = await Api.estimate({ model: asked.model.key, settings: allowed(asked.settings) });
          fits = answer.fits;
          text = answer.text || 'Estimated memory: ' + exact(answer.gpu) + ' on the GPU, ' + exact(answer.total) + ' in all' +
            (fits ? '' : '. LM Studio may refuse that much');
        } catch (e) {
          /* Strata says which setting it does not take. */
          fits = !(asked && asked.model.backend === 'Strata');
          text = fits ? 'Estimated memory: unknown' : e.message;
        }
        if (mine !== count) return;
        loadMemory.textContent = text;
        loadMemory.classList.toggle('text-danger', !fits);
      }, 250);
    };
  })();
  function exact(bytes) { return (bytes / 1e9).toFixed(2) + ' GB'; }

  async function askLoad(model) {
    var saved = loadSettings(model.key);
    var mine = asked = { model: model, settings: copyJson(saved) };
    var has = { load: {}, asked: {} };
    find('.dialog-title', loadDialog).textContent = model.name;
    loadMemory.textContent = model.backend === 'Strata' ? 'Asking Strata about it' : 'Estimated memory: working it out';
    loadMemory.classList.remove('text-danger');
    loadRemember.checked = Object.keys(saved).length > 0;
    loadGo.textContent = model.loaded.length ? 'Reload model' : 'Load model';
    var refresh = Settings.fields(find('.settings-list', loadDialog), Settings.LOAD[model.backend], {
      settings: function () { return mine.settings; },
      given: function (key) { return byItself(has, model)(key); },
      changed: estimate,
      about: aboutModel(model)
    });
    UI.openDialog(loadDialog);
    find('.dialog-body', loadDialog).scrollTop = 0;
    estimate();
    if (!model.loaded.length) return;
    try {
      has = await Api.settings(model.loaded[0].id);
      if (asked !== mine) return;
      /* What it was loaded with for once. What is remembered goes before that. */
      mine.settings = Object.assign({}, loadRemember.checked ? {} : has.asked, mine.settings);
      refresh();
      estimate();
    } catch (e) { /* The fields then show what the backend usually does. */ }
  }

  function goLoad() {
    if (!asked || loading || (running && running.stage === 'load')) return;
    var wanted = asked;
    keepLoadSettings(wanted.model.key, loadRemember.checked ? wanted.settings : {});
    fieldsFor = '';
    UI.closeDialog(loadDialog);
    loadModel(wanted.model.key, true, wanted.settings);
    showFields();
  }
  loadGo.addEventListener('click', goLoad);
  loadDialog.addEventListener('close', function () { asked = null; });
  loadDialog.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    goLoad();
  });
  find('[data-load-settings]').addEventListener('click', function () { askLoad(findModel(chat.model)); });

  /* --- The list of models --- */
  /* When it was last loaded, by what the backend has of that, or used in a chat here. */
  function usedAt(model) {
    return chats.reduce(function (latest, about) {
      return about.model === model.key ? Math.max(latest, about.updated) : latest;
    }, model.used || 0);
  }
  function day(seconds) {
    var date = new Date(seconds * 1000);
    var name = when(seconds);
    return name === 'Today' ? 'Today, ' + date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) :
      name === 'Yesterday' ? name : date.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
  }
  /* "8x4B" and "270M" as a number. */
  function parameters(model) {
    var parts = /([\d.]+)(?:x([\d.]+))?\s*([KMBT])/i.exec(model.parameters);
    return parts ? parts[1] * (parts[2] || 1) * { K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[parts[3].toUpperCase()] : 0;
  }

  /* "of" is what a column sorts by, which is 0 if that is not known, and "text" what
     it shows. */
  var COLUMNS = [
    { key: 'name', label: 'Model', of: function (model) { return model.name; } },
    { key: 'can', label: 'Capabilities' },
    { key: 'parameters', label: 'Parameters', number: true, of: parameters, text: function (model) { return model.parameters; } },
    { key: 'quantization', label: 'Quantization', of: function (model) { return model.bits; }, text: function (model) { return model.quantization; } },
    { key: 'context', label: 'Max context', number: true, of: function (model) { return model.context; },
      text: function (model) { return model.context ? room(model.context) : ''; } },
    { key: 'size', label: 'Size', number: true, of: function (model) { return model.size; }, text: function (model) { return model.size ? size(model.size) : ''; } },
    { key: 'used', label: 'Last used', of: usedAt, text: function (model) { return usedAt(model) ? day(usedAt(model)) : ''; } }
  ];
  var CAN = [
    { icon: 'visibility', label: 'Vision: it can see images', look: 'is-vision', has: function (model) { return model.vision; } },
    { icon: 'construction', label: 'Tool use: it was trained to use tools', look: 'is-tools', has: function (model) { return model.tools; } },
    { icon: 'lightbulb', label: 'Reasoning: it can think before it answers', look: 'is-reasoning', has: function (model) { return model.thinking.options.length > 0; } }
  ];

  var sortTurn = find('[data-sort-turn]');
  var sorting = recall('llm-sort');
  if (!sorting || !COLUMNS.some(function (column) { return column.of && column.key === sorting.by; })) sorting = { by: 'used', down: true };

  /* Names start at A, and all else with the most. The same column again turns it. */
  function sortBy(key) {
    sorting = { by: key, down: key === sorting.by ? !sorting.down : key !== 'name' };
    store('llm-sort', sorting);
    drawModels();
  }
  var sortBox = Dropdown.make(find('[data-sort]'), { label: 'Sort by', changed: sortBy });
  sortTurn.addEventListener('click', function () { sortBy(sorting.by); });

  COLUMNS.forEach(function (column) {
    var head = find('tr', modelTable).appendChild(make('th', 'model-' + column.key + (column.number ? ' table-numeric' : '')));
    head.scope = 'col';
    if (!column.of) { head.textContent = column.label; return; }
    var button = head.appendChild(make('button', 'table-sort', column.label));
    button.type = 'button';
    button.addEventListener('click', function () { sortBy(column.key); });
  });
  find('tr', modelTable).appendChild(make('td')).appendChild(make('span', 'visually-hidden', 'Actions'));

  function showSorting() {
    COLUMNS.forEach(function (column) {
      var head = find('th.model-' + column.key, modelTable);
      if (column.key === sorting.by) head.setAttribute('aria-sort', sorting.down ? 'descending' : 'ascending');
      else head.removeAttribute('aria-sort');
    });
    sortBox.show(COLUMNS.filter(function (column) { return column.of; }).map(function (column) {
      return { value: column.key, label: column.key === 'name' ? 'Name' : column.label };
    }), sorting.by);
    var label = sorting.down ? 'Descending. Turn the order around' : 'Ascending. Turn the order around';
    sortTurn.title = label;
    sortTurn.setAttribute('aria-label', label);
    sortTurn.replaceChildren(UI.icon(sorting.down ? 'arrow_downward' : 'arrow_upward'));
  }

  function inOrder(some) {
    var of = COLUMNS.find(function (column) { return column.key === sorting.by; }).of;
    return some.slice().sort(function (a, b) {
      var first = of(a), second = of(b);
      var names = a.name.localeCompare(b.name, undefined, { numeric: true });
      if (sorting.by === 'name') return sorting.down ? -names : names;
      /* What is not known comes last either way. */
      if (!first || !second) return Boolean(second) - Boolean(first) || names;
      return (sorting.down ? second - first : first - second) || names;
    });
  }

  function drawModels() {
    var wanted = modelSearch.value.toLowerCase().split(/[\s_.-]+/).filter(Boolean);
    var busyNow = loading || (running && running.stage === 'load' && running.chat.model);
    var shown = inOrder(models).filter(function (model) {
      var about = (model.name + ' ' + model.key + ' ' + model.detail + ' ' + model.publisher + ' ' + model.parameters + ' ' + model.quantization).toLowerCase();
      return wanted.every(function (word) { return about.indexOf(word) > -1; });
    });
    showSorting();
    find('tbody', modelTable).replaceChildren.apply(find('tbody', modelTable), shown.map(function (model) { return modelRow(model, busyNow); }));
    modelTable.hidden = !shown.length;
    var loaded = models.filter(function (model) { return model.loaded.length; });
    unloadAll.disabled = !loaded.length || Boolean(busyNow);
    find('[data-models-status]').textContent = shown.length + (shown.length === 1 ? ' model' : ' models') +
      (loaded.length ? ', ' + loaded.length + ' loaded' : ', none loaded');
  }

  function modelRow(model, busyNow) {
    var loaded = model.loaded[0];
    var row = make('tr', loaded ? 'is-selected' : '');
    COLUMNS.forEach(function (column) {
      var cell = row.appendChild(make('td', 'model-' + column.key + (column.number ? ' table-numeric' : '')));
      if (column.text) cell.textContent = column.text(model);
      if (column.key === 'used' && usedAt(model)) cell.title = new Date(usedAt(model) * 1000).toLocaleString();
    });

    var name = find('.model-name', row);
    name.append(make('span', 'model-title', model.name));
    if (loaded) name.append(make('span', 'chip chip-success', 'Loaded, ' + room(loaded.context) + ' context'));
    name.append(make('span', 'text-caption text-muted model-id', model.detail));

    CAN.forEach(function (ability) {
      if (!ability.has(model)) return;
      var mark = find('.model-can', row).appendChild(make('span', 'ability ' + ability.look));
      mark.title = ability.label;
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', ability.label);
      mark.appendChild(UI.icon(ability.icon, 'icon-sm'));
    });

    var actions = row.appendChild(make('td', 'model-actions')).appendChild(make('div'));
    var more = iconButton('settings', 'Load settings of ' + model.name, function () { askLoad(model); });
    more.disabled = Boolean(busyNow);
    actions.appendChild(more);
    var toggle = actions.appendChild(textButton(loaded ? 'Unload' : 'Load', 'button-outlined button-sm', function () {
      if (!loaded) return loadModel(model.key, true);
      busy(toggle, async function () {
        try { await unloadModel(model); } finally { await refreshModels(); }
      });
    }));
    toggle.disabled = Boolean(busyNow);
    toggle.classList.toggle('is-loading', busyNow === model.key);
    return row;
  }
  /* What was used in a chat meanwhile. */
  document.getElementById('tab-models').addEventListener('click', drawModels);

  var modelsBefore = '';
  var refreshes = 0;
  async function refreshModels() {
    var mine = ++refreshes;
    try {
      var answer = await Api.models();
      /* A later one can be of another backend. */
      if (mine !== refreshes) return;
      var before = server.backend;
      server = answer;
      find('[data-address]').textContent = answer.address;
      /* While the same one does not answer, its models stay as they were. */
      if (!answer.problem || answer.backend !== before) models = answer.models;
      offline.hidden = !answer.problem;
      find('.banner-text', offline).textContent = answer.problem || '';
    } catch (error) {
      if (mine !== refreshes) return;
      find('.banner-text', offline).textContent = error.message;
      offline.hidden = false;
      /* So that the banner goes once there is an answer again. */
      modelsBefore = '';
      return;
    }
    /* Drawing them again would take the focus from what is in them. */
    var now = JSON.stringify([models, server.backend, server.backends, server.threads, server.arguments, loading, running && running.stage]);
    if (now === modelsBefore) return;
    modelsBefore = now;
    if (!chat) return;
    /* The page opened before the backend did, or another one is in use now. */
    if (!findModel(chat.model) && !chat.messages.length) chat.model = newChat().model;
    fillModels();
    showThinking();
    showFields();
    drawModels();
  }

  /* --- Which backend --- */
  var backendDialog = document.getElementById('backend');

  function showBackends() {
    each('[data-backends]', function (group) {
      group.replaceChildren.apply(group, server.backends.map(function (one) {
        var button = textButton(one.name + (one.there ? '' : ' (not installed)'), '', function () { pickBackend(one.id); });
        button.setAttribute('aria-pressed', String(one.id === server.backend));
        /* What is being loaded or written is still from the one before. */
        button.disabled = !one.there || Boolean(loading || running);
        return button;
      }));
    });
    /* Nothing works without one, so this stays until there is a pick, here or on
       another device. */
    var asks = server.backends.length > 0 && !server.backend;
    if (asks && !backendDialog.open) UI.openDialog(backendDialog);
    if (!asks && backendDialog.open) UI.closeDialog(backendDialog);
  }
  backendDialog.addEventListener('cancel', function (event) { event.preventDefault(); });
  /* A browser lets a second Escape through. */
  backendDialog.addEventListener('close', showBackends);

  async function pickBackend(id) {
    if (id === server.backend) return;
    each('[data-backends] > .button', function (button) { button.disabled = true; });
    try {
      await Api.pick(id);
    } catch (error) { fail(error); }
    await refreshModels();
    showBackends();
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
    return images.map(function (image) { return { type: 'image', name: image.name, url: image.url }; })
      .concat(text ? [{ type: 'text', text: text }] : []);
  }

  /* The chat as the backends take it. Most models want turns that alternate, so two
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
      if (onlyText) turn.content = [{ type: 'text', text: turn.content.map(function (part) { return part.text; }).join('\n\n') }];
    });
    if (target.options.system.trim()) turns.unshift({ role: 'system', content: [{ type: 'text', text: target.options.system }] });
    return turns;
  }

  /* Whether it can see images. Until it is loaded, that is up to what it will be
     loaded with. */
  function sees(model) {
    var wanted = !model.loaded.length && loadSettings(model.key)['strata.vision'];
    return wanted ? wanted !== 'off' : model.vision;
  }

  function request(target, model, messages) {
    var set = Object.assign({}, target.options.set, thinkingSettings(model, target.options.thinking));
    /* Set for another model, perhaps, and there is no field here to take it back. */
    model.lacks.forEach(function (key) { delete set[key]; });
    return { messages: conversation(target, messages, sees(model)), settings: set };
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
      var loaded = await Api.load({ model: model.key, settings: allowed(loadSettings(model.key)), alone: alone.checked }, mine.stop.signal);
      if (!model.loaded.length) refreshModels();
      mine.stage = 'wait';
      showModel();
      paint();
      var body = request(target, model, target.messages.slice(0, longer ? index + 1 : index));
      body.model = loaded.id;
      /* Strata goes on better with what the model thought before. */
      if (longer && version.thinking) body.messages[body.messages.length - 1].thinking = version.thinking;
      started = performance.now();
      await Api.reply(body, mine.stop.signal, function (piece) {
        if (piece.finish) {
          version.finish = piece.finish;
          if (piece.tokens) version.tokens = tokensBefore + (pieces = piece.tokens);
          if (piece.total) version.total = piece.total;
        }
        if (!piece.text && !piece.thinking) return;
        last = performance.now();
        if (!first) first = last;
        pieces++;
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
    if (model && !sees(model) && attached.some(function (file) { return file.url; })) {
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

  /* --- Keeping up with the backends and other devices ----------------------------------------------------------- */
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
      answer.chat.options = upgrade(answer.chat.options);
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
