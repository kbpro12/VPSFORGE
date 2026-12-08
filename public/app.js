(() => {
'use strict';
const $ = (s, e = document) => e.querySelector(s), $$ = (s, e = document) => [...e.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const bytes = n => { n = +n || 0; const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return (i ? n.toFixed(1) : n) + ' ' + u[i]; };
const dur = s => { s = Math.floor(s); const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return (d ? d + 'd ' : '') + (h || d ? h + 'h ' : '') + m + 'm'; };
const when = t => new Date(t).toLocaleString();
const strip = t => t.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r(?!\n)/g, '\n');
const proto = location.protocol === 'https:' ? 'wss' : 'ws';

async function api(p, o = {}) {
  const fd = o.body instanceof FormData;
  const r = await fetch('/api' + p, { method: o.method || 'GET', headers: { 'x-vf': '1', ...(o.body && !fd ? { 'content-type': 'application/json' } : {}) }, body: o.body ? (fd ? o.body : JSON.stringify(o.body)) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && p !== '/login') { location.reload(); throw new Error('login needed'); }
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
function toast(m, bad) { const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = m; $('#toasts').append(t); setTimeout(() => t.remove(), 3800); }
function modal(html, cls = '') { const m = document.createElement('div'); m.className = 'modal'; m.innerHTML = `<div class="mbox ${cls}">${html}</div>`; m.addEventListener('mousedown', e => { if (e.target === m) m.remove(); }); document.body.append(m); return m; }
function ask(title, fields, okText = 'OK') {
  return new Promise(res => {
    const m = modal(`<h3>${esc(title)}</h3>${fields.map(f => `<label>${esc(f.label)}${f.area ? `<textarea name="${f.k}" rows="4">${esc(f.v || '')}</textarea>` : `<input name="${f.k}" type="${f.type || 'text'}" ${f.type === 'password' ? 'data-pw' : ''} value="${esc(f.v ?? '')}" placeholder="${esc(f.ph || '')}">`}</label>`).join('')}${fields.some(f => f.type === 'password') ? '<label class="chk"><input type="checkbox" data-show> Show password</label>' : ''}<div class="row"><button class="btn" data-x="c">Cancel</button><button class="btn pri" data-x="o">${esc(okText)}</button></div>`);
    const fin = v => { m.remove(); res(v); };
    m.onclick = e => { const x = e.target.dataset.x; if (x === 'c') fin(null); if (x === 'o') fin(Object.fromEntries($$('input,textarea', m).map(i => [i.name, i.value]))); };
    m.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') $('[data-x=o]', m).click(); if (e.key === 'Escape') fin(null); });
    const f = $('input,textarea', m); f && f.focus();
  });
}
const sure = msg => ask(msg, [], 'Yes').then(v => !!v);
const showLog = (title, text) => modal(`<h3>${esc(title)}</h3><pre class="log">${esc(strip(text || '(empty)'))}</pre><div class="row"><button class="btn" onclick="this.closest('.modal').remove()">Close</button></div>`, 'big');
const bar = (v, max, warn = 90) => { const p = max ? Math.min(100, v / max * 100) : 0; return `<div class="bar ${p >= warn ? 'hot' : ''}"><i style="width:${p.toFixed(1)}%"></i></div>`; };

let me, H = {}, cleanup = [];
const PG = {};
const PAGES = [
  { id: 'dash', t: 'Dashboard', i: '▣', all: 1 }, { id: 'files', t: 'Files', i: '🗂', all: 1 }, { id: 'term', t: 'Terminal', i: '>_', all: 1 },
  { id: 'slices', t: 'Slices', i: '🍰' }, { id: 'procs', t: 'Processes', i: '⚙', all: 1 }, { id: 'svc', t: 'Services', i: '🛠' }, { id: 'docker', t: 'Docker', i: '🐳' },
  { id: 'net', t: 'Network', i: '🌐' }, { id: 'apps', t: 'App Store', i: '🛒' }, { id: 'cron', t: 'Cron', i: '⏰' }, { id: 'backup', t: 'Backups', i: '💾' },
  { id: 'shares', t: 'Share Links', i: '🔗', all: 1 }, { id: 'settings', t: 'Settings', i: '⚡', all: 1 }
];

// ---------- theme ----------
const THEMES = ['neon', 'matrix', 'light'];
const setTheme = t => { document.documentElement.dataset.theme = t; localStorage.setItem('vf-theme', t); };
const nextTheme = () => setTheme(THEMES[(THEMES.indexOf(document.documentElement.dataset.theme) + 1) % THEMES.length]);
setTheme(localStorage.getItem('vf-theme') || 'neon');

// ---------- login ----------
function rain(cv) {
  const x = cv.getContext('2d'); let w, h, drops;
  const rs = () => { w = cv.width = innerWidth; h = cv.height = innerHeight; drops = Array.from({ length: Math.ceil(w / 16) }, () => Math.random() * h / 16); }; rs(); addEventListener('resize', rs);
  const ch = '01アイウエオカキクケコ#$%&<>/'; const id = setInterval(() => {
    if (!cv.isConnected) return clearInterval(id);
    x.fillStyle = 'rgba(5,7,13,.12)'; x.fillRect(0, 0, w, h); x.fillStyle = '#22ffaa'; x.font = '14px monospace';
    drops.forEach((d, i) => { x.fillText(ch[Math.random() * ch.length | 0], i * 16, d * 16); drops[i] = d * 16 > h && Math.random() > .97 ? 0 : d + 1; });
  }, 50);
}
function loginView() {
  $('#root').innerHTML = `<div class="login"><canvas></canvas><div class="card"><div class="logo">⚡ VPSForge</div><label>Username<input id="u" autocomplete="username" autofocus></label><label>Password<input id="p" type="password" data-pw autocomplete="current-password"></label><label class="chk"><input type="checkbox" data-show> Show password</label><div class="row" style="margin-top:14px"><button class="btn pri" id="go" style="flex:1">Login</button></div><div id="err" class="mut" style="margin-top:10px;color:var(--bad)"></div></div></div>`;
  rain($('canvas'));
  const go = async () => { try { await api('/login', { method: 'POST', body: { username: $('#u').value, password: $('#p').value } }); boot(); } catch (e) { $('#err').textContent = e.message; } };
  $('#go').onclick = go; for (const id of ['#u', '#p']) $(id).addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  setTimeout(() => $('#u').focus(), 50);
}
const logout = async () => { await api('/logout', { method: 'POST' }); location.reload(); };

// ---------- shell ----------
function appView() {
  const nav = PAGES.filter(p => me.role === 'admin' || p.all);
  $('#root').innerHTML = `<div class="app"><nav class="side"><div class="logo">⚡ VPSForge</div>${nav.map(p => `<a data-p="${p.id}" href="#${p.id}"><span>${p.i}</span>${p.t}</a>`).join('')}</nav><div class="content"><div class="top"><b>${esc(me.host)}</b><span class="pill">${esc(me.role)}</span><span class="sp"></span><button class="btn sm" id="pal"><kbd>Ctrl</kbd>+<kbd>K</kbd></button><button class="btn sm" id="th">🎨 Theme</button><span class="mut">${esc(me.username)}</span><button class="btn sm" id="lo">Logout</button></div><div class="main" id="main"></div></div></div>`;
  $('#th').onclick = nextTheme; $('#lo').onclick = logout; $('#pal').onclick = palette;
  route();
}
async function route() {
  cleanup.forEach(f => { try { f(); } catch {} }); cleanup = []; H = {};
  const p = PAGES.find(x => x.id === location.hash.slice(1) && (me.role === 'admin' || x.all)) || PAGES[0];
  $$('.side a').forEach(a => a.classList.toggle('on', a.dataset.p === p.id));
  const el = $('#main'); el.innerHTML = '<div class="mut">loading…</div>';
  try { await PG[p.id](el); } catch (e) { el.innerHTML = `<div class="card">⚠ ${esc(e.message)}</div>`; }
}
addEventListener('hashchange', () => me && route());
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-a]'); if (!el || !H[el.dataset.a]) return;
  try { await H[el.dataset.a](el.dataset, el, e); } catch (er) { toast(er.message, true); }
});
document.addEventListener('change', e => { if (!e.target.matches('[data-show]')) return; const box = e.target.closest('.modal,.card'); $$('input[data-pw]', box).forEach(i => { i.type = e.target.checked ? 'text' : 'password'; }); });
document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && me) { e.preventDefault(); palette(); } });

