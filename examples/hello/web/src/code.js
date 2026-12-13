// The fold-out code panel: the scene file that made what is on screen (imported as text by Vite's `?raw`), highlighted, with
// its checks from the bake (meta.json) above it. A check's name jumps to its g.assert line.
const CSS = `
#hx-code-btn{position:fixed;left:18px;top:60px;z-index:31;font:inherit;font-size:12px;letter-spacing:.04em;color:#e9ecf1;display:flex;gap:9px;align-items:center;padding:7px 13px;border-radius:99px;background:#05060a8c;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid #ffffff26;cursor:pointer}
#hx-code-btn:hover{background:#ffffff1c}#hx-code-btn b{font-weight:600;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px}
#hx-code-btn .ok{color:#7ee2a8}#hx-code-btn .bad{color:#ff8a7a}#hx-code-btn i{font-style:normal;opacity:.55}
#hx-code{position:fixed;left:18px;top:60px;bottom:24px;z-index:32;width:min(640px,calc(100vw - 420px));display:none;flex-direction:column;background:#0a0c12e6;backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);border:1px solid #ffffff1f;border-radius:12px;box-shadow:0 14px 50px #000a;overflow:hidden}
#hx-code.open{display:flex}
#hx-code header{display:flex;align-items:center;gap:10px;padding:11px 14px;border-bottom:1px solid #ffffff14;font-size:12px}
#hx-code header b{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:600;font-size:12.5px}
#hx-code header span{opacity:.6;flex:1}#hx-code header button{font:inherit;font-size:16px;line-height:1;color:#e9ecf1;background:none;border:0;opacity:.7;cursor:pointer;padding:2px 6px}#hx-code header button:hover{opacity:1}
#hx-code .how{padding:9px 14px 0;font-size:12px;line-height:1.5;opacity:.78}#hx-code .how code{background:#ffffff14;padding:1px 5px;border-radius:4px;font-size:11.5px}
#hx-checks{padding:8px 14px 10px;border-bottom:1px solid #ffffff14;font-size:12px;max-height:34%;overflow:auto}
#hx-checks .c{display:grid;grid-template-columns:14px 1fr;gap:2px 8px;padding:4px 0}
#hx-checks .dot{width:8px;height:8px;border-radius:50%;margin-top:5px;background:#7ee2a8}#hx-checks .bad .dot{background:#ff8a7a}
#hx-checks a{color:#e9ecf1;font-weight:600;text-decoration:none;cursor:pointer}#hx-checks a:hover{text-decoration:underline}
#hx-checks code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;opacity:.75;display:block;white-space:pre-wrap;word-break:break-word}
#hx-checks .v{opacity:.5}
#hx-src{flex:1;overflow:auto;margin:0;padding:10px 0 16px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.55;tab-size:2;color:#d6dae2}
#hx-src .l{display:block;padding:0 14px 0 0;white-space:pre}#hx-src .l:before{content:attr(data-n);display:inline-block;width:3.2em;padding-right:1em;text-align:right;opacity:.28;user-select:none}
#hx-src .l.as{background:#7ee2a80f}#hx-src .l.hit{background:#7ee2a833}
#hx-src .cm{color:#7d8799}#hx-src .st{color:#c3e88d}#hx-src .nu{color:#f9ae7b}#hx-src .kw{color:#c792ea}#hx-src .op{color:#82aaff;font-weight:600}#hx-src .fn{color:#ffcb6b}
@media (max-width:760px){#hx-code{width:calc(100vw - 24px);left:12px;top:52px;bottom:12px}#hx-code-btn{left:12px;top:50px}}
.dx-shot #hx-code,.dx-shot #hx-code-btn{display:none!important}
body.hx-reading #dx-hud{display:none}`;

