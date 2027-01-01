/* Shows a reply's Markdown. It makes elements and never HTML, so nothing that a
   model writes can run. HTML in a reply shows as the text it is.

   Markdown.show(element, text) can be called again with more of the same text,
   which leaves the blocks that are done as they are. So a reply that is still
   being written does not flicker or lose a selection. */
(function () {
  'use strict';

  var FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^`]*)$/;
  var HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
  var RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
  var QUOTE = /^ {0,3}> ?/;
  var ITEM = /^(\s*)([-*+•]|\d{1,9}[.)])(\s+|$)/;
  var TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
  var MATH = /^\s*(\$\$|\\\[)/;

  function make(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  /* --- Within a line --------------------------------------------------------- */
  /* Math comes first, since its brackets look like escaped characters. Between
     single dollars, it must not start or end with a space or have a letter or
     digit after it, so that "$5 and $10" stays as it is. */
  var INLINE = new RegExp([
    '(\\\\\\([\\s\\S]+?\\\\\\)|\\\\\\[[\\s\\S]+?\\\\\\]|\\$\\$[^$]+\\$\\$|\\$(?=[^\\s$])[^$`\\n]*?[^\\s$`\\\\]\\$(?!\\w))', /* 1 math */
    '\\\\([!-\\/:-@\\[-`{-~])',                                                        /* 2 escaped */
    '(`+)([\\s\\S]*?[^`])\\3(?!`)',                                                    /* 3, 4 code */
    '(!?)\\[((?:\\\\.|[^\\[\\]\\\\]|\\[[^\\[\\]]*\\])*)\\]\\(\\s*<?((?:[^\\s()<>]|\\([^\\s()]*\\))*)>?(?:\\s+(?:"[^"]*"|\'[^\']*\'))?\\s*\\)', /* 5 to 7 link */
    '<?(https?:\\/\\/[^\\s<>]+)>?',                                                    /* 8 address */
    '\\*\\*\\*(?=[^\\s*])([\\s\\S]*?[^\\s*])\\*\\*\\*(?!\\*)',                         /* 9 bold italic */
    '\\*\\*(?=\\S)([\\s\\S]*?\\S)\\*\\*(?!\\*)',                                       /* 10 bold */
    '(?<!\\w)__(?=\\S)([\\s\\S]*?\\S)__(?!\\w)',                                       /* 11 bold */
    '\\*(?=[^\\s*])([\\s\\S]*?[^\\s*])\\*(?!\\*)',                                     /* 12 italic */
    '(?<!\\w)_(?=[^\\s_])([\\s\\S]*?[^\\s_])_(?!\\w)',                                 /* 13 italic */
    '~~(?=\\S)([\\s\\S]*?\\S)~~',                                                      /* 14 struck */
    '(<br\\s*\\/?>)'                                                                   /* 15 */
  ].join('|'), 'g');

  function plain(text, parent) {
    text.split('\n').forEach(function (line, index) {
      if (index) parent.appendChild(document.createElement('br'));
      if (line) parent.appendChild(document.createTextNode(line));
    });
  }

  function link(address, parent) {
    var element = make('a');
    /* Anything else, such as javascript:, stays text. */
    if (/^(https?:|mailto:)/i.test(address)) {
      element.href = address;
      element.target = '_blank';
      element.rel = 'noopener noreferrer';
    }
    parent.appendChild(element);
    return element;
  }

  /* What is between the dollars or brackets. */
  function unwrap(source) { return source.trim().replace(/^(\$\$?|\\[([])([\s\S]*?)(\$\$?|\\[)\]])$/, '$2'); }

  function math(source, parent) {
    var element = Tex.make(unwrap(source), /^(\$\$|\\\[)/.test(source));
    /* One dollar is more often a price or a variable than math that is not known. */
    if (element) parent.appendChild(element);
    else if (/^\$[^$]/.test(source)) plain(source, parent);
    else parent.appendChild(make('code', 'code-inline', source));
  }

  function inline(text, parent) {
    var pattern = new RegExp(INLINE.source, 'g');
    var at = 0;
    var match;

    function wrap(tag, inner) { inline(inner, parent.appendChild(make(tag))); }

    while ((match = pattern.exec(text))) {
      plain(text.slice(at, match.index), parent);
      at = pattern.lastIndex;
      if (match[1]) math(match[1], parent);
      else if (match[2]) plain(match[2], parent);
      else if (match[3]) parent.appendChild(make('code', 'code-inline', match[4].replace(/\n/g, ' ').replace(/^ (.*\S.*) $/, '$1')));
      else if (match[7] !== undefined) {
        /* An image is only linked to. Showing it would tell its server that the
           reply was read. */
        var label = match[6] || match[7];
        if (match[5]) link(match[7], parent).textContent = label;
        else inline(label, link(match[7], parent));
      } else if (match[8]) {
        var address = match[8];
        if (match[0][0] !== '<') {
          /* Punctuation after it, and a bracket that was opened before it. */
          for (;;) {
            var shorter = address.replace(/[.,;:!?'"*_~\]]+$/, '');
            if (/\)$/.test(shorter) && shorter.split(')').length > shorter.split('(').length) shorter = shorter.slice(0, -1);
            if (shorter === address) break;
            address = shorter;
          }
          at = pattern.lastIndex = match.index + address.length;
        }
        link(address, parent).textContent = address;
      } else if (match[9]) inline(match[9], parent.appendChild(make('strong')).appendChild(make('em')));
      else if (match[10] || match[11]) wrap('strong', match[10] || match[11]);
      else if (match[12] || match[13]) wrap('em', match[12] || match[13]);
      else if (match[14]) wrap('s', match[14]);
      else parent.appendChild(document.createElement('br'));
    }
    plain(text.slice(at), parent);
  }

  /* --- Blocks ---------------------------------------------------------------- */
  function indent(line) { return /^\s*/.exec(line)[0].replace(/\t/g, '    ').length; }

  /* Takes up to that many columns off the start of a line. */
  function outdent(line, columns) {
    var spaces = /^\s*/.exec(line)[0];
    var wide = spaces.replace(/\t/g, '    ');
    return wide.slice(Math.min(columns, wide.length)) + line.slice(spaces.length);
  }

  function cells(line) {
    /* A bar in code or after a backslash does not end a cell. */
    var row = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    return (row.match(/(?:\\.|`[^`]*`|[^|])+|(?=\|\|)/g) || []).map(function (cell) {
      return cell.trim().replace(/\\\|/g, '|');
    });
  }

  function isTable(lines, at) {
    return lines[at].indexOf('|') > -1 && at + 1 < lines.length &&
      lines[at + 1].indexOf('|') > -1 && TABLE_RULE.test(lines[at + 1]);
  }

  /* Whether a line ends the paragraph above it. */
  function starts(lines, at) {
    var line = lines[at];
    var item = ITEM.exec(line);
    return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) ||
      MATH.test(line) || isTable(lines, at) ||
      /* "1986. It was a good year" is not a list. */
      (item && item[3] && (!/\d/.test(item[2]) || parseInt(item[2], 10) === 1));
  }

  /* Cuts lines into blocks: the source of each, and a function that makes its
     element. */
  function cut(lines) {
    var blocks = [];
    var at = 0;

    function add(from, render) {
      blocks.push({ source: lines.slice(from, at).join('\n'), render: render });
    }

    while (at < lines.length) {
      var from = at;
      var line = lines[at];
      var match;
      if (!line.trim()) { at++; continue; }

      if ((match = FENCE.exec(line))) {
        at++;
        var code = [];
        while (at < lines.length) {
          var end = lines[at].trim();
          if (end[0] === match[2][0] && end.length >= match[2].length && !end.split(end[0]).join('')) break;
          code.push(outdent(lines[at++], match[1].length));
        }
        at++;
        add(from, codeBlock.bind(null, code.join('\n'), match[3].trim().split(/\s/)[0]));
      } else if ((match = MATH.exec(line))) {
        var close = match[1] === '$$' ? '$$' : '\\]';
        var first = line.trim().slice(2);
        at++;
        if (first.indexOf(close) < 0) while (at < lines.length && lines[at++].indexOf(close) < 0) { /* on to the end */ }
        /* With words after it on the line, it is part of a sentence. */
        if (/\S/.test(first.split(close)[1] || '')) add(from, paragraph.bind(null, lines.slice(from, at)));
        else add(from, mathBlock.bind(null, lines.slice(from, at).join('\n').trim()));
      } else if ((match = HEADING.exec(line))) {
        at++;
        add(from, heading.bind(null, match[1].length, match[2]));
      } else if (RULE.test(line)) {
        at++;
        add(from, function () { return make('hr', 'divider'); });
      } else if (QUOTE.test(line)) {
        var quoted = [];
        while (at < lines.length && QUOTE.test(lines[at])) quoted.push(lines[at++].replace(QUOTE, ''));
        add(from, quote.bind(null, quoted));
      } else if (isTable(lines, at)) {
        at += 2;
        while (at < lines.length && lines[at].trim() && lines[at].indexOf('|') > -1) at++;
        add(from, table.bind(null, lines.slice(from, at)));
      } else if (ITEM.test(line)) {
        at = listEnd(lines, at);
        add(from, list.bind(null, lines.slice(from, at)));
      } else {
        at++;
        while (at < lines.length && lines[at].trim() && !starts(lines, at)) at++;
        add(from, paragraph.bind(null, lines.slice(from, at)));
      }
    }
    return blocks;
  }

  /* Models are loose with how far they indent, so two columns past the marker
     is enough to belong to an item. */
  function belongs(line, base) { return indent(line) >= base + 2; }

  function sameList(line, first) {
    var item = ITEM.exec(line);
    return item && !RULE.test(line) && /\d/.test(item[2]) === /\d/.test(ITEM.exec(first)[2]);
  }

  function listEnd(lines, at) {
    var first = lines[at];
    var base = indent(first);
    for (at++; at < lines.length; at++) {
      var line = lines[at];
      if (!line.trim()) {
        var next = at + 1;
        while (next < lines.length && !lines[next].trim()) next++;
        if (next === lines.length || !(belongs(lines[next], base) || sameList(lines[next], first))) return at;
        at = next - 1;
      } else if (!belongs(line, base) && !sameList(line, first) && (!lines[at - 1].trim() || starts(lines, at))) {
        return at;
      }
    }
    return at;
  }

  function list(lines) {
    var base = indent(lines[0]);
    var marker = ITEM.exec(lines[0])[2];
    var element = make(/\d/.test(marker) ? 'ol' : 'ul');
    if (/\d/.test(marker) && parseInt(marker, 10) !== 1) element.start = parseInt(marker, 10);
    var items = [];
    lines.forEach(function (line) {
      var item = ITEM.exec(line);
      if (item && !belongs(line, base)) {
        /* Code that is indented past the marker keeps the rest of its indent. */
        items.push({ width: base + item[2].length + Math.min(item[3].length || 1, 4), lines: [line.slice(item[0].length)] });
      } else {
        var last = items[items.length - 1];
        last.lines.push(outdent(line, last.width));
      }
    });
    items.forEach(function (item) {
      var entry = element.appendChild(make('li'));
      var task = /^\[([ xX])\]\s+/.exec(item.lines[0]);
      if (task) {
        item.lines[0] = item.lines[0].slice(task[0].length);
        entry.className = 'is-task';
        var box = entry.appendChild(make('input'));
        box.type = 'checkbox';
        box.checked = task[1] !== ' ';
        box.disabled = true;
      }
      cut(item.lines).forEach(function (block) { entry.appendChild(block.render()); });
    });
    return element;
  }

  function paragraph(lines) {
    var element = make('p');
    inline(lines.map(function (line) { return line.trim(); }).join('\n'), element);
    return element;
  }

  /* The page has headings of its own above these. */
  function heading(level, text) {
    var element = make('h' + Math.min(6, level + 2), 'reply-heading-' + Math.min(4, level));
    inline(text, element);
    return element;
  }

  function quote(lines) {
    var element = make('blockquote', 'blockquote');
    cut(lines).forEach(function (block) { element.appendChild(block.render()); });
    return element;
  }

  function mathBlock(source) {
    var typeset = Tex.make(unwrap(source), true);
    if (!typeset) return codeBlock(source, '');
    var element = make('div', 'reply-math');
    element.appendChild(typeset);
    return element;
  }

  function codeBlock(text, language) {
    var element = make('div', 'reply-code');
    var head = element.appendChild(make('div', 'reply-code-head'));
    head.appendChild(make('span', 'text-caption text-muted', language));
    var copy = head.appendChild(make('button', 'button button-icon button-icon-sm'));
    copy.type = 'button';
    copy.title = 'Copy code';
    copy.setAttribute('aria-label', 'Copy code');
    copy.setAttribute('data-copy-code', '');
    copy.appendChild(UI.icon('content_copy', 'icon-sm'));
    element.appendChild(make('pre', 'code-block')).appendChild(make('code', '', text));
    return element;
  }

  function table(lines) {
    var sides = cells(lines[1]).map(function (cell) {
      return (/^:.*-:$/.test(cell) ? 'center' : /:$/.test(cell) ? 'right' : '');
    });
    var count = cells(lines[0]).length;
    var element = make('table', 'table table-dense');

    function row(line, tag) {
      var found = cells(line);
      var result = make('tr');
      for (var index = 0; index < count; index++) {
        var cell = result.appendChild(make(tag));
        if (sides[index]) cell.style.textAlign = sides[index];
        inline(found[index] || '', cell);
      }
      return result;
    }

    element.appendChild(make('thead')).appendChild(row(lines[0], 'th'));
    var body = element.appendChild(make('tbody'));
    lines.slice(2).forEach(function (line) { body.appendChild(row(line, 'td')); });
    var wrap = make('div', 'table-wrap');
    wrap.appendChild(element);
    return wrap;
  }

  /* --- What the page calls ---------------------------------------------------- */
  var shown = new WeakMap();

  window.Markdown = {
    show: function (element, text) {
      var before = shown.get(element) || [];
      var blocks = cut(text.replace(/\r\n?/g, '\n').split('\n'));
      var same = 0;
      while (same < before.length && same < blocks.length && before[same] === blocks[same].source) same++;
      while (element.children.length > same) element.lastElementChild.remove();
      blocks.slice(same).forEach(function (block) { element.appendChild(block.render()); });
      shown.set(element, blocks.map(function (block) { return block.source; }));
    }
  };
})();