function palette() {
  const items = [...PAGES.filter(p => me.role === 'admin' || p.all).map(p => ({ t: `Go to ${p.t}`, f: () => location.hash = p.id })), { t: 'Switch theme', f: nextTheme }, { t: 'Logout', f: logout }];
  const m = modal(`<input id="q" placeholder="Type a command…"><div id="l"></div>`, 'pal'); let sel = 0, list = items;
  const draw = () => { $('#l', m).innerHTML = list.map((x, i) => `<div class="it ${i === sel ? 'on' : ''}" data-i="${i}">${esc(x.t)}</div>`).join(''); };
  const run = i => { m.remove(); list[i] && list[i].f(); };
  const q = $('#q', m); q.focus(); draw();
  q.oninput = () => { list = items.filter(x => x.t.toLowerCase().includes(q.value.toLowerCase())); sel = 0; draw(); };
  q.onkeydown = e => { if (e.key === 'ArrowDown') sel = Math.min(sel + 1, list.length - 1); else if (e.key === 'ArrowUp') sel = Math.max(sel - 1, 0); else if (e.key === 'Enter') return run(sel); else if (e.key === 'Escape') return m.remove(); else return; e.preventDefault(); draw(); };
  $('#l', m).onclick = e => { const i = e.target.dataset.i; if (i !== undefined) run(+i); };
}

// ---------- charts ----------
function line(cv, series, max) {
  const bh = +cv.dataset.h || 60; cv.style.height = bh + 'px';
  const w = cv.width = Math.max(1, cv.clientWidth * devicePixelRatio), h = cv.height = bh * devicePixelRatio, x = cv.getContext('2d');
  x.clearRect(0, 0, w, h); const cs = getComputedStyle(document.documentElement);
  series.forEach(([data, col]) => {
    if (data.length < 2) return; const m = max || Math.max(1, ...data) * 1.15, st = w / 59;
    const path = () => { x.beginPath(); data.forEach((v, i) => { const px = w - (data.length - 1 - i) * st, py = h - 3 - v / m * (h - 6); i ? x.lineTo(px, py) : x.moveTo(px, py); }); };
    path(); x.strokeStyle = cs.getPropertyValue(col).trim(); x.lineWidth = 2 * devicePixelRatio; x.stroke();
    x.lineTo(w, h); x.lineTo(w - (data.length - 1) * st, h); x.globalAlpha = .12; x.fillStyle = x.strokeStyle; x.fill(); x.globalAlpha = 1;
  });
}