const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const KW = new Set(['import', 'export', 'from', 'default', 'function', 'return', 'const', 'let', 'var', 'for', 'if', 'else', 'new', 'of', 'in', 'while', 'true', 'false', 'null', 'Math', 'type']);
// one pass over the text: comments, strings, numbers, g.<op>( calls, keywords; everything else as it is
const TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?(?:e[-+]?\d+)?\b)|\b(g)\.([A-Za-z_]\w*)(?=\()|\b([A-Za-z_]\w*)\b/g;
function highlight(src) {
  let out = '', last = 0;
  src.replace(TOKEN, (m, cm, st, nu, g, op, word, at) => {
    out += esc(src.slice(last, at)); last = at + m.length;
    if (cm) out += `<span class="cm">${esc(cm)}</span>`;
    else if (st) out += `<span class="st">${esc(st)}</span>`;
    else if (nu) out += `<span class="nu">${nu}</span>`;
    else if (op) out += `g.<span class="op">${op}</span>`;
    else if (KW.has(word)) out += `<span class="kw">${word}</span>`;
    else if (/^build[A-Z]|^graph$/.test(word)) out += `<span class="fn">${word}</span>`;
    else out += word;
    return m;
  });
  out += esc(src.slice(last));
  // split into lines, keeping spans that run over a line end (block comments, template strings) open on the next
  const lines = [], open = [];
  for (const line of out.split('\n')) {
    let html = open.map(c => `<span class="${c}">`).join('') + line;
    for (const m of line.matchAll(/<span class="(\w+)">|<\/span>/g)) { if (m[1]) open.push(m[1]); else open.pop(); }
    html += '</span>'.repeat(open.length);
    lines.push(html);
  }
  return lines;
}
const fmt = v => (typeof v === 'number' ? (Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(2) : +v.toPrecision(4)) : Array.isArray(v) ? `[${v.map(fmt).join(', ')}]` : v && typeof v === 'object' ? `{ ${Object.entries(v).map(([k, x]) => `${k}: ${fmt(x)}`).join(', ')} }` : String(v));

export function createCodePanel() {
  const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
  const btn = document.createElement('button'); btn.id = 'hx-code-btn'; btn.className = 'dx'; btn.title = 'The scene file that made this, and its checks';
  const panel = document.createElement('section'); panel.id = 'hx-code'; panel.className = 'dx';
  panel.innerHTML = `<header><b></b><span></span><button title="Close (Esc)">&times;</button></header><div class="how"></div><div id="hx-checks"></div><pre id="hx-src"></pre>`;
  document.body.append(btn, panel);
  const $ = s => panel.querySelector(s);
  const setOpen = on => { panel.classList.toggle('open', on); btn.style.display = on ? 'none' : ''; document.body.classList.toggle('hx-reading', on); };
  btn.addEventListener('click', () => setOpen(true));
  $('header button').addEventListener('click', () => setOpen(false));
  addEventListener('keydown', e => { if (e.key === 'Escape') setOpen(false); });

  // show({ file, src, checks, how }): the scene's file name, its source, its checks from the bake, a line on running it
  function show({ file, src, checks = [], how = '' }) {
    const ok = checks.filter(c => c.ok).length, all = checks.length, good = ok === all;
    btn.innerHTML = `<span>&lt;/&gt;</span><b>${esc(file)}</b><i>·</i><span class="${good ? 'ok' : 'bad'}">${all ? `${ok}/${all} checks pass` : 'no checks'}</span>`;
    $('header b').textContent = file;
    $('header span').innerHTML = all ? `${ok} of ${all} checks pass` : 'not baked yet';
    $('.how').innerHTML = how;
    const lines = highlight(src), assertAt = new Map();
    src.split('\n').forEach((l, i) => { const m = /g\.assert\('([^']+)'/.exec(l); if (m) assertAt.set(m[1], i); });
    const pre = $('#hx-src');
    pre.innerHTML = lines.map((h, i) => `<span class="l${[...assertAt.values()].includes(i) ? ' as' : ''}" data-n="${i + 1}">${h || ' '}</span>`).join('');
    $('#hx-checks').innerHTML = checks.map(c => {
      const vals = Object.entries(c.values ?? {}).map(([k, v]) => `${k} = ${fmt(v)}`).join('\n');
      return `<div class="c${c.ok ? '' : ' bad'}"><span class="dot"></span><div><a data-a="${esc(c.name)}">${esc(c.name)}</a>${c.ok ? '' : ' <span style="color:#ff8a7a">failed</span>'}<code>${c.checks.map(x => `${x.ok ? '' : '✗ '}${esc(x.expect)}`).join('\n')}</code>${vals ? `<code class="v">${esc(vals)}</code>` : ''}</div></div>`;
    }).join('') || '<div style="opacity:.6">Bake the example to run its checks: <code>daedala bake</code>.</div>';
    for (const a of $('#hx-checks').querySelectorAll('a')) a.addEventListener('click', () => {
      const i = assertAt.get(a.dataset.a); if (i === undefined) return;
      const el = pre.children[i]; pre.querySelectorAll('.hit').forEach(x => x.classList.remove('hit'));
      el.classList.add('hit'); pre.scrollTo({ top: el.offsetTop - pre.clientHeight / 3, behavior: 'smooth' });
    });
    pre.scrollTop = 0;
  }
  return { show, open: setOpen, element: panel };
}
