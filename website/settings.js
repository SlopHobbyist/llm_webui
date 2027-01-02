/* The settings of LM Studio and Strata: what there is to set for a model and for a
   reply, and the fields for it. It knows nothing of chats. script.js calls
   window.Settings.

   A set of settings is an object from LM Studio's name for each to its value, just
   as LM Studio takes it. Strata has names of its own for how a model is loaded, and
   backend/strata.py turns the others into what it takes. A set only has what the
   visitor changed. All else is left to the backend, and the field shows what that is
   as far as the page knows. */
(function () {
  'use strict';

  function make(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

  /* --- What there is -------------------------------------------------------------- */
  /* type      number, check-number, select, check-select, switch, text, strings,
               schema, template, arguments or drafting
     usual     what LM Studio does when told nothing. Without it, that depends on the
               model or the computer
     varies    "usual" is only so in LM Studio. Elsewhere it depends on the model
     off       what a check-... does while it is not checked
     slider    [least, most, step], if it has one
     most      may be a function, which gets what script.js passes to fields()
     shown     turns the value into the number in the field, and "kept" back
     basic     also there while the advanced settings are hidden
     needs     whether it does anything, by the other values */
  var AUTO = [['auto', 'Auto'], ['on', 'On'], ['off', 'Off']];
  var CACHE = ['f32', 'f16', 'q8_0', 'q5_1', 'q5_0', 'q4_1', 'q4_0', 'iq4_nl'].map(function (name) { return [name, name]; });
  var DRAFT = 'llm.load.speculativeDecoding.';
  function drafts(value) { return Boolean(value(DRAFT + 'draftMtp') || (value(DRAFT + 'draftSimple') && value(DRAFT + 'draftModel'))); }

  var DRAFTING = [
    { key: DRAFT + 'draftModel', label: 'Draft model', type: 'drafting', usual: '',
      hint: 'A small model guesses the next few tokens and the main one checks them, which can be faster. It has to be of the same family as the main model. MTP is for models that have the drafting built in.' },
    { key: DRAFT + 'draftMinContinueProbability', label: 'Drafting probability cutoff', type: 'number', min: 0, max: 1, step: 0.01, slider: [0, 1, 0.01], usual: 0, needs: drafts,
      hint: 'Goes on drafting for as long as a token is at least this likely.' },
    { key: DRAFT + 'draftMinTokens', label: 'Min draft size', type: 'number', min: 0, step: 1, slider: [0, 10, 1], usual: 0, needs: drafts,
      hint: 'Shorter drafts than this are not used.' },
    { key: DRAFT + 'draftMaxTokens', label: 'Max draft size', type: 'number', min: 0, step: 1, slider: [0, 30, 1], usual: 3, needs: drafts,
      hint: 'The most tokens to draft at once.' }
  ];

  var LOAD = [
    { key: 'llm.load.contextLength', label: 'Context length', type: 'number', min: 1, step: 1, basic: true, context: true,
      most: function (about) { return about.context; },
      hint: 'How many tokens of the chat the model can have in mind at once. More takes more memory.' },
    { key: 'llm.load.llama.acceleration.offloadRatio', label: 'GPU offload, in %', type: 'number', min: 0, max: 100, step: 1, slider: [0, 100, 1], basic: true,
      shown: function (value) { return value === 'max' ? 100 : value === 'off' ? 0 : Math.round(value * 100); },
      kept: function (number) { return number / 100; },
      hint: 'How much of the model\'s layers the GPU works on. The CPU does the rest.' },
    { key: 'load.gpuStrictVramCap', label: 'Limit offload to dedicated GPU memory', type: 'select', options: [[true, 'On'], [false, 'Off']],
      hint: 'Keeps the model out of the memory that the GPU shares with the CPU, which is slow. Fewer layers may be offloaded than asked for.' },
    { key: 'llm.load.llama.cpuThreadPoolSize', label: 'CPU thread pool size', type: 'number', min: 1, step: 1,
      slider: function (about) { return [1, about.threads || 64, 1]; },
      hint: 'The most CPU threads the model can use.' },
    { key: 'llm.load.llama.evalBatchSize', label: 'Evaluation batch size', type: 'number', min: 1, step: 1, usual: 2048,
      hint: 'How many tokens of the prompt are handed over at once. More can be faster and takes more memory.' },
    { key: 'llm.load.llama.physicalBatchSize', label: 'Physical batch size', type: 'number', min: 1, step: 1, usual: 512,
      hint: 'How many of those are computed at once. No more than the evaluation batch size.' },
    { key: 'llm.load.numParallelSessions', label: 'Max concurrent predictions', type: 'number', min: 1, max: 1023, step: 1, usual: 4, experimental: true,
      hint: 'How many replies the model can write at the same time.' },
    { key: 'llm.load.useUnifiedKvCache', label: 'Unified KV cache', type: 'switch', usual: true, experimental: true,
      hint: 'Replies that are written at the same time share one context. While off, each has its own, which takes that many times the memory.' },
    { key: 'llm.load.llama.contextCheckpoints', label: 'Context checkpoints', type: 'number', min: 0, step: 1, usual: 32,
      hint: 'The most checkpoints of the context to keep, which save some models from reading the chat again. 0 turns them off.' },
    { key: 'llm.load.llama.reasoningBudgetMessage', label: 'Reasoning budget message', type: 'text', usual: '',
      hint: 'Put at the end of the thinking when the reasoning budget runs out.' },
    { key: 'llm.load.llama.ropeFrequencyBase', label: 'RoPE frequency base', type: 'check-number', min: 0, step: 'any', start: 10000, off: 'Auto',
      hint: 'For contexts longer than the model was made for.' },
    { key: 'llm.load.llama.ropeFrequencyScale', label: 'RoPE frequency scale', type: 'check-number', min: 0, step: 'any', start: 1, off: 'Auto',
      hint: 'For contexts longer than the model was made for.' },
    { key: 'llm.load.offloadKVCacheToGpu', label: 'Offload KV cache to GPU memory', type: 'switch', usual: true,
      hint: 'Faster, and takes more GPU memory.' },
    { key: 'llm.load.loadMode', label: 'Model load mode', type: 'select', usual: 'auto',
      options: [['auto', 'Auto'], ['none', 'Read into memory'], ['mmap', 'Memory-map'], ['mlock', 'Read and lock'], ['mmap+mlock', 'Memory-map and lock'], ['dio', 'Direct I/O']],
      hint: 'How the file of the model is read. Locked means that it is never moved out of RAM.' },
    { key: 'llm.load.lazyMode', label: 'On-demand tensor loading', type: 'select', usual: 'auto', options: AUTO,
      hint: 'Reads parts of the model only once they are needed.' },
    { key: 'llm.load.seed', label: 'Seed', type: 'check-number', min: -1, step: 1, start: 0, off: 'Random seed',
      hint: 'With the same seed, the same chat gets the same reply.' }
  ].concat(DRAFTING, [
    { key: 'llm.load.promptTemplate', label: 'Chat template', type: 'template',
      hint: 'How the chat is written out for the model, in Jinja. It comes with the model, so this is only for one that is broken.' },
    { key: 'llm.load.flashAttention', label: 'Flash attention', type: 'select', usual: 'auto', options: AUTO,
      hint: 'Faster and takes less memory, with most models.' },
    { key: 'llm.load.llama.kCacheQuantizationType', label: 'K cache quantization type', type: 'check-select', options: CACHE, start: 'f16', off: 'Auto', experimental: true,
      hint: 'Smaller types take less memory and are less exact.' },
    { key: 'llm.load.llama.vCacheQuantizationType', label: 'V cache quantization type', type: 'check-select', options: CACHE, start: 'f16', off: 'Auto', experimental: true,
      hint: 'Smaller types take less memory and are less exact. It needs flash attention.' },
    { key: 'llm.load.llama.argumentsOverride', label: 'llama.cpp arguments override', type: 'arguments',
      available: function (about) { return about.arguments; },
      hint: 'Goes before everything above. One for each line, such as --cache-reuse 64.' }
  ]);

  /* How Strata starts a preset. What is not set is as the preset has it. */
  var STRATA = [
    { key: 'strata.context', label: 'Context length', type: 'number', min: 8192, max: 1048576, step: 1, basic: true,
      hint: 'How many tokens of the chat the model can have in mind at once. More takes more memory.' },
    { key: 'strata.vision', label: 'Vision', type: 'select', basic: true,
      options: [['off', 'Off'], ['on', 'On'], ['cpu', 'On the CPU'], ['gpu', 'On the GPU']],
      hint: 'Whether the model can see images, and what reads them. Off takes less memory.' },
    { key: 'strata.parallel', label: 'Parallel requests', type: 'number', min: 1, max: 64, step: 1,
      hint: 'How many replies the model can write at the same time. With some models, more than one turns off drafting.' },
    { key: 'strata.kv', label: 'KV cache format', type: 'select', options: ['int8', 'q4_0', 'k8v4', 'fp16'].map(function (name) { return [name, name]; }),
      hint: 'Smaller formats take less memory and are less exact. Not every model has all of them.' },
    { key: 'strata.vramReserve', label: 'GPU memory to leave free, in MiB', type: 'number', min: 0, max: 1048575, step: 1,
      hint: 'For other programs. Not every engine goes by it.' }
  ];

  var REPLY = {
    reasoning: [
      { key: 'llm.prediction.reasoning.budgetTokens', label: 'Reasoning budget', type: 'check-number', min: 0, step: 1, start: 1024, off: 'Unrestricted',
        hint: 'The most tokens the model can think for before it has to answer.' }
    ],
    settings: [
      { key: 'llm.prediction.temperature', label: 'Temperature', type: 'number', min: 0, step: 0.01, slider: [0, 2, 0.01], usual: 0.8, varies: true,
        hint: 'Higher is more varied, lower more predictable.' },
      { key: 'llm.prediction.maxPredictedTokens', label: 'Limit response length', type: 'check-number', min: 1, step: 1, start: 1000, off: 'No limit',
        hint: 'In tokens. Thinking counts too.' },
      { key: 'llm.prediction.contextOverflowPolicy', label: 'Context overflow', type: 'select', usual: 'truncateMiddle',
        options: [['truncateMiddle', 'Truncate middle'], ['rollingWindow', 'Rolling window'], ['stopAtLimit', 'Stop at limit']],
        hint: 'What to do once the chat no longer fits: leave out the middle, leave out the start, or stop.' },
      { key: 'llm.prediction.stopStrings', label: 'Stop strings', type: 'strings', usual: [],
        hint: 'The reply ends where the model writes one of these.' },
      { key: 'llm.prediction.llama.cpuThreads', label: 'CPU threads', type: 'number', min: 1, step: 1,
        slider: function (about) { return [1, about.threads || 64, 1]; },
        hint: 'How many CPU threads write the reply.' }
    ],
    sampling: [
      { key: 'llm.prediction.topKSampling', label: 'Top K sampling', type: 'number', min: -1, max: 500, step: 1, usual: 40, varies: true,
        hint: 'Picks from this many of the likeliest tokens. 0 turns it off.' },
      { key: 'llm.prediction.repeatPenalty', label: 'Repeat penalty', type: 'check-number', min: 0, step: 0.01, start: 1.1, usual: { checked: true, value: 1 }, off: 'Off',
        hint: 'Above 1, the model repeats itself less.' },
      { key: 'llm.prediction.llama.presencePenalty', label: 'Presence penalty', type: 'check-number', min: -2, max: 2, step: 0.01, start: 0, off: 'Off',
        hint: 'Above 0, the model uses words again less, however often they were there.' },
      { key: 'llm.prediction.topPSampling', label: 'Top P sampling', type: 'check-number', min: 0, max: 1, step: 0.01, slider: [0, 1, 0.01], start: 0.95, usual: { checked: true, value: 0.95 }, off: 'Off', varies: true,
        hint: 'Picks from the likeliest tokens that together have this probability.' },
      { key: 'llm.prediction.minPSampling', label: 'Min P sampling', type: 'check-number', min: 0, max: 1, step: 0.01, slider: [0, 1, 0.01], start: 0.05, usual: { checked: true, value: 0.05 }, off: 'Off', varies: true,
        hint: 'Leaves out tokens that are less likely than this, compared to the likeliest one.' }
    ],
    structured: [
      { key: 'llm.prediction.structured', label: 'Structured output', type: 'schema', usual: { type: 'none' },
        hint: 'The reply is JSON that follows this JSON schema. Without a schema, it is any JSON.' }
    ]
  };

  /* --- The fields ------------------------------------------------------------------- */
  var ids = 0;

  function makeSwitch(label) {
    var holder = make('label', 'switch');
    var input = holder.appendChild(make('input'));
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.setAttribute('aria-label', label);
    holder.appendChild(make('span', 'switch-track')).appendChild(make('span', 'switch-thumb'));
    return { element: holder, input: input };
  }

  /* Each makes its part of a row, in "head" beside the name or in "row" below it,
     and returns what shows a value. That is undefined if nobody knows it. */
  var TYPES = {
    number: function (field, parts, set) {
      var about = parts.about;
      var most = field.most ? field.most(about) : field.max;
      var slides = typeof field.slider === 'function' ? field.slider(about) : field.slider;
      var box = parts.head.appendChild(make('input', 'input setting-number'));
      box.type = 'number';
      box.id = parts.id;
      box.step = field.step;
      box.min = field.min;
      if (most) box.max = most;
      box.placeholder = 'Auto';

      var slider = null;
      /* Each step of a context is as much longer as the one before. */
      var least = Math.log2(512);
      if (field.context && most) slides = [least, Math.log2(most), 0.01];
      if (slides) {
        slider = parts.row.appendChild(make('input', 'slider'));
        slider.type = 'range';
        slider.setAttribute('aria-label', field.label + ' slider');
        slider.min = slides[0];
        slider.max = slides[1];
        slider.step = slides[2];
        slider.addEventListener('input', function () {
          var value = Number(slider.value);
          if (field.context) value = value > slides[1] - 0.02 ? most : Math.round(Math.pow(2, value) / 256) * 256;
          box.value = value;
          keep(value);
        });
      }
      function keep(number) { set(field.kept ? field.kept(number) : number); }
      function slide(number) { if (slider) slider.value = field.context ? Math.log2(Math.max(1, number)) : number; }
      function good() {
        var value = Number(box.value);
        return box.value !== '' && !isNaN(value) && value >= field.min && (!most || value <= most) &&
          (field.step !== 1 || Number.isInteger(value));
      }
      /* One that is being typed can be empty or too small for a moment. */
      box.addEventListener('input', function () {
        if (!good()) return;
        slide(Number(box.value));
        keep(Number(box.value));
      });
      box.addEventListener('change', function () {
        if (good()) return;
        if (box.value === '' || isNaN(box.value)) return set(undefined);
        var value = Math.max(field.min, Math.min(most || Infinity, Number(box.value)));
        if (field.step === 1) value = Math.round(value);
        box.value = value;
        slide(value);
        keep(value);
      });
      return function (value) {
        var number = value === undefined ? '' : field.shown ? field.shown(value) : value;
        /* What is being typed stays as it is, such as the "0." of 0.5. */
        if (number === '' || box.value === '' || Number(box.value) !== number) box.value = number;
        slide(number === '' ? slides ? slides[0] : 0 : number);
        if (slider) slider.classList.toggle('is-unknown', number === '');
      };
    },

    'check-number': function (field, parts, set) { return checked(field, parts, set, TYPES.number); },
    'check-select': function (field, parts, set) { return checked(field, parts, set, TYPES.select); },

    select: function (field, parts, set) {
      /* When the backend's own setting is unknown, that is one of the choices. */
      var options = field.usual === undefined && !field.off ? [[undefined, parts.about.backend + '\'s setting']].concat(field.options) : field.options;
      options = options.map(function (option) { return { value: option[0], label: option[1] }; });
      var dropdown = Dropdown.make(parts.head.appendChild(make('div', 'setting-select')), { id: parts.id, label: field.label, changed: set });
      return function (value) { dropdown.show(options, value); };
    },

    switch: function (field, parts, set) {
      var made = makeSwitch(field.label);
      made.input.id = parts.id;
      parts.head.appendChild(made.element);
      made.input.addEventListener('change', function () { set(made.input.checked); });
      return function (value) { made.input.checked = Boolean(value); };
    },

    text: function (field, parts, set) {
      var box = parts.row.appendChild(make('input', 'input'));
      box.id = parts.id;
      box.addEventListener('input', function () { set(box.value); });
      return function (value) { if (box.value !== (value || '')) box.value = value || ''; };
    },

    strings: function (field, parts, set) {
      var box = parts.head.appendChild(make('input', 'input setting-select'));
      var chips = parts.row.appendChild(make('div', 'chip-set'));
      var now = [];
      box.id = parts.id;
      box.placeholder = 'Type, then Enter';
      box.enterKeyHint = 'done';
      function add() {
        if (!box.value) return;
        var next = now.indexOf(box.value) < 0 ? now.concat(box.value) : now;
        box.value = '';
        set(next);
      }
      box.addEventListener('keydown', function (event) {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        add();
      });
      box.addEventListener('blur', add);
      return function (value) {
        now = value || [];
        chips.hidden = !now.length;
        chips.textContent = '';
        now.forEach(function (text) {
          var chip = chips.appendChild(make('button', 'chip'));
          chip.type = 'button';
          chip.title = 'Remove';
          chip.setAttribute('aria-label', 'Remove ' + text);
          chip.append(make('span', 'setting-string', text), UI.icon('close', 'icon-sm'));
          chip.addEventListener('click', function () {
            set(now.filter(function (other) { return other !== text; }));
            box.focus();
          });
        });
      };
    },

    schema: function (field, parts, set) {
      var made = makeSwitch(field.label);
      made.input.id = parts.id;
      parts.head.appendChild(made.element);
      var box = parts.row.appendChild(make('textarea', 'textarea setting-code'));
      box.rows = 8;
      box.spellcheck = false;
      box.placeholder = '{\n  "type": "object",\n  "properties": { }\n}';
      box.setAttribute('aria-label', 'JSON schema');
      var wrong = parts.row.appendChild(make('p', 'field-error'));
      var shown;
      function keep() {
        var next = { type: made.input.checked ? 'json' : 'none' };
        wrong.textContent = '';
        if (box.value.trim()) {
          try {
            next.jsonSchema = JSON.parse(box.value);
            if (!next.jsonSchema || typeof next.jsonSchema !== 'object') throw new Error('it has to be an object');
          } catch (error) {
            /* The last one that was right stays in use. */
            wrong.textContent = 'Not in use: ' + error.message;
            if (shown && shown.jsonSchema) next.jsonSchema = shown.jsonSchema; else delete next.jsonSchema;
          }
        }
        wrong.hidden = !wrong.textContent;
        shown = next;
        set(next);
      }
      made.input.addEventListener('change', keep);
      box.addEventListener('input', keep);
      return function (value) {
        made.input.checked = value.type === 'json';
        box.hidden = !made.input.checked;
        if (box.hidden) wrong.hidden = true;
        if (same(value, shown)) return;
        shown = value;
        wrong.hidden = true;
        box.value = value.jsonSchema ? JSON.stringify(value.jsonSchema, null, 2) : '';
      };
    },

    template: function (field, parts, set) {
      var folded = parts.row.appendChild(make('details', 'setting-fold'));
      folded.appendChild(make('summary', '', 'Show the template'));
      var box = folded.appendChild(make('textarea', 'textarea setting-code'));
      box.id = parts.id;
      box.rows = 12;
      box.spellcheck = false;
      box.placeholder = 'The model\'s own. It can be seen here once the model is loaded.';
      box.addEventListener('input', function () {
        set(box.value.trim() ? { type: 'jinja', jinjaPromptTemplate: { template: box.value } } : undefined);
      });
      return function (value) {
        var text = value && value.jinjaPromptTemplate ? value.jinjaPromptTemplate.template : '';
        if (box.value !== text && document.activeElement !== box) box.value = text;
      };
    },

    arguments: function (field, parts, set) {
      var made = makeSwitch(field.label);
      made.input.id = parts.id;
      parts.head.appendChild(made.element);
      var box = parts.row.appendChild(make('textarea', 'textarea setting-code'));
      box.rows = 4;
      box.spellcheck = false;
      box.placeholder = '--cache-reuse 64';
      box.setAttribute('aria-label', field.label);
      function read() {
        return box.value.split('\n').map(function (line) { return line.trim(); }).filter(Boolean).map(function (line) {
          var match = /^([^\s=]+)(?:\s+|=)?([\s\S]*)$/.exec(line);
          return { key: match[1], value: match[2] };
        });
      }
      function keep() {
        set({ enabled: made.input.checked, disabledParameters: [], overrideParameters: read(), excludeAllConfig: false });
      }
      made.input.addEventListener('change', keep);
      box.addEventListener('input', keep);
      return function (value) {
        var given = value ? value.overrideParameters : [];
        made.input.checked = Boolean(value && value.enabled);
        box.hidden = !made.input.checked;
        if (!same(given, read())) {
          box.value = given.map(function (one) { return (one.key + ' ' + one.value).trim(); }).join('\n');
        }
      };
    },

    /* One choice for the three settings that say what drafts. */
    drafting: function (field, parts, set, all) {
      var dropdown = Dropdown.make(parts.row.appendChild(make('div')), { id: parts.id, label: field.label, changed: function (choice) {
        var model = choice.slice(6);
        /* Off only has to be said where LM Studio would draft by itself. */
        if (choice === 'off' && !parts.given(DRAFT + 'draftSimple') && !parts.given(DRAFT + 'draftMtp')) {
          all({ draftSimple: undefined, draftMtp: undefined, draftModel: undefined });
        } else {
          all({ draftSimple: Boolean(model), draftMtp: choice === 'mtp', draftModel: model });
        }
      } });
      return function (value, whole) {
        var model = whole(DRAFT + 'draftSimple') ? value : '';
        var others = parts.about.drafts || [];
        if (model && !others.some(function (other) { return other.key === model; })) others = others.concat({ key: model, name: model });
        dropdown.show([{ value: 'off', label: 'Off' }, { value: 'mtp', label: 'MTP, built into the model' }].concat(others.map(function (other) {
          return { value: 'model:' + other.key, label: other.name, group: 'Smaller models' };
        })), whole(DRAFT + 'draftMtp') ? 'mtp' : model ? 'model:' + model : 'off');
      };
    }
  };

  /* A field that only counts while the box beside its name is checked. */
  function checked(field, parts, set, inner) {
    var box = make('input');
    box.type = 'checkbox';
    box.className = 'setting-check';
    box.setAttribute('aria-label', 'Set ' + field.label);
    parts.name.after(box);
    var off = parts.head.appendChild(make('span', 'text-body-2 text-muted setting-off', field.off));
    var last = field.usual ? field.usual.value : field.start;
    var before = parts.row.lastChild;
    var show = inner(field, parts, function (value) {
      if (value === undefined) { set(undefined); return; }
      last = value;
      set({ checked: true, value: value });
    });
    var control = parts.head.lastChild;
    var slider = parts.row.lastChild !== before ? parts.row.lastChild : null;
    box.addEventListener('change', function () { set({ checked: box.checked, value: last }); });
    return function (value) {
      var on = Boolean(value && value.checked);
      if (on) last = value.value;
      box.checked = on;
      off.hidden = on;
      off.textContent = value === undefined && field.varies ? 'Auto' : field.off;
      control.hidden = !on;
      if (slider) slider.hidden = !on;
      show(on ? value.value : last);
    };
  }

  /* Fills "root" with the fields. "source" has

       settings()     the settings that the fields show and change
       given(key)     what the backend has for one by itself, if that is known
       changed()      called after the visitor changed something
       about          { backend, lacks, context, threads, arguments, drafts } of the
                      model. "lacks" has the keys of what it does not take

     Returns a function that shows the settings again, after they changed elsewhere. */
  function fields(root, list, source) {
    var rows = [];
    root.textContent = '';

    function value(key) {
      var own = source.settings()[key];
      if (own !== undefined) return own;
      var given = source.given(key);
      if (given !== undefined) return given;
      var field = list.find(function (other) { return other.key === key; });
      return field && (field.varies && source.about.backend !== 'LM Studio' ? undefined : field.usual);
    }
    function write(key, next) {
      if (next === undefined) delete source.settings()[key];
      else source.settings()[key] = next;
    }
    function refresh() { rows.forEach(function (row) { row(); }); }
    function done() { refresh(); source.changed(); }

    list.forEach(function (field) {
      if (source.about.lacks.indexOf(field.key) > -1 || (field.available && !field.available(source.about))) return;
      var element = root.appendChild(make('div', 'setting'));
      if (!field.basic) element.classList.add('is-advanced');
      var head = element.appendChild(make('div', 'setting-head'));
      var id = 'setting-' + (++ids);
      var name = head.appendChild(make('label', 'setting-name', field.label));
      name.htmlFor = id;

      var hint = make('p', 'field-hint', field.hint);
      hint.hidden = true;
      var help = head.appendChild(make('button', 'setting-help'));
      help.type = 'button';
      help.title = field.hint;
      help.setAttribute('aria-label', 'About ' + field.label);
      help.setAttribute('aria-expanded', 'false');
      help.appendChild(UI.icon('help_outline', 'icon-sm'));
      help.addEventListener('click', function () {
        hint.hidden = !hint.hidden;
        help.setAttribute('aria-expanded', String(!hint.hidden));
      });
      if (field.experimental) head.appendChild(make('span', 'setting-tag', 'Experimental'));

      var undo = head.appendChild(make('button', 'setting-undo'));
      undo.type = 'button';
      undo.title = 'Back to ' + source.about.backend + '\'s setting';
      undo.setAttribute('aria-label', field.label + ': back to ' + source.about.backend + '\'s setting');
      undo.appendChild(UI.icon('undo', 'icon-sm'));
      head.appendChild(make('span', 'setting-gap'));

      var keys = field.type === 'drafting' ? [DRAFT + 'draftSimple', DRAFT + 'draftMtp', DRAFT + 'draftModel'] : [field.key];
      undo.addEventListener('click', function () {
        keys.forEach(function (key) { write(key, undefined); });
        done();
      });

      var show = TYPES[field.type](field, { head: head, row: element, name: name, id: id, about: source.about, given: source.given },
        function (next) { write(field.key, next); done(); },
        function (several) {
          Object.keys(several).forEach(function (key) { write(DRAFT + key, several[key]); });
          done();
        });
      element.appendChild(hint);

      function row() {
        show(value(field.key), value);
        undo.hidden = !keys.some(function (key) { return source.settings()[key] !== undefined; });
        element.classList.toggle('is-set', !undo.hidden);
        var idle = Boolean(field.needs && !field.needs(value));
        element.classList.toggle('is-idle', idle);
        element.querySelectorAll('.input, .select, .slider').forEach(function (control) { control.disabled = idle; });
      }
      rows.push(row);
    });
    refresh();
    return refresh;
  }

  /* Whether a model drafts the same way with two sets of settings. Each is a function
     from a key to the value. */
  function sameDrafting(a, b) {
    function all(value) {
      function or(key, usual) { var has = value(DRAFT + key); return has === undefined ? usual : has; }
      var simple = or('draftSimple', false);
      var mtp = or('draftMtp', false);
      if (!simple && !mtp) return [];
      return [simple, mtp, simple ? or('draftModel', '') : '', or('draftMaxTokens', 3), or('draftMinTokens', 0), or('draftMinContinueProbability', 0)];
    }
    return same(all(a), all(b));
  }

  window.Settings = {
    /* By the backend of the model. */
    LOAD: { 'LM Studio': LOAD, Strata: STRATA },
    DRAFTING: DRAFTING,
    REPLY: REPLY,
    fields: fields,
    sameDrafting: sameDrafting,
    same: same
  };
})();