// ---------- dashboard ----------
PG.dash = async el => {
  if (me.role !== 'admin') {
    const u = await api('/me/usage'), L = u.limits || {};
    el.innerHTML = `<h1>My Slice</h1><div class="grid4"><div class="card"><div class="lbl">Disk</div><div class="big">${bytes(u.disk)}</div>${bar(u.disk, L.disk * 1048576)}<div class="mut">limit ${L.disk ? bytes(L.disk * 1048576) : 'none'}</div></div><div class="card"><div class="lbl">CPU limit</div><div class="big">${L.cpu ? L.cpu + '%' : '∞'}</div><div class="mut">100% = 1 core</div></div><div class="card"><div class="lbl">RAM limit</div><div class="big">${L.mem ? L.mem + ' MB' : '∞'}</div></div><div class="card"><div class="lbl">Processes</div><div class="big">${u.procs}</div></div></div><div class="card" style="margin-top:14px">Linux user: <code>${esc(u.linux)}</code>. Use <b>Terminal</b> and <b>Files</b> in the menu. You can also SSH in if the admin gave you the VPS address.</div>`;
    return;
  }
  const info = await api('/sysinfo');
  el.innerHTML = `<h1>Dashboard</h1><div class="grid4">
  <div class="card"><div class="lbl">CPU · ${info.cores} cores</div><div class="big" id="vc">–</div><canvas id="cc" data-h="50"></canvas></div>
  <div class="card"><div class="lbl">Memory</div><div class="big" id="vm">–</div><canvas id="cm" data-h="50"></canvas></div>
  <div class="card"><div class="lbl">Disk /</div><div class="big" id="vd">–</div><div id="bd"></div><div class="mut" id="vd2"></div></div>
  <div class="card"><div class="lbl">Load · Uptime</div><div class="big" id="vl">–</div><div class="mut" id="vu"></div></div></div>
  <div class="grid2"><div class="card"><div class="lbl">Network</div><canvas id="cn" data-h="110"></canvas><div class="mono" id="vn"></div></div>
  <div class="card"><div class="lbl">System</div><table class="mono"><tr><td>Host</td><td>${esc(info.host)}</td></tr><tr><td>OS</td><td>${esc(info.os)}</td></tr><tr><td>Kernel</td><td>${esc(info.kernel)}</td></tr><tr><td>CPU</td><td>${esc(info.cpu)}</td></tr><tr><td>RAM</td><td>${bytes(info.mem)}</td></tr><tr><td>Node</td><td>${esc(info.node)}</td></tr><tr><td>systemd</td><td>${info.systemd ? 'yes' : 'no (limits weaker)'}</td></tr><tr><td>Tools</td><td>${Object.entries(info.features).map(([k, v]) => `<span class="pill ${v ? 'ok' : 'bad'}">${k}</span>`).join(' ')}</td></tr></table></div></div>`;
  const hs = { cpu: [], mem: [], rx: [], tx: [] }, push = (a, v) => { a.push(v); if (a.length > 60) a.shift(); };
  const ws = new WebSocket(`${proto}://${location.host}/ws/stats`); cleanup.push(() => ws.close());
  ws.onmessage = e => {
    if (!$('#vc')) return;
    const s = JSON.parse(e.data); push(hs.cpu, s.cpu); push(hs.mem, s.mem.pct); push(hs.rx, s.net.rx); push(hs.tx, s.net.tx);
    $('#vc').textContent = s.cpu + '%'; $('#vm').textContent = s.mem.pct + '%'; $('#vd').textContent = s.disk.pct + '%';
    $('#bd').innerHTML = bar(s.disk.used, s.disk.size); $('#vd2').textContent = `${bytes(s.disk.used)} / ${bytes(s.disk.size)}`;
    $('#vl').textContent = s.load.join(' '); $('#vu').textContent = 'up ' + dur(s.up);
    $('#vn').textContent = `↓ ${bytes(s.net.rx)}/s   ↑ ${bytes(s.net.tx)}/s   RAM ${bytes(s.mem.used)} / ${bytes(s.mem.total)}`;
    line($('#cc'), [[hs.cpu, '--ac']], 100); line($('#cm'), [[hs.mem, '--ac2']], 100); line($('#cn'), [[hs.rx, '--ok'], [hs.tx, '--ac2']]);
  };
};

