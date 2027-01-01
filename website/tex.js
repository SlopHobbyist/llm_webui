/* Turns the math that models write, which is TeX, into MathML that the browser
   typesets. It knows the common part of TeX. For anything else, Tex.make returns
   null and markdown.js shows the source. */
(function () {
  'use strict';

  var NS = 'http://www.w3.org/1998/Math/MathML';

  /* Names that stand for one character. Letters are set as variables, the rest as
     operators. */
  var LETTERS = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ',
    vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', varrho: 'ϱ',
    sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    infty: '∞', partial: '∂', nabla: '∇', ell: 'ℓ', hbar: 'ℏ', emptyset: '∅', varnothing: '∅', Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ'
  };
  var OPERATORS = {
    times: '×', cdot: '⋅', div: '÷', pm: '±', mp: '∓', ast: '∗', star: '⋆', circ: '∘', bullet: '∙', oplus: '⊕', otimes: '⊗',
    le: '≤', leq: '≤', ge: '≥', geq: '≥', lt: '<', gt: '>', ne: '≠', neq: '≠', approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅',
    propto: '∝', ll: '≪', gg: '≫', in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
    cup: '∪', cap: '∩', setminus: '∖', land: '∧', wedge: '∧', lor: '∨', vee: '∨', neg: '¬', lnot: '¬', forall: '∀', exists: '∃',
    to: '→', rightarrow: '→', leftarrow: '←', gets: '←', leftrightarrow: '↔', Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔',
    implies: '⟹', iff: '⟺', longrightarrow: '⟶', mapsto: '↦', uparrow: '↑', downarrow: '↓', perp: '⊥', parallel: '∥', mid: '∣',
    angle: '∠', therefore: '∴', because: '∵', dots: '…', ldots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱', prime: '′',
    langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', vert: '|', lvert: '|', rvert: '|', Vert: '‖', lVert: '‖', rVert: '‖',
    '{': '{', '}': '}', '|': '‖', '%': '%', '$': '$', '#': '#', '&': '&', _: '_'
  };
  /* What is above and below these goes there, and not beside them. */
  var BIG = { sum: '∑', prod: '∏', coprod: '∐', bigcup: '⋃', bigcap: '⋂', int: '∫', iint: '∬', iiint: '∭', oint: '∮' };
  var BESIDE = { int: 1, iint: 1, iiint: 1, oint: 1 };
  var FUNCTIONS = ['log', 'ln', 'lg', 'exp', 'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
    'det', 'dim', 'ker', 'gcd', 'deg', 'arg', 'Pr', 'bmod'];
  var BELOW = ['lim', 'max', 'min', 'sup', 'inf', 'limsup', 'liminf', 'argmax', 'argmin'];
  var SPACES = { ',': 0.17, ':': 0.22, ';': 0.28, ' ': 0.25, '!': 0, quad: 1, qquad: 2 };
  var ACCENTS = { hat: '^', widehat: '^', bar: '¯', overline: '¯', vec: '→', tilde: '~', widetilde: '~', dot: '˙', ddot: '¨' };
  var FONTS = { mathbf: 'bold', boldsymbol: 'bold', bm: 'bold', mathrm: 'normal', mathsf: 'normal', mathit: '', mathbb: 'double', mathcal: '' };
  var DOUBLE = { C: 'ℂ', E: '𝔼', F: '𝔽', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' };
  /* The brackets around each kind of table. */
  var TABLES = { matrix: '', pmatrix: '()', bmatrix: '[]', Bmatrix: '{}', vmatrix: '||', cases: '{', aligned: '', align: '', 'align*': '', gathered: '', split: '', array: '' };

  function node(tag, children, attributes) {
    var element = document.createElementNS(NS, tag);
    if (typeof children === 'string') element.textContent = children;
    else (children || []).forEach(function (child) { element.appendChild(child); });
    Object.keys(attributes || {}).forEach(function (name) { element.setAttribute(name, attributes[name]); });
    return element;
  }
  function row(children) { return children.length === 1 ? children[0] : node('mrow', children); }

  function parse(source, display) {
    var tokens = source.match(/\\[a-zA-Z]+|\\[\s\S]|\d+(?:[.,]\d+)*|\s+|[\s\S]/g) || [];
    var at = 0;

    function skip() { while (at < tokens.length && !tokens[at].trim()) at++; }
    function next() { skip(); return tokens[at]; }
    function expect(token) {
      if (next() !== token) throw new Error('No ' + token);
      at++;
    }

    /* The text of a group, as it is. */
    function raw() {
      expect('{');
      var text = '';
      for (var depth = 1; ; at++) {
        if (at >= tokens.length) throw new Error('No }');
        if (tokens[at] === '{') depth++;
        if (tokens[at] === '}' && !--depth) break;
        text += tokens[at];
      }
      at++;
      return text;
    }

    function rows(ends) {
      var items = [];
      while (next() !== undefined && ends.indexOf(tokens[at]) < 0) {
        var item = scripts(atom());
        if (item) items.push(item);
      }
      return items;
    }

    /* A group in braces, or the one thing that is there without them. */
    function group() {
      if (next() !== '{') return atom();
      at++;
      var items = rows(['}']);
      expect('}');
      return row(items);
    }

    function scripts(base) {
      var sub, sup;
      for (;;) {
        var token = next();
        if (token === '_' && !sub) { at++; sub = group(); }
        else if (token === '^' && !sup) { at++; sup = group(); }
        else if (token === '\'' && !sup) {
          var primes = '';
          while (tokens[at] === '\'') { primes += '′'; at++; }
          sup = node('mo', primes);
        } else break;
      }
      if (!sub && !sup) return base;
      base = base || node('mrow');
      var around = base.around && display;
      if (sub && sup) return node(around ? 'munderover' : 'msubsup', [base, sub, sup]);
      return sub ? node(around ? 'munder' : 'msub', [base, sub]) : node(around ? 'mover' : 'msup', [base, sup]);
    }

    function fence(text) { return node('mo', text, { fence: 'true', stretchy: 'true' }); }

    function delimiter() {
      var token = next();
      at++;
      if (token === '.') return null;
      var name = token[0] === '\\' ? OPERATORS[token.slice(1)] : /[()[\]|/<>]/.test(token) ? token : null;
      if (!name) throw new Error('Not a delimiter');
      return fence(name);
    }

    function table(name) {
      if (!(name in TABLES)) throw new Error('Unknown ' + name);
      if (name === 'array') raw();
      var lines = [[]];
      for (;;) {
        lines[lines.length - 1].push(node('mtd', rows(['&', '\\\\', '\\end'])));
        var token = next();
        at++;
        if (token === '\\\\') lines.push([]);
        else if (token === '\\end') break;
        else if (token !== '&') throw new Error('No end');
      }
      if (raw() !== name) throw new Error('Wrong end');
      /* A line break at the end does not start a line. */
      var last = lines[lines.length - 1];
      if (lines.length > 1 && last.length === 1 && !last[0].childNodes.length) lines.pop();
      var body = node('mtable', lines.map(function (cells) { return node('mtr', cells); }),
        /^(cases|align|split)/.test(name) ? { class: 'tex-left' } : {});
      var marks = TABLES[name];
      return node('mrow', [].concat(marks[0] ? fence(marks[0]) : [], body, marks[1] ? fence(marks[1]) : []));
    }

    function atom() {
      var token = next();
      if (token === undefined || token === '}' || token === '&') throw new Error('Something is missing');
      if (token === '^' || token === '_') return null;
      if (token === '{') return group();
      at++;
      if (/^\d/.test(token)) return node('mn', token);
      /* Only \left and \right make brackets grow. */
      if (/[()[\]]/.test(token)) return node('mo', token, { stretchy: 'false', form: /[([]/.test(token) ? 'prefix' : 'postfix' });
      if (token[0] !== '\\') return /\p{L}/u.test(token) ? node('mi', token) : node('mo', token === '-' ? '−' : token === '*' ? '∗' : token);

      var name = token.slice(1);
      if (has(LETTERS, name)) return node('mi', LETTERS[name]);
      if (has(OPERATORS, name)) return node('mo', OPERATORS[name]);
      if (has(SPACES, name)) return node('mspace', [], { width: SPACES[name] + 'em' });
      if (has(BIG, name)) {
        var big = node('mo', BIG[name], { largeop: String(Boolean(display)) });
        big.around = !BESIDE[name];
        return big;
      }
      if (FUNCTIONS.indexOf(name) > -1 || BELOW.indexOf(name) > -1) {
        var word = node('mi', name);
        word.around = BELOW.indexOf(name) > -1;
        /* A space after the name, unless a bracket follows. */
        var after = next();
        return after && /^[\w\\{]/.test(after) && after !== '\\left' && after !== '_' ? node('mrow', [word, node('mspace', [], { width: '0.17em' })]) : word;
      }
      if (has(ACCENTS, name)) return node('mover', [group(), node('mo', ACCENTS[name], { stretchy: String(/^(over|wide)/.test(name)) })], { accent: 'true' });
      if (has(FONTS, name)) {
        if (name === 'mathbb') return node('mi', raw().replace(/[A-Z]/g, function (letter) { return DOUBLE[letter] || letter; }), { mathvariant: 'normal' });
        if (name === 'mathrm') return node('mtext', raw());
        var styled = node('mrow', [group()]);
        if (FONTS[name] === 'bold') styled.style.fontWeight = 'bold';
        return styled;
      }
      switch (name) {
        case 'frac': case 'dfrac': case 'tfrac': return node('mfrac', [group(), group()]);
        case 'binom': return node('mrow', [fence('('), node('mfrac', [group(), group()], { linethickness: '0' }), fence(')')]);
        case 'sqrt':
          if (next() !== '[') return node('msqrt', [group()]);
          at++;
          var degree = row(rows([']']));
          expect(']');
          return node('mroot', [group(), degree]);
        case 'text': case 'textbf': case 'textit': case 'textrm': case 'mbox': case 'operatorname': return node('mtext', raw().replace(/^ | $/g, '\u00a0'));
        case 'boxed': return node('mrow', [group()], { class: 'tex-boxed' });
        case 'displaystyle': case 'textstyle': case 'limits': case 'nolimits': return null;
        case 'big': case 'Big': case 'bigg': case 'Bigg': case 'bigl': case 'bigr': case 'Bigl': case 'Bigr': return delimiter();
        case 'left':
          var open = delimiter();
          var inner = rows(['\\right']);
          expect('\\right');
          return node('mrow', [].concat(open || [], inner, delimiter() || []));
        case 'begin': return table(raw());
        case 'pmod': return node('mrow', [node('mspace', [], { width: '0.5em' }), node('mtext', '(mod\u00a0'), group(), node('mo', ')')]);
      }
      throw new Error('Unknown ' + token);
    }

    var items = rows([]);
    if (!items.length) throw new Error('Nothing there');
    return items;
  }

  function has(object, name) { return Object.prototype.hasOwnProperty.call(object, name); }

  window.Tex = {
    /* A <math> element, or null. "display" is for math on a line of its own. */
    make: function (source, display) {
      try {
        var math = node('math', [node('mrow', parse(source.trim(), display))], display ? { display: 'block' } : {});
        math.setAttribute('title', source.trim());
        return math;
      } catch (e) {
        return null;
      }
    }
  };
})();
