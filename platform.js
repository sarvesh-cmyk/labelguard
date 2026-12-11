/* Compliant platform layer for the free hosted version (Supabase backend + any static web host).
   Gives the app the same API it uses inside Claude: database, user, AI reading, file uploads. */
(function () {
  'use strict';
  const C = window.LG_CONFIG || {};
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  if (!C.supabaseUrl || /YOUR-PROJECT/.test(C.supabaseUrl) || !C.supabaseAnonKey || /PASTE/.test(C.supabaseAnonKey)) {
    document.addEventListener('DOMContentLoaded', () => { document.getElementById('view').innerHTML = '<div class="empty">Compliant is not connected to its database yet. Open <b>config.js</b> and paste your Supabase Project URL and anon key (see START-HERE.html).</div>'; });
    window.claude = { use: async () => null }; return;
  }
  const sb = window.supabase.createClient(C.supabaseUrl, C.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
  const LV = { pending: 0, disabled: 0, viewer: 1, contributor: 2, editor: 3, owner: 4 };
  const meta = { fromCache: false, hasPendingWrites: false };
  const err = (e, fallback) => {
    const m = (e && (e.message || e.error_description)) || fallback || 'Something went wrong';
    const code = /row-level security|permission denied|cannot change|violates|check constraint/i.test(m) ? 'invalid_argument' : /rate|too many/i.test(m) ? 'rate_limited' : /fetch|network/i.test(m) ? 'unavailable' : 'invalid_argument';
    return { code, message: m };
  };

  /* ---------- who is signed in ---------- */
  const meP = (async () => {
    const { data } = await sb.auth.getSession();
    if (!data.session) { location.replace('login.html'); throw err(null, 'Signed out'); }
    const uid = data.session.user.id;
    const { data: p, error } = await sb.from('profiles').select('*').eq('id', uid).maybeSingle();
    if (error || !p) throw err(error, 'Profile missing');
    let ai = false;
    if (LV[p.level] >= 2) { try { const r = await sb.functions.invoke('ai', { body: { ping: true } }); ai = !!(r.data && r.data.ai); } catch (e) { ai = false; } }
    return { id: uid, email: p.email, name: p.name, level: p.level, ai, mustChange: !!p.must_change };
  })();
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') location.replace('login.html'); });

  /* ---------- live updates ---------- */
  const listeners = new Set();
  let subscribedOnce = false;
  meP.then(me => {
    if (LV[me.level] < 1) return;
    sb.channel('lg-docs').on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, payload => {
      const path = (payload.new && payload.new.path) || (payload.old && payload.old.path); if (!path) return;
      const parent = path.replace(/\/[^/]+$/, '');
      listeners.forEach(l => { if ((l.kind === 'doc' && l.path === path) || (l.kind === 'col' && l.path === parent)) l.refresh(); });
    }).subscribe(status => { if (status === 'SUBSCRIBED') { if (subscribedOnce) listeners.forEach(l => l.refresh()); subscribedOnce = true; } });
    // safety net if the live connection is blocked by a firewall: refresh every 30 s when the tab is visible
    setInterval(() => { if (document.visibilityState === 'visible') listeners.forEach(l => l.refresh()); }, 30000);
  }, () => { });
  function listen(kind, path, fetcher, next, onErr) {
    let t = 0, dead = false, last = '';
    const l = { kind, path, refresh() { clearTimeout(t); t = setTimeout(async () => { if (dead) return; try { const s = await fetcher(); const sig = JSON.stringify(s.docs ? s.docs.map(d => [d.id, d._v]) : [s.exists, s._v]); if (sig === last) return; last = sig; next(s); } catch (e) { if (e && e.code !== 'unavailable' && onErr) onErr(e); } }, 60); } };
    listeners.add(l); l.refresh();
    return () => { dead = true; listeners.delete(l); };
  }

  /* ---------- document store ---------- */
  const rnd = () => Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  function docRef(path) {
    const ref = {
      id: path.split('/').pop(), path,
      async get() {
        const { data, error } = await sb.from('docs').select('data,version').eq('path', path).maybeSingle();
        if (error) throw err(error);
        const d = data ? Object.freeze(data.data) : undefined;
        return { id: ref.id, exists: !!data, data: () => d, metadata: meta, _v: data ? data.version : 0 };
      },
      async set(d) { const { error } = await sb.from('docs').upsert({ path, parent: path.replace(/\/[^/]+$/, ''), data: d }, { onConflict: 'path' }); if (error) throw err(error); },
      async update(d) { const { error } = await sb.rpc('lg_update', { p_path: path, p_patch: d }); if (error) throw err(error); },
      async delete() { const { error } = await sb.from('docs').delete().eq('path', path); if (error) throw err(error); },
      onSnapshot: (next, onErr) => listen('doc', path, ref.get, next, onErr),
      collection: p => colRef(path + '/' + p)
    };
    return ref;
  }
  const OPS = { '==': (a, b) => a === b, '!=': (a, b) => a !== b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b, in: (a, b) => b.includes(a), 'not-in': (a, b) => !b.includes(a), 'array-contains': (a, b) => Array.isArray(a) && a.includes(b) };
  function colRef(path, q) {
    q = q || { where: [], order: null, limit: 0 };
    const ref = {
      path,
      where: (f, op, v) => colRef(path, { ...q, where: q.where.concat([[f, op, v]]) }),
      orderBy: (f, dir) => colRef(path, { ...q, order: [f, dir || 'asc'] }),
      limit: n => colRef(path, { ...q, limit: n }),
      doc: id => docRef(path + '/' + (id || rnd())),
      add: async d => { const r = docRef(path + '/' + rnd()); await r.set(d); return r; },
      async get() {
        let rows = [];
        for (let from = 0; ; from += 1000) {
          const { data, error } = await sb.from('docs').select('path,data,version').eq('parent', path).order('path').range(from, from + 999);
          if (error) throw err(error);
          rows = rows.concat(data); if (data.length < 1000 || rows.length >= 20000) break;
        }
        let docs = rows.map(r => { const d = Object.freeze(r.data); return { id: r.path.split('/').pop(), exists: true, data: () => d, metadata: meta, _v: r.version }; });
        q.where.forEach(([f, op, v]) => { docs = docs.filter(d => OPS[op] && OPS[op](d.data()[f], v)); });
        if (q.order) { const [f, dir] = q.order; docs.sort((a, b) => { const x = a.data()[f], y = b.data()[f]; if (x === y) return 0; if (x === undefined) return 1; if (y === undefined) return -1; return (x < y ? -1 : 1) * (dir === 'desc' ? -1 : 1); }); }
        if (q.limit) docs = docs.slice(0, q.limit);
        return { docs, size: docs.length, empty: !docs.length, metadata: meta, docChanges: () => [] };
      },
      onSnapshot: (next, onErr) => listen('col', path, ref.get, next, onErr)
    };
    return ref;
  }
  const db = { doc: docRef, collection: p => colRef(p) };

  /* ---------- user ---------- */
  const user = {
    id: async () => (await meP).id,
    me: async () => { const m = await meP; return { id: m.id, name: m.name }; },
    isOwner: async () => (await meP).level === 'owner',
    canEdit: async () => LV[(await meP).level] >= 3,
    can: async n => n === 'data.write' ? LV[(await meP).level] >= 2 : null,
    async profiles(ids) {
      const out = {}; if (!ids || !ids.length) return out;
      const { data } = await sb.from('profiles').select('id,name').in('id', ids.slice(0, 200));
      ids.forEach(i => out[i] = { id: i, name: '' }); (data || []).forEach(p => out[p.id] = { id: p.id, name: p.name });
      return out;
    },
    async search(q) {
      let r = sb.from('profiles').select('id,name,level').not('level', 'in', '(pending,disabled)').order('name').limit(30);
      q = String(q || '').replace(/[%,()]/g, ' ').trim();
      if (q) r = r.or(`name.ilike.%${q}%,email.ilike.%${q}%`);
      const { data } = await r; return (data || []).map(p => ({ id: p.id, name: p.name }));
    }
  };

  /* ---------- AI reading ---------- */
  async function b64(blob) { const u = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
  function parseJSON(t) {
    t = String(t || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    try { return JSON.parse(t); } catch (e) { }
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { } }
    throw { code: 'invalid_argument', message: 'The reading could not be understood. Try again.' };
  }
  const sample = async (input, opts = {}) => {
    const messages = typeof input === 'string' ? [{ role: 'user', content: input }] : input;
    const images = []; for (const b of (opts.images || [])) images.push({ type: b.type || 'image/jpeg', data: await b64(b) });
    const { data, error } = await sb.functions.invoke('ai', { body: { messages, images, tier: opts.modelTier } });
    if (error) { let m = error.message; try { const j = await error.context.json(); m = j.error || m; if (j.code) throw { code: j.code, message: m }; } catch (x) { if (x && x.code) throw x; } throw { code: 'unavailable', message: m }; }
    if (opts.onText) opts.onText({ text: data.text, delta: data.text });
    return data;
  };
  sample.json = async (input, opts) => parseJSON((await sample(input, opts)).text);
  sample.limits = async () => ({ images: 20 });

  /* ---------- files (private bucket; links are signed for one hour) ---------- */
  const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  const assets = {
    async upload(blob) {
      const id = hex();
      const { error } = await sb.storage.from('assets').upload(id, blob, { contentType: blob.type || 'application/octet-stream', upsert: false });
      if (error) throw err(error, 'Upload failed');
      return { id, url: '', sizeBytes: blob.size, contentType: blob.type };
    },
    list: async () => ({ assets: [], usage: {} }), delete: async () => { }
  };
  const signed = new Map();
  async function signIds(ids) {
    const need = ids.filter(id => { const s = signed.get(id); return !s || s.exp < Date.now() + 60e3; });
    if (need.length) {
      const { data } = await sb.storage.from('assets').createSignedUrls(need, 3600);
      (data || []).forEach(d => { if (d.signedUrl) signed.set(d.path, { url: d.signedUrl, exp: Date.now() + 3600e3 }); });
    }
  }
  async function fillBlobs() {
    const els = Array.from(document.querySelectorAll('[data-blob]')); if (!els.length) return;
    await signIds(Array.from(new Set(els.map(e => e.dataset.blob))));
    els.forEach(e => { const s = signed.get(e.dataset.blob); if (s && e.getAttribute(e.dataset.blobAttr) !== s.url) e.setAttribute(e.dataset.blobAttr, s.url); });
  }
  let fb = 0; new MutationObserver(() => { clearTimeout(fb); fb = setTimeout(fillBlobs, 30); }).observe(document.documentElement, { childList: true, subtree: true });
  async function fetchBlob(id) { const { data, error } = await sb.storage.from('assets').download(id); if (error) return null; return data; }

  window.claude = {
    use: async name => {
      let me; try { me = await meP; } catch (e) { return null; }
      const lv = LV[me.level] || 0;
      if (lv < 1) return null;
      return ({ db, user, sample: me.ai && lv >= 2 ? sample : null, assets: lv >= 2 ? assets : null })[name] || null;
    }
  };

  /* ---------- account screens ---------- */
  function dialog(html, closable) {
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div class="box" role="dialog" aria-modal="true">${html}</div>`;
    if (closable) m.addEventListener('click', e => { if (e.target === m || e.target.matches('[data-x]')) m.remove(); });
    document.body.appendChild(m); return m;
  }
  function changePassword(forced) {
    const m = dialog(`<h2>${forced ? 'Choose your own password' : 'Change password'}</h2>${forced ? '<p class="sm mute">Your account was set up with a temporary password. Choose your own before you continue.</p>' : ''}<div class="form" style="margin-top:10px"><div class="fld wide"><label for="pw1">New password (at least 10 characters)</label><input id="pw1" type="password" autocomplete="new-password"></div><div class="fld wide"><label for="pw2">Repeat it</label><input id="pw2" type="password" autocomplete="new-password"></div></div>
      <div class="row" style="margin-top:12px"><button class="btn pri" id="pwok">Save</button>${forced ? '' : '<button class="btn" data-x>Cancel</button>'}<span class="sm" id="pwm"></span></div>`, !forced);
    m.querySelector('#pwok').onclick = async () => {
      const a = m.querySelector('#pw1').value, b = m.querySelector('#pw2').value, msg = m.querySelector('#pwm');
      if (a.length < 10) { msg.textContent = 'At least 10 characters.'; return; } if (a !== b) { msg.textContent = 'The two differ.'; return; }
      const { error } = await sb.auth.updateUser({ password: a });
      if (error) { msg.textContent = /same/i.test(error.message) ? 'Choose a password different from the temporary one.' : error.message; return; }
      await sb.rpc('lg_password_changed'); msg.textContent = 'Saved.'; setTimeout(() => m.remove(), 700);
    };
  }
  async function signOut() { await sb.auth.signOut(); location.replace('login.html'); }
  function addHeader(me) {
    const nav = document.getElementById('nav'); if (!nav) return;
    nav.insertAdjacentHTML('beforeend', '<a href="#" id="lg_pw" style="opacity:.85">Password</a><a href="#" id="lg_out" style="opacity:.85">Sign out</a>');
    nav.querySelector('#lg_pw').onclick = e => { e.preventDefault(); changePassword(false); };
    if (me.mustChange) changePassword(true);
    nav.querySelector('#lg_out').onclick = e => { e.preventDefault(); signOut(); };
    if (LV[me.level] < 1) {
      document.getElementById('view').innerHTML = `<div class="empty" style="max-width:560px;margin:40px auto"><h2>${me.level === 'disabled' ? 'This account is switched off' : 'Waiting for approval'}</h2><p>${me.level === 'disabled' ? 'Ask a Compliant admin if you need access again.' : 'Your account <b>' + esc(me.email) + '</b> was created. A Compliant admin (Regulatory) must approve it before you can see artworks. Ask them to open <i>Team &amp; workflow → Login accounts</i>.'}</p><button class="btn" id="lg_re">Check again</button></div>`;
      document.getElementById('lg_re').onclick = () => location.reload();
    }
  }
  meP.then(me => { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => addHeader(me)); else addHeader(me); }, () => { });

  function genPw() { const c = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; return Array.from(crypto.getRandomValues(new Uint32Array(12)), x => c[x % c.length]).join(''); }
  async function accountsFn(body) {
    const { data, error } = await sb.functions.invoke('accounts', { body });
    if (error) { let m = error.message; try { const j = await error.context.json(); m = j.error || m; } catch (x) { } throw new Error(m); }
    return data;
  }
  async function renderAccounts(el) {
    const me = await meP;
    const { data: list, error } = await sb.from('profiles').select('*').order('created');
    if (error) { el.innerHTML = '<p class="critical sm">' + esc(error.message) + '</p>'; return; }
    const pend = list.filter(u => u.level === 'pending');
    const site = location.origin + location.pathname.replace(/index\.html$/, '');
    el.innerHTML = `<div class="row" style="justify-content:space-between"><h2>Login accounts (${list.length})</h2><button class="btn sm" id="ac_csv">Download audit log (CSV)</button></div>
     <p class="sm mute">Create an account for each colleague here: type their real work email, pick their access, and give them the temporary password. They choose their own password at first sign-in. <b>Viewer</b> reads only · <b>Contributor</b> uploads, votes, proposes library changes · <b>Editor</b> also releases for print and edits the library, workflow and accounts.</p>
     <div class="form" style="margin-top:10px"><div class="fld"><label for="ac_n">Name</label><input id="ac_n" maxlength="80"></div><div class="fld"><label for="ac_e">Work email</label><input id="ac_e" type="email"></div>
      <div class="fld"><label for="ac_l">Access</label><select id="ac_l"><option value="contributor">Contributor</option><option value="viewer">Viewer</option><option value="editor">Editor</option></select></div>
      <div class="fld"><label for="ac_d">Department</label><select id="ac_d"><option value="">(add later)</option>${typeof DEPTS !== 'undefined' ? Object.entries(DEPTS).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('') : ''}</select></div>
      <div class="fld"><label for="ac_t">Role / title</label><input id="ac_t" maxlength="60" placeholder="e.g. QC Lead"></div>
      <div class="fld"><label for="ac_p">Temporary password</label><div class="row" style="flex-wrap:nowrap"><input id="ac_p" value="${genPw()}"><button class="btn sm" type="button" id="ac_g">New</button></div></div></div>
     <div class="row" style="margin-top:10px"><button class="btn pri" id="ac_add">Create account</button><span class="sm" id="ac_m"></span></div>
     ${pend.length ? `<div class="zone" style="margin-top:12px"><h3>Signed up by themselves (${pend.length})</h3><p class="sm mute">Only approve people you recognise — anyone can type any email when signing up themselves.</p>${pend.map(u => `<div class="row" style="margin-top:8px"><b>${esc(u.name)}</b> <span class="sm mute">${esc(u.email)}</span><select data-ap-lv="${esc(u.id)}" style="max-width:170px"><option value="contributor">Contributor</option><option value="viewer">Viewer</option><option value="editor">Editor</option></select><button class="btn ok sm" data-ap="${esc(u.id)}">Approve</button><button class="btn sm" data-rej="${esc(u.id)}">Refuse</button></div>`).join('')}</div>` : ''}
     <div class="scroll" style="margin-top:14px"><table class="stack"><thead><tr><th>Name</th><th>Email</th><th>Access</th><th>Status</th><th></th></tr></thead><tbody>
     ${list.filter(u => u.level !== 'pending').map(u => `<tr style="${u.level === 'disabled' ? 'opacity:.5' : ''}"><td>${esc(u.name)}</td><td class="sm">${esc(u.email)}</td><td>${u.level === 'owner' || u.id === me.id ? esc(u.level) : `<select data-lv="${esc(u.id)}">${['viewer', 'contributor', 'editor', 'disabled'].map(l => `<option ${u.level === l ? 'selected' : ''}>${l}</option>`).join('')}</select>`}</td><td class="sm mute">${u.must_change ? 'has not signed in yet' : 'active'}</td><td>${u.level === 'owner' || u.id === me.id ? '' : `<button class="btn sm" data-rs="${esc(u.id)}">Reset password</button>`}</td></tr>`).join('')}</tbody></table></div>`;
    const msg = t => el.querySelector('#ac_m').textContent = t;
    const setLv = async (id, lv) => { const { error } = await sb.rpc('lg_set_level', { target: id, new_level: lv }); if (error) msg(error.message); else renderAccounts(el); };
    el.querySelector('#ac_g').onclick = () => el.querySelector('#ac_p').value = genPw();
    el.querySelector('#ac_add').onclick = async () => {
      const body = { action: 'create', name: el.querySelector('#ac_n').value.trim(), email: el.querySelector('#ac_e').value.trim(), level: el.querySelector('#ac_l').value, password: el.querySelector('#ac_p').value };
      const b = el.querySelector('#ac_add'); b.disabled = true; msg('Creating…');
      const dept = el.querySelector('#ac_d').value, title = el.querySelector('#ac_t').value.trim().slice(0, 60);
      try {
        const res = await accountsFn(body); let uid = res && (res.id || res.userId || (res.user && res.user.id));
        if (!uid) { const { data: p } = await sb.from('profiles').select('id,email').ilike('email', body.email).limit(1); uid = p && p[0] && p[0].id; }
        let roleNote = '';
        if (dept && uid) { const { error: re } = await sb.from('docs').upsert({ path: 'roles/' + uid, data: { dept, title, head: false, at: new Date().toISOString(), by: me.id } }); roleNote = re ? ' (Could not set the department automatically — add it under Members.)' : ` They are in ${typeof DEPTS !== 'undefined' ? DEPTS[dept] : dept}${title ? ' as ' + title : ''}.`; }
        await renderAccounts(el); el.querySelector('#ac_m').textContent = `Created. Send ${body.name}: the link ${site} , their email ${body.email} and the temporary password ${body.password}.` + (dept ? roleNote : ' Add them to their department under Members.');
      }
      catch (e) { msg(e.message); b.disabled = false; }
    };
    el.querySelectorAll('[data-ap]').forEach(b => b.onclick = () => setLv(b.dataset.ap, el.querySelector(`[data-ap-lv="${b.dataset.ap}"]`).value));
    el.querySelectorAll('[data-rej]').forEach(b => b.onclick = () => setLv(b.dataset.rej, 'disabled'));
    el.querySelectorAll('[data-lv]').forEach(s => s.onchange = () => setLv(s.dataset.lv, s.value));
    el.querySelectorAll('[data-rs]').forEach(b => b.onclick = async () => { const p = genPw(); b.disabled = true; try { await accountsFn({ action: 'reset', userId: b.dataset.rs, password: p }); msg('New temporary password: ' + p + ' — give it to the person; they choose their own at sign-in.'); renderAccounts(el).then(() => msg('New temporary password: ' + p + ' — give it to the person; they choose their own at sign-in.')); } catch (e) { msg(e.message); b.disabled = false; } });
    el.querySelector('#ac_csv').onclick = async () => {
      msg('Preparing…'); let rows = [];
      for (let from = 0; ; from += 1000) { const { data, error } = await sb.from('audit').select('*').order('seq').range(from, from + 999); if (error) { msg(error.message); return; } rows = rows.concat(data); if (data.length < 1000) break; }
      const names = {}; list.forEach(u => names[u.id] = u.name);
      const csv = 'seq,at,user,action,path,content_sha256\n' + rows.map(r => [r.seq, r.at, JSON.stringify(names[r.uid] || r.uid || 'system'), JSON.stringify(r.action), JSON.stringify(r.path || ''), r.hash || ''].join(',')).join('\n');
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'compliant-audit.csv'; document.body.appendChild(a); a.click(); a.remove(); msg('');
    };
  }

  async function barcode(g) {
    try {
      const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(g)}.json?fields=product_name,product_name_en,brands,categories`, { signal: AbortSignal.timeout(8000) });
      const j = await r.json(); const p = j && j.product; if (!p) return null;
      const name = p.product_name_en || p.product_name; if (!name) return null;
      return { name, brand: String(p.brands || '').split(',')[0].trim(), category: String(p.categories || '').split(',').pop().trim(), source: 'Open Food Facts (public database)' };
    } catch (e) { return null; }
  }

  // first sign-in by the owner or an editor on an empty database: load the starter regulatory library once
  meP.then(async me => {
    if (LV[me.level] < 3) return;
    try {
      const { count } = await sb.from('docs').select('path', { count: 'exact', head: true }).eq('parent', 'rda');
      if (count) return;
      const seed = await (await fetch('seed.json', { cache: 'no-store' })).json();
      const rows = [];
      ['rda', 'claims', 'terms', 'mandatory', 'allergens', 'ingredients', 'watch'].forEach(k => (seed[k] || []).forEach(e => rows.push({ path: k + '/' + e.id, parent: k, data: e })));
      if (seed.config) rows.push({ path: 'config/workflow', parent: 'config', data: seed.config });
      for (let i = 0; i < rows.length; i += 50) { const { error } = await sb.from('docs').upsert(rows.slice(i, i + 50), { onConflict: 'path', ignoreDuplicates: true }); if (error) throw error; }
      console.log('Compliant: starter library loaded (' + rows.length + ' entries)');
    } catch (e) { console.warn('Library seeding failed', e); }
  }, () => { });

  window.LG_PLATFORM = { signedBlobs: true, fetchBlob, barcode, renderAccounts };
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
})();