// ---------- files ----------
PG.files = async el => {
  let cur = sessionStorage.getItem('vf-path') || '/', items = [];
  el.innerHTML = `<h1>Files</h1><div class="card" id="fm"><div class="row wrap"><div id="cr" class="crumbs"></div><span class="sp"></span><button class="btn" data-a="up">⬆ Upload</button><button class="btn" data-a="mkdir">+ Folder</button><button class="btn" data-a="mkfile">+ File</button><button class="btn" data-a="reload">⟳</button><input type="file" id="upl" multiple hidden></div><div class="tbl" id="ls"></div><div class="mut" style="margin-top:8px">Tip: drag &amp; drop files here to upload.</div></div>`;
  const join = n => (cur === '/' ? '' : cur) + '/' + n;
  async function load(p) {
    try { const r = await api('/fs/list?path=' + encodeURIComponent(p)); cur = r.path; items = r.items; sessionStorage.setItem('vf-path', cur); }
    catch (e) { toast(e.message, true); if (p !== '/') return load('/'); return; }
    const parts = cur.split('/').filter(Boolean); let acc = '';
    $('#cr').innerHTML = `<a data-a="go" data-p="/">⌂</a>` + parts.map(x => { acc += '/' + x; return `/<a data-a="go" data-p="${esc(acc)}">${esc(x)}</a>`; }).join('');
    $('#ls').innerHTML = `<table><tr><th>Name</th><th>Size</th><th>Modified</th><th>Mode</th><th></th></tr>${cur !== '/' ? '<tr><td class="fn" data-a="go" data-p="' + esc(cur.split('/').slice(0, -1).join('/') || '/') + '">📁 ..</td><td></td><td></td><td></td><td></td></tr>' : ''}${items.map((f, i) => `<tr><td class="fn" data-a="open" data-i="${i}">${f.dir ? '📁' : f.link ? '🔗' : '📄'} ${esc(f.name)}</td><td>${f.dir ? '' : bytes(f.size)}</td><td>${when(f.mtime)}</td><td class="mono">${f.mode}</td><td class="r">${!f.dir && f.size < 2097152 ? `<button class="btn sm" data-a="edit" data-i="${i}">Edit</button> ` : ''}<button class="btn sm" data-a="dl" data-i="${i}">${f.dir ? '.tgz' : '⬇'}</button> <button class="btn sm" data-a="shr" data-i="${i}">Share</button> <button class="btn sm" data-a="ren" data-i="${i}">Rename</button> <button class="btn sm bad" data-a="del" data-i="${i}">✕</button></td></tr>`).join('')}</table>`;
  }
  const F = d => items[+d.i];
  H.go = d => load(d.p); H.reload = () => load(cur);
  H.open = d => F(d).dir ? load(join(F(d).name)) : (F(d).size < 2097152 ? H.edit(d) : H.dl(d));
  H.dl = d => { location.href = '/api/fs/download?path=' + encodeURIComponent(join(F(d).name)); };
  H.up = () => $('#upl').click();
  H.mkdir = async () => { const v = await ask('New folder', [{ k: 'n', label: 'Name' }]); if (v && v.n) { await api('/fs/mkdir', { method: 'POST', body: { path: join(v.n) } }); load(cur); } };
  H.mkfile = async () => { const v = await ask('New file', [{ k: 'n', label: 'Name' }]); if (v && v.n) { await api('/fs/write', { method: 'POST', body: { path: join(v.n), content: '' } }); load(cur); } };
  H.ren = async d => { const v = await ask('Rename', [{ k: 'n', label: 'New name', v: F(d).name }]); if (v && v.n) { await api('/fs/rename', { method: 'POST', body: { path: join(F(d).name), to: v.n } }); load(cur); } };
  H.del = async d => { if (await sure(`Delete ${F(d).name}?`)) { await api('/fs/delete', { method: 'POST', body: { path: join(F(d).name) } }); load(cur); } };
  H.shr = async d => {
    const v = await ask('Share link', [{ k: 'm', label: 'Valid for (minutes)', v: '60' }]); if (!v) return;
    const r = await api('/share', { method: 'POST', body: { path: join(F(d).name), minutes: +v.m } }); const url = location.origin + '/s/' + r.id;
    const m = modal(`<h3>Public link</h3><input readonly value="${esc(url)}" id="su"><p class="mut">Anyone with this link can download until it expires.</p><div class="row"><button class="btn pri" id="cp">Copy</button><button class="btn" onclick="this.closest('.modal').remove()">Close</button></div>`);
    $('#su', m).select(); $('#cp', m).onclick = () => { navigator.clipboard && navigator.clipboard.writeText(url); toast('copied'); };
  };
  H.edit = async d => {
    const f = F(d), path = join(f.name), r = await api('/fs/read?path=' + encodeURIComponent(path));
    const m = modal(`<h3>${esc(path)}</h3><textarea id="ed" rows="26" spellcheck="false">${esc(r.content)}</textarea><div class="row"><span class="mut">Ctrl+S saves</span><span class="sp"></span><button class="btn" id="ec">Close</button><button class="btn pri" id="es">Save</button></div>`, 'big');
    const save = async () => { try { await api('/fs/write', { method: 'POST', body: { path, content: $('#ed', m).value } }); toast('saved'); } catch (e) { toast(e.message, true); } };
    $('#es', m).onclick = save; $('#ec', m).onclick = () => { m.remove(); load(cur); };
    $('#ed', m).onkeydown = e => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); } };
  };
  async function upload(files) {
    if (!files.length) return; const fd = new FormData(); [...files].forEach(f => fd.append('files', f)); toast(`uploading ${files.length} file(s)…`);
    try { await api('/fs/upload?path=' + encodeURIComponent(cur), { method: 'POST', body: fd }); toast('upload done'); load(cur); } catch (e) { toast(e.message, true); }
  }
  $('#upl').onchange = e => { upload(e.target.files); e.target.value = ''; };
  const fm = $('#fm'); fm.ondragover = e => { e.preventDefault(); fm.classList.add('drop'); }; fm.ondragleave = () => fm.classList.remove('drop');
  fm.ondrop = e => { e.preventDefault(); fm.classList.remove('drop'); upload(e.dataTransfer.files); };
  await load(cur);
};

