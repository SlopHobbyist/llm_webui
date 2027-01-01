/* The dropdowns: a field that opens the Wavefront kit's list instead of the one of
   the system. It has the kit's markup, so its looks and its scrollbar are the kit's.
   The kit's own script for that is for fields to type in, whose choices never change.
   settings.js and script.js call window.Dropdown. */
(function () {
  'use strict';

  /* Between the list and the edge of the window. */
  var EDGE = 8;
  var GAP = 4;
  var ids = 0;
  /* The one that is open: { close, place, box, button }. There is one at a time. */
  var opened = null;

  function make(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  /* Fills "box", an empty element. "about" has

       id         for a label to point to, if there is one
       label      what it is read as
       changed    called with the value that the visitor picked

     Returns show(options, value), which says what there is to pick and what is
     picked. An option is { value, label, group }. Those of a group follow each other.
     The value can be anything that === can compare. */
  function dropdown(box, about) {
    var options = [];
    var items = [];
    var picked = -1;
    var active = -1;
    var typed = '';
    var typedAt = 0;

    box.classList.add('combobox', 'dropdown');
    box.dataset.open = 'false';
    var button = box.appendChild(make('button', 'select'));
    var text = button.appendChild(make('span'));
    var arrow = box.appendChild(make('span', 'combobox-toggle'));
    arrow.appendChild(UI.icon('arrow_drop_down'));
    var popup = box.appendChild(make('div', 'combobox-popup'));
    /* Over everything, a dialog too, and not cut off by what scrolls around it. */
    popup.setAttribute('popover', 'manual');
    var list = popup.appendChild(make('ul', 'listbox'));
    list.id = 'dropdown-' + (++ids);
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', about.label);
    button.type = 'button';
    if (about.id) button.id = about.id;
    button.setAttribute('role', 'combobox');
    button.setAttribute('aria-label', about.label);
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-controls', list.id);
    button.setAttribute('aria-expanded', 'false');

    function isOpen() { return box.dataset.open === 'true'; }

    function activate(index) {
      if (items[active]) items[active].classList.remove('is-active');
      active = Math.max(0, Math.min(index, items.length - 1));
      if (!items[active]) return;
      items[active].classList.add('is-active');
      button.setAttribute('aria-activedescendant', items[active].id);
      /* The heading of the first one too. */
      if (active) items[active].scrollIntoView({ block: 'nearest' });
      else list.scrollTop = 0;
    }

    function place() {
      var field = button.getBoundingClientRect();
      var width = document.documentElement.clientWidth;
      var below = window.innerHeight - field.bottom - GAP - EDGE;
      var above = field.top - GAP - EDGE;
      var scrolled = list.scrollTop;
      list.style.maxHeight = 'none';
      var up = list.offsetHeight > below && above > below;
      list.style.maxHeight = Math.max(80, Math.min(400, up ? above : below)) + 'px';
      list.scrollTop = scrolled;
      popup.style.minWidth = field.width + 'px';
      popup.style.maxWidth = Math.max(field.width, Math.min(480, width - 2 * EDGE)) + 'px';
      popup.style.top = up ? 'auto' : field.bottom + GAP + 'px';
      popup.style.bottom = up ? window.innerHeight - field.top + GAP + 'px' : 'auto';
      popup.style.left = Math.max(EDGE, Math.min(field.left, width - EDGE - popup.offsetWidth)) + 'px';
    }

    function open() {
      if (isOpen() || !items.length) return;
      if (opened) opened.close();
      popup.showPopover();
      box.dataset.open = 'true';
      button.setAttribute('aria-expanded', 'true');
      place();
      opened = { close: close, place: place, box: box, button: button };
      activate(picked);
    }

    function close() {
      if (!isOpen()) return;
      opened = null;
      box.dataset.open = 'false';
      button.setAttribute('aria-expanded', 'false');
      button.removeAttribute('aria-activedescendant');
      if (items[active]) items[active].classList.remove('is-active');
      active = -1;
      if (popup.matches(':popover-open')) popup.hidePopover();
    }

    function pick(index) {
      picked = index;
      text.textContent = options[index] ? options[index].label : '';
      items.forEach(function (item, other) { item.setAttribute('aria-selected', String(other === index)); });
    }

    function choose(index) {
      var changes = index !== picked && Boolean(options[index]);
      close();
      if (!changes) return;
      pick(index);
      about.changed(options[index].value);
    }

    /* Goes to the next one that starts with what is typed. */
    function search(letter) {
      var now = Date.now();
      typed = now - typedAt > 700 ? letter : typed + letter;
      typedAt = now;
      /* The same letter again is for the one after. */
      var again = typed.split('').every(function (other) { return other === typed[0]; });
      var wanted = again ? typed[0] : typed;
      var from = active + (again ? 1 : 0);
      for (var i = 0; i < options.length; i++) {
        var index = (from + i) % options.length;
        if (options[index].label.toLowerCase().indexOf(wanted) === 0) return activate(index);
      }
    }

    /* The Enter key and the space bar come here as well, as a click without a count. */
    button.addEventListener('click', function (event) {
      /* The kit closes every list on a click that gets to the document. */
      event.stopPropagation();
      if (!isOpen()) { button.focus(); open(); }
      else if (event.detail === 0) choose(active);
      else close();
    });
    button.addEventListener('keydown', function (event) {
      if (event.ctrlKey || event.metaKey) return;
      var key = event.key;
      if (key === 'Escape') {
        if (!isOpen()) return;
        /* Not for the dialog around it. */
        event.preventDefault();
        event.stopPropagation();
        return close();
      }
      if (key === 'Tab') { if (isOpen()) choose(active); return; }
      var to = { ArrowDown: active + 1, ArrowUp: active - 1, PageDown: active + 10, PageUp: active - 10, Home: 0, End: items.length - 1 }[key];
      var letter = key.length === 1 && key !== ' ' && !event.altKey;
      if (to === undefined && !letter) return;
      event.preventDefault();
      if (!isOpen()) {
        open();
        if (!letter) return;
      }
      if (letter) search(key.toLowerCase());
      else if (event.altKey && key === 'ArrowUp') choose(active);
      else activate(to);
    });
    button.addEventListener('blur', close);

    /* The field keeps the focus. */
    popup.addEventListener('mousedown', function (event) { event.preventDefault(); });
    popup.addEventListener('click', function (event) {
      event.stopPropagation();
      var item = event.target.closest('.listbox-option');
      if (item) choose(items.indexOf(item));
    });
    list.addEventListener('pointermove', function (event) {
      var item = event.target.closest('.listbox-option');
      if (item && items.indexOf(item) !== active) activate(items.indexOf(item));
    });
    /* For the kit, which closes it by this on a click elsewhere. */
    box._uiCombobox = { close: close };

    function fill(next) {
      var group;
      close();
      options = next;
      list.textContent = '';
      items = options.map(function (option, index) {
        if (option.group && option.group !== group) {
          list.appendChild(make('li', 'listbox-group', option.group)).setAttribute('role', 'presentation');
        }
        group = option.group;
        var item = list.appendChild(make('li', 'listbox-option'));
        item.id = list.id + '-' + index;
        item.setAttribute('role', 'option');
        item.appendChild(make('span', 'listbox-option-title', option.label));
        item.appendChild(UI.icon('check', 'icon-sm listbox-option-check'));
        return item;
      });
    }

    return {
      show: function (next, value) {
        /* The same again would close it for nothing. */
        if (JSON.stringify(next) !== JSON.stringify(options)) fill(next);
        pick(options.findIndex(function (option) { return option.value === value; }));
      }
    };
  }

  window.addEventListener('resize', function () { if (opened) opened.place(); });
  /* It stays with its field, until that is scrolled away. */
  document.addEventListener('scroll', function (event) {
    if (!opened || !event.target.contains(opened.box)) return;
    var field = opened.button.getBoundingClientRect();
    var around = event.target === document ? { top: 0, bottom: window.innerHeight } : event.target.getBoundingClientRect();
    if (field.bottom < around.top || field.top > around.bottom) opened.close();
    else opened.place();
  }, { capture: true, passive: true });

  window.Dropdown = { make: dropdown };
})();