// ---------- terminal ----------
PG.term = async el => {
  el.innerHTML = `<h1>Terminal</h1><div class="card" style="padding:8px;background:#05070d"><div id="xt" style="height:68vh"></div></div>`;
  if (!window.Terminal) { el.innerHTML += '<div class="card">xterm could not load (CDN blocked?).</div>'; return; }
  const t = new Terminal({ cursorBlink: true, fontSize: 14, fontFamily: 'ui-monospace,Menlo,Consolas,monospace', theme: { background: '#05070d' } }), fit = new FitAddon.FitAddon();
  t.loadAddon(fit); t.open($('#xt')); fit.fit();
  const ws = new WebSocket(`${proto}://${location.host}/ws/term`), sz = () => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'r', c: t.cols, r: t.rows }));
  ws.onopen = sz; ws.onmessage = e => t.write(e.data); ws.onclose = () => t.write('\r\n\x1b[31m[disconnected - reload page to reconnect]\x1b[0m\r\n');
  t.onData(d => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'i', d })));
  const rs = () => { fit.fit(); sz(); }; addEventListener('resize', rs);
  cleanup.push(() => { removeEventListener('resize', rs); ws.close(); t.dispose(); }); t.focus();
};

// ---------- slices ----------
PG.slices = async el => {
  const [list, ts] = await Promise.all([api('/tenants'), api('/tailscale').catch(() => ({}))]); const ip = (ts.ips || [])[0] || '<vps-ip>';
  el.innerHTML = `<h1>Slices <span class="mut" style="font-size:13px">give people a part of your VPS</span></h1><div class="card"><div class="row"><button class="btn pri" data-a="new">+ New slice</button><span class="mut">Each slice = own Linux user + own folder + CPU / RAM / disk limits + panel login + terminal.</span></div></div><div class="card tbl"><table><tr><th>User</th><th>Linux</th><th>Disk</th><th>CPU</th><th>RAM</th><th>Procs</th><th>State</th><th></th></tr>${list.map(u => `<tr><td><b>${esc(u.username)}</b></td><td class="mono">${esc(u.linux)}<div class="mut">ssh ${esc(u.linux)}@${esc(ip)}</div></td><td style="min-width:140px">${bytes(u.disk)} / ${u.limits.disk ? bytes(u.limits.disk * 1048576) : '∞'}${bar(u.disk, u.limits.disk * 1048576)}</td><td>${u.limits.cpu ? u.limits.cpu + '%' : '∞'}</td><td>${u.limits.mem ? u.limits.mem + ' MB' : '∞'}</td><td>${u.procs}</td><td><span class="pill ${u.disabled ? 'bad' : 'ok'}">${u.disabled ? 'off' : 'on'}</span></td><td class="r"><button class="btn sm" data-a="edit" data-id="${u.id}">Edit</button> <button class="btn sm" data-a="tog" data-id="${u.id}" data-d="${u.disabled ? 0 : 1}">${u.disabled ? 'Enable' : 'Disable'}</button> <button class="btn sm bad" data-a="del" data-id="${u.id}">Delete</button></td></tr>`).join('') || '<tr><td colspan="8" class="mut">No slices yet.</td></tr>'}</table></div>`;
  const U = id => list.find(x => x.id === id);
  H.new = async () => {
    const v = await ask('New slice', [{ k: 'username', label: 'Username (a-z 0-9 _ -)' }, { k: 'password', label: 'Password (8+)', type: 'password' }, { k: 'cpu', label: 'CPU limit % (100 = 1 core, 0 = none)', v: '100' }, { k: 'mem', label: 'RAM limit MB (0 = none)', v: '512' }, { k: 'disk', label: 'Disk limit MB (0 = none)', v: '5120' }, { k: 'sshKey', label: 'SSH public key (optional)', area: 1 }], 'Create');
    if (v) { await api('/tenants', { method: 'POST', body: v }); toast('slice created'); route(); }
  };
  H.edit = async d => {
    const u = U(d.id), v = await ask('Edit ' + u.username, [{ k: 'cpu', label: 'CPU %', v: u.limits.cpu }, { k: 'mem', label: 'RAM MB', v: u.limits.mem }, { k: 'disk', label: 'Disk MB', v: u.limits.disk }, { k: 'password', label: 'New password (blank = keep)', type: 'password' }], 'Save');
    if (v) { if (!v.password) delete v.password; await api('/tenants/' + u.id, { method: 'PATCH', body: v }); toast('saved'); route(); }
  };
  H.tog = async d => { await api('/tenants/' + d.id, { method: 'PATCH', body: { disabled: d.d === '1' } }); route(); };
  H.del = async d => { if (await sure('Delete slice ' + U(d.id).username + ' and ALL its files?')) { await api('/tenants/' + d.id, { method: 'DELETE' }); route(); } };
};

// ---------- processes ----------
PG.procs = async el => {
  el.innerHTML = `<h1>Processes</h1><div class="card"><div class="row"><input id="f" placeholder="filter…"><button class="btn" data-a="r">⟳</button></div></div><div class="card tbl" id="t"></div>`;
  let rows = [];
  const draw = () => { const q = $('#f').value.toLowerCase(); $('#t').innerHTML = `<table><tr><th>PID</th><th>User</th><th>CPU%</th><th>MEM%</th><th>Time</th><th>Command</th><th></th></tr>${rows.filter(r => !q || (r.cmd + r.user + r.pid).toLowerCase().includes(q)).map(r => `<tr><td>${r.pid}</td><td>${esc(r.user)}</td><td>${r.cpu}</td><td>${r.mem}</td><td>${esc(r.time)}</td><td class="mono clip" title="${esc(r.cmd)}">${esc(r.cmd)}</td><td class="r"><button class="btn sm" data-a="k" data-pid="${r.pid}" data-s="TERM">Stop</button> <button class="btn sm bad" data-a="k" data-pid="${r.pid}" data-s="KILL">Kill</button></td></tr>`).join('')}</table>`; };
  const load = async () => { rows = await api('/processes'); draw(); };
  H.r = load; H.k = async d => { if (await sure(`Send ${d.s} to PID ${d.pid}?`)) { await api('/processes/kill', { method: 'POST', body: { pid: +d.pid, signal: d.s } }); load(); } };
  $('#f').oninput = draw; await load(); const id = setInterval(() => { if (!document.querySelector('.modal')) load().catch(() => {}); }, 5000); cleanup.push(() => clearInterval(id));
};

// ---------- services ----------
PG.svc = async el => {
  const r = await api('/services'); if (r.error) { el.innerHTML = `<h1>Services</h1><div class="card">${esc(r.error)}</div>`; return; }
  el.innerHTML = `<h1>Services</h1><div class="card"><input id="f" placeholder="filter services…"></div><div class="card tbl" id="t"></div>`;
  const draw = () => { const q = $('#f').value.toLowerCase(); $('#t').innerHTML = `<table><tr><th>Unit</th><th>State</th><th>Description</th><th></th></tr>${r.items.filter(x => x.name.toLowerCase().includes(q)).map(x => `<tr><td class="mono">${esc(x.name)}</td><td><span class="pill ${x.active === 'active' ? 'ok' : x.active === 'failed' ? 'bad' : ''}">${esc(x.active)}/${esc(x.sub)}</span></td><td class="mut">${esc(x.desc)}</td><td class="r">${['start', 'stop', 'restart', 'enable', 'disable'].map(a => `<button class="btn sm" data-a="do" data-n="${esc(x.name)}" data-x="${a}">${a}</button>`).join(' ')} <button class="btn sm" data-a="log" data-n="${esc(x.name)}">logs</button></td></tr>`).join('')}</table>`; };
  $('#f').oninput = draw; draw();
  H.do = async d => { await api(`/services/${encodeURIComponent(d.n)}/${d.x}`, { method: 'POST', body: {} }); toast(d.x + ' ok'); route(); };
  H.log = async d => { const j = await api(`/services/${encodeURIComponent(d.n)}/logs`); showLog(d.n, j.out || j.error); };
};

// ---------- docker ----------
PG.docker = async el => {
  const r = await api('/docker');
  el.innerHTML = `<h1>Docker</h1>${r.error ? `<div class="card">${esc(r.error)}<br>Install Docker from the App Store.</div>` : `<div class="card tbl"><table><tr><th>Name</th><th>Image</th><th>State</th><th>Ports</th><th></th></tr>${r.items.map(c => `<tr><td><b>${esc(c.name)}</b></td><td class="mono">${esc(c.image)}</td><td><span class="pill ${c.state === 'running' ? 'ok' : ''}">${esc(c.status)}</span></td><td class="mono">${esc(c.ports)}</td><td class="r">${['start', 'stop', 'restart'].map(a => `<button class="btn sm" data-a="do" data-id="${esc(c.id)}" data-x="${a}">${a}</button>`).join(' ')} <button class="btn sm" data-a="log" data-id="${esc(c.id)}" data-n="${esc(c.name)}">logs</button> <button class="btn sm bad" data-a="rm" data-id="${esc(c.id)}">rm</button></td></tr>`).join('') || '<tr><td colspan="5" class="mut">No containers.</td></tr>'}</table></div>`}`;
  H.do = async d => { await api(`/docker/${d.id}/${d.x}`, { method: 'POST', body: {} }); route(); };
  H.rm = async d => { if (await sure('Remove container?')) { await api(`/docker/${d.id}/rm`, { method: 'POST', body: {} }); route(); } };
  H.log = async d => { const j = await api(`/docker/${d.id}/logs`); showLog(d.n, j.out || j.error); };
};

// ---------- network (tailscale / ports / firewall) ----------
PG.net = async el => {
  const [t, fw, ports] = await Promise.all([api('/tailscale'), api('/firewall'), api('/ports')]);
  const tsCard = !t.installed ? `<p>Tailscale not installed. Run the installer again or <code>curl -fsSL https://tailscale.com/install.sh | sh</code>.</p>` : t.state === 'Running'
    ? `<p><span class="pill ok">connected</span> tailnet <b>${esc(t.tailnet)}</b></p><p>VPS Tailscale IP: <b class="mono" style="font-size:20px">${esc((t.ips || []).join('  '))}</b></p><p>Panel URL: <code>http://${esc((t.ips || [])[0])}:${esc(location.port || 80)}</code> ${t.dns ? `· MagicDNS: <code>${esc(t.dns)}</code>` : ''}</p><div class="row wrap"><button class="btn" data-a="https1">Enable HTTPS (tailscale serve)</button><button class="btn" data-a="https0">Disable HTTPS</button><button class="btn bad" data-a="tsdown">Disconnect</button></div><table style="margin-top:12px"><tr><th>Peer</th><th>IP</th><th>OS</th><th></th></tr>${t.peers.map(p => `<tr><td>${esc(p.name)}</td><td class="mono">${esc(p.ips.join(' '))}</td><td>${esc(p.os)}</td><td><span class="pill ${p.online ? 'ok' : ''}">${p.online ? 'online' : 'offline'}</span></td></tr>`).join('') || '<tr><td colspan="4" class="mut">No other devices yet. Install Tailscale on your PC/phone and log in to the same account.</td></tr>'}</table>`
    : `<p><span class="pill bad">${esc(t.state)}</span> ${esc(t.error || '')}</p>${t.authUrl ? `<p><a href="${esc(t.authUrl)}" target="_blank" rel="noopener">Open login link</a></p>` : ''}<div class="row wrap"><input id="ak" placeholder="Auth key tskey-... (optional)"><button class="btn pri" data-a="tsup">Connect</button></div><p class="mut">No key = you get a login link.</p>`;
  const rules = (fw.raw || '').split('\n');
  el.innerHTML = `<h1>Network</h1><div class="card"><h3>🛰 Tailscale</h3>${tsCard}</div>
  <div class="card"><h3>🧱 Firewall (ufw)</h3><div class="row wrap"><input id="fp" placeholder="port e.g. 80" style="max-width:130px"><select id="fx" style="max-width:110px"><option>tcp</option><option>udp</option><option>any</option></select><select id="fa" style="max-width:110px"><option>allow</option><option>deny</option><option>limit</option></select><input id="ff" placeholder="from IP (optional)" style="max-width:190px"><button class="btn pri" data-a="fadd">Add rule</button><span class="sp"></span><button class="btn" data-a="fon">Enable</button><button class="btn" data-a="foff">Disable</button></div><pre class="log">${esc(fw.raw)}</pre><div class="row"><input id="fn" placeholder="rule # to delete" style="max-width:170px"><button class="btn bad" data-a="fdel">Delete rule</button></div><div class="mut">Enabling auto-allows SSH (22) and the tailscale0 interface so you stay connected.</div></div>
  <div class="card"><h3>🔌 Listening ports</h3><pre class="log">${esc(ports.out || ports.error)}</pre></div>`;
  H.tsup = async () => { const r = await api('/tailscale/up', { method: 'POST', body: { authKey: $('#ak').value.trim() || undefined } }); if (r.url) { modal(`<h3>Log in to Tailscale</h3><p><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)}</a></p><p class="mut">After logging in, close this and reload.</p><div class="row"><button class="btn" onclick="this.closest('.modal').remove();location.reload()">Done</button></div>`); } else { toast('connecting…'); setTimeout(route, 2500); } };
  H.tsdown = async () => { if (await sure('Disconnect Tailscale? You may lose access if the panel is Tailscale-only!')) { await api('/tailscale/down', { method: 'POST', body: {} }); route(); } };
  H.https1 = async () => { const r = await api('/tailscale/serve', { method: 'POST', body: { on: true } }); showLog('tailscale serve', r.out || r.error); };
  H.https0 = async () => { await api('/tailscale/serve', { method: 'POST', body: { on: false } }); toast('reset'); };
  H.fadd = async () => { await api('/firewall/rule', { method: 'POST', body: { port: $('#fp').value.trim(), proto: $('#fx').value, action: $('#fa').value, from: $('#ff').value.trim() } }); route(); };
  H.fdel = async () => { await api('/firewall/delete', { method: 'POST', body: { n: +$('#fn').value } }); route(); };
  H.fon = async () => { if (await sure('Enable firewall?')) { await api('/firewall/power', { method: 'POST', body: { on: true } }); route(); } };
  H.foff = async () => { await api('/firewall/power', { method: 'POST', body: { on: false } }); route(); };
};

// ---------- app store ----------
PG.apps = async el => {
  const apps = await api('/apps');
  el.innerHTML = `<h1>App Store &amp; Tweaks <span class="mut" style="font-size:13px">one click install</span></h1><div class="apps">${apps.map(a => `<div class="card"><div class="ic">${a.i}</div><b>${esc(a.n)}</b><div class="mut" style="flex:1">${esc(a.d)}</div><button class="btn pri" data-a="run" data-id="${a.id}">Install / Run</button></div>`).join('')}</div>`;
  H.run = async d => {
    const a = apps.find(x => x.id === d.id); if (!await sure(`Run "${a.n}" on this server?`)) return;
    const m = modal(`<h3>${esc(a.n)}</h3><pre class="log" id="lg">starting…\n</pre><div class="row"><button class="btn" onclick="this.closest('.modal').remove()">Close</button></div>`, 'big'), pre = $('#lg', m);
    const r = await fetch('/api/apps/run', { method: 'POST', headers: { 'x-vf': '1', 'content-type': 'application/json' }, body: JSON.stringify({ id: d.id }) }), rd = r.body.getReader(), dec = new TextDecoder();
    for (;;) { const { done, value } = await rd.read(); if (done) break; pre.textContent += strip(dec.decode(value, { stream: true })); pre.scrollTop = pre.scrollHeight; }
  };
};

// ---------- cron ----------
PG.cron = async el => {
  const r = await api('/cron');
  el.innerHTML = `<h1>Cron jobs</h1><div class="card"><textarea id="c" rows="14" spellcheck="false" placeholder="# m h dom mon dow command\n0 3 * * * /usr/bin/apt-get update">${esc(r.text)}</textarea><div class="row"><span class="mut">Format: min hour day month weekday command &nbsp; (root crontab)</span><span class="sp"></span><button class="btn pri" data-a="s">Save</button></div></div>`;
  H.s = async () => { await api('/cron', { method: 'PUT', body: { text: $('#c').value } }); toast('crontab saved'); };
};

// ---------- backups ----------
PG.backup = async el => {
  const l = await api('/backups');
  el.innerHTML = `<h1>Backups</h1><div class="card"><div class="row"><input id="bp" value="/srv/vpsforge" placeholder="path to back up"><button class="btn pri" data-a="mk">Create backup (.tar.gz)</button></div></div><div class="card tbl"><table><tr><th>Name</th><th>Size</th><th>Created</th><th></th></tr>${l.map(b => `<tr><td class="mono">${esc(b.name)}</td><td>${bytes(b.size)}</td><td>${when(b.mtime)}</td><td class="r"><a class="btn sm" href="/api/backups/${encodeURIComponent(b.name)}">⬇</a> <button class="btn sm bad" data-a="rm" data-n="${esc(b.name)}">✕</button></td></tr>`).join('') || '<tr><td colspan="4" class="mut">No backups yet.</td></tr>'}</table></div>`;
  H.mk = async (d, b) => { b.disabled = true; toast('backup running…'); try { await api('/backups', { method: 'POST', body: { path: $('#bp').value } }); toast('backup done'); } finally { route(); } };
  H.rm = async d => { if (await sure('Delete backup?')) { await api('/backups/' + encodeURIComponent(d.n), { method: 'DELETE' }); route(); } };
};

// ---------- share links ----------
PG.shares = async el => {
  const l = await api('/shares');
  el.innerHTML = `<h1>Share links</h1><div class="card tbl"><table><tr><th>Path</th><th>Owner</th><th>Expires</th><th>Hits</th><th></th></tr>${l.map(x => `<tr><td class="mono">${esc(x.rel)}<div class="mut">${esc(location.origin)}/s/${esc(x.id)}</div></td><td>${esc(x.owner)}</td><td>${when(x.exp)}</td><td>${x.hits}</td><td class="r"><button class="btn sm bad" data-a="rm" data-id="${esc(x.id)}">Revoke</button></td></tr>`).join('') || '<tr><td colspan="5" class="mut">No active links. Create one from Files → Share.</td></tr>'}</table></div>`;
  H.rm = async d => { await api('/shares/' + encodeURIComponent(d.id), { method: 'DELETE' }); route(); };
};

// ---------- settings ----------
PG.settings = async el => {
  const adm = me.role === 'admin', S = adm ? await api('/settings') : null, A = adm ? await api('/audit') : [];
  el.innerHTML = `<h1>Settings</h1><div class="card"><h3>🔑 Change password</h3><div class="row wrap"><input id="op" type="password" data-pw placeholder="old password"><input id="np" type="password" data-pw placeholder="new password (8+)"><label class="chk" style="margin:0"><input type="checkbox" data-show> show</label><button class="btn pri" data-a="pw">Change</button></div></div>
  ${adm ? `<div class="card"><h3>🔔 Alerts (Discord / Slack webhook)</h3><label>Webhook URL<input id="au" value="${esc(S.alerts.url)}" placeholder="https://discord.com/api/webhooks/..."></label><div class="row wrap"><label>CPU %<input id="ac" type="number" value="${S.alerts.cpu}"></label><label>RAM %<input id="am" type="number" value="${S.alerts.mem}"></label><label>Disk %<input id="ad" type="number" value="${S.alerts.disk}"></label><label style="min-width:110px">Enabled<input id="ao" type="checkbox" ${S.alerts.on ? 'checked' : ''} style="width:auto;display:block"></label></div><div class="row"><button class="btn pri" data-a="sv">Save</button><button class="btn" data-a="test">Send test</button></div></div>
  <div class="card"><h3>⏻ Power</h3><button class="btn bad" data-a="reboot">Reboot server</button></div>
  <div class="card tbl"><h3>📜 Audit log</h3><table><tr><th>Time</th><th>User</th><th>Action</th><th>Detail</th></tr>${A.map(x => `<tr><td>${when(x.t)}</td><td>${esc(x.u)}</td><td>${esc(x.a)}</td><td class="mono clip">${esc(x.d)}</td></tr>`).join('')}</table></div>` : ''}`;
  H.pw = async () => { await api('/me/password', { method: 'POST', body: { old: $('#op').value, pw: $('#np').value } }); toast('password changed'); $('#op').value = $('#np').value = ''; };
  H.sv = async () => { await api('/settings', { method: 'PUT', body: { alerts: { url: $('#au').value.trim(), cpu: $('#ac').value, mem: $('#am').value, disk: $('#ad').value, on: $('#ao').checked } } }); toast('saved'); };
  H.test = async () => { const r = await api('/settings/test-alert', { method: 'POST', body: {} }); toast(r.ok ? 'sent!' : 'failed - check URL', !r.ok); };
  H.reboot = async () => { if (await sure('Reboot the whole server?')) { await api('/system/reboot', { method: 'POST', body: {} }); toast('rebooting…'); } };
};

async function boot() { try { me = await api('/me'); } catch { return loginView(); } appView(); }
boot();
})();
