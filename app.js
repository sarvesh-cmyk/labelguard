{
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const E = window.Engine;
const SA = !!window.LG_PLATFORM; // standalone web build
const BLOB_DIRECT = !SA || !window.LG_PLATFORM.signedBlobs; // hosted builds that keep files private sign each link
const blobAttr = (id, attr) => BLOB_DIRECT ? `${attr}="/_blob/${esc(id)}"` : `data-blob="${esc(id)}" data-blob-attr="${attr}"`;
const fetchBlob = async id => BLOB_DIRECT ? fetch('/_blob/' + id).then(r => r.ok ? r.blob() : null) : window.LG_PLATFORM.fetchBlob(id);
const DEPTS = { npd: 'New Product Development', artwork: 'Artwork & Design', qc: 'Quality Control', regulatory: 'Regulatory Affairs', packaging: 'Packaging Development', marketing: 'Marketing / Brand' };
const LIBS = [['rda', 'RDA values'], ['claims', 'Nutrition claims'], ['terms', 'Restricted wording'], ['ingredients', 'Ingredient register'], ['allergens', 'Allergens'], ['mandatory', 'Mandatory declarations'], ['internal', 'Company rules'], ['watch', 'Regulatory watch']];
const SEVL = { critical: 'Critical', major: 'Major', minor: 'Minor', info: 'Info' };
const ST_ORDER = [['draft', 'Draft'], ['review', 'In review'], ['changes', 'Changes / rejected'], ['ready', 'Ready for release'], ['released', 'Released']];
const S = { db: null, user: null, sample: null, assets: null, me: null, admin: false, writable: true, roles: {}, config: null, lib: {}, artworks: [], acts: {}, releases: {}, proposals: [], rolereq: [], cur: null, versions: [], unsubV: null, names: {}, dirty: false, ready: {}, libTab: 'rda', tab: 'findings', selV: null, hashes: {}, actSubs: {} };
LIBS.forEach(([k]) => S.lib[k] = []);

const now = () => new Date().toISOString();
const fmtD = iso => { if (!iso) return '—'; const d = new Date(iso); return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); };
const uidName = uid => `<span class="who" data-uid="${esc(uid)}">${esc(S.names[uid] || '…')}</span>`;
const myRole = () => S.roles[S.me] || null;
const isReg = () => myRole()?.dept === 'regulatory';
const cfg = () => S.config || { requiredDepts: ['npd', 'artwork', 'qc', 'regulatory', 'packaging'], minScore: 90, creatorCanApprove: false, checklists: {}, approvalRule: 'departments', minVotes: 4 };
const byVotes = () => cfg().approvalRule === 'votes';
const voteDepts = () => byVotes() ? Object.keys(DEPTS).filter(d => cfg().requiredDepts.includes(d) || Object.values(S.roles).some(m => m.dept === d)) : cfg().requiredDepts;
const roleTitle = uid => { const m = S.roles[uid]; return m && m.title ? m.title : ''; };
const safeId = s => String(s).replace(/[^A-Za-z0-9_\-.~:@+]/g, '_').slice(0, 120);
const newId = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
function note(html) { const n = $('#note'); if (!html) { n.style.display = 'none'; return; } $('#notein').innerHTML = html; n.style.display = 'block'; }
function toast(msg, bad) { note(`<span class="${bad ? 'critical' : 'okc'}">${esc(msg)}</span>`); clearTimeout(toast.t); toast.t = setTimeout(() => note(''), 6000); }
function dbErr(e) { const c = e && e.code; if (c === 'invalid_argument') return 'You do not have permission for that change (or the data was malformed).'; if (c === 'quota_exceeded') return 'Storage is full: ' + (e.message || ''); return 'Could not save: ' + ((e && e.message) || c || e); }

/* ---------- hashing ---------- */
async function sha(buf) { const h = await crypto.subtle.digest('SHA-256', buf); return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, '0')).join(''); }
function canon(v) { if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']'; if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}'; return JSON.stringify(v ?? null); }
async function dataHashOf(ver) { return sha(new TextEncoder().encode(canon({ x: ver.extracted || null, f: (ver.files || []).map(f => f.sha256) }))); }
function hashFor(awId, ver) {
  const key = awId + ':' + ver.v, s = canon({ x: ver.extracted || null, f: (ver.files || []).map(f => f.sha256) });
  const c = S.hashes[key];
  if (c && c.s === s) return c.h;
  if (!c || c.s !== s) { S.hashes[key] = { s, h: null }; dataHashOf(ver).then(h => { if (S.hashes[key].s === s) { S.hashes[key].h = h; schedule(); } }); }
  return null;
}

/* ---------- boot & subscriptions ---------- */
async function boot() {
  window.addEventListener('hashchange', () => { S.dirty = false; route(); });
  route();
  const C = window.claude;
  if (!C || !C.use) { note('Shared storage is not available in this view. Open Compliant from its claude.ai link while signed in.'); return; }
  const [db, user] = await Promise.all([C.use('db'), C.use('user')]);
  S.db = db; S.user = user;
  C.use('sample').then(s => { S.sample = s; schedule(); });
  C.use('assets').then(a => { S.assets = a; schedule(); });
  C.use('desktop').then(async d => { // "Install app" for the Claude desktop app (Windows / Mac)
    try {
      const st = d && d.install ? await d.install.state() : null; if (st !== 'available' && st !== 'installed') return;
      const a = document.createElement('a'); a.href = '#'; a.textContent = st === 'installed' ? 'Open app' : 'Install app'; a.style.cssText = 'background:#fff;color:#1240e0;font-weight:600';
      a.onclick = async e => { e.preventDefault(); try { if (st === 'installed') await d.install.open?.(); else { await d.install.request(); a.textContent = 'Installed'; } } catch (x) { toast('Could not install: ' + (x.message || x.code), true); } };
      $('#nav').appendChild(a);
    } catch (e) { }
  });
  if (!db) { if (!SA) note('Shared storage is unavailable: sign in to claude.ai and make sure this artifact is shared with you.'); return; }
  if (user) {
    S.me = await user.id();
    S.admin = !!(await user.canEdit());
    const w = await user.can('data.write'); S.writable = w !== false;
    if (S.me) user.profiles([S.me]).then(p => { S.names[S.me] = p?.[S.me]?.name || 'You'; renderMe(); });
  }
  const t = setTimeout(() => { if (!S.ready.artworks) note('The shared data is taking a while to arrive — it may be out of date until it does.'); }, 10000);
  sub(db.collection('roles'), s => { S.roles = {}; s.docs.forEach(d => S.roles[d.id] = d.data()); syncActSubs(); renderMe(); }, 'roles');
  db.doc('config/workflow').onSnapshot(s => { S.config = s.exists ? s.data() : null; S.ready.config = true; schedule(); }, e => console.warn(e));
  LIBS.forEach(([k]) => sub(db.collection(k), s => { S.lib[k] = s.docs.map(d => ({ ...d.data(), id: d.id })); }, 'lib_' + k));
  sub(db.collection('artworks').orderBy('updatedAt', 'desc').limit(1000), s => { S.artworks = s.docs.map(d => ({ ...d.data(), id: d.id })); if (!s.metadata.fromCache) { clearTimeout(t); if (!S.dirty) note(''); } }, 'artworks');
  sub(db.collection('releases'), s => { S.releases = {}; s.docs.forEach(d => S.releases[d.id] = d.data()); }, 'releases');
  sub(db.collection('proposals').orderBy('at', 'desc').limit(300), s => { S.proposals = s.docs.map(d => ({ ...d.data(), id: d.id })); }, 'proposals');
  sub(db.collection('rolereq'), s => { S.rolereq = s.docs.map(d => ({ ...d.data(), id: d.id })); }, 'rolereq');
  syncActSubs();
}
function sub(q, fn, key) {
  return q.onSnapshot(s => { fn(s); S.ready[key] = true; schedule(); }, e => { console.warn(key, e); S.ready[key] = true; if (e.code !== 'unavailable') note('Some shared data could not load (' + esc(key) + '): ' + esc(e.message || e.code)); schedule(); });
}
function syncActSubs() {
  const ids = Array.from(new Set([S.me, ...Object.keys(S.roles)].filter(Boolean))).slice(0, 44);
  ids.forEach(uid => {
    if (S.actSubs[uid]) return;
    try { S.actSubs[uid] = S.db.collection('signoffs/' + uid + '/acts').onSnapshot(s => { S.acts[uid] = s.docs.map(d => ({ ...d.data(), uid, id: d.id })); schedule(); }, e => console.warn('acts', uid, e)); } catch (e) { console.warn('bad uid path', uid); }
  });
}
function allActs(filter) { const out = []; Object.keys(S.acts).forEach(u => (S.acts[u] || []).forEach(a => { if (!filter || filter(a)) out.push(a); })); return out; }

let rq = 0;
function schedule() { if (rq) return; rq = requestAnimationFrame(() => { rq = 0; if (S.dirty) { note('New data arrived while you were editing. <button class="btn sm" id="refresh">Discard my edits and refresh</button>'); const b = $('#refresh'); if (b) b.onclick = () => { S.dirty = false; note(''); route(); }; return; } route(true); }); }
function renderMe() { const r = myRole(); $('#me').textContent = S.me ? (S.names[S.me] || '') + (r ? ' · ' + (DEPTS[r.dept] || r.dept) + (r.head ? ' (head)' : '') : ' · no team assigned') + (S.admin ? ' · admin' : '') : ''; }
async function fillNames() {
  if (!S.user) return;
  const els = $$('.who[data-uid]'); const need = Array.from(new Set(els.map(e => e.dataset.uid).filter(u => !(u in S.names))));
  if (need.length) { try { const p = await S.user.profiles(need); need.forEach(u => S.names[u] = p?.[u]?.name || 'Someone'); } catch (e) { need.forEach(u => S.names[u] = 'Someone'); } }
  $$('.who[data-uid]').forEach(e => e.textContent = S.names[e.dataset.uid] || 'Someone');
}

const BUILD = 'v10 · 11 Dec 2026';
document.addEventListener('DOMContentLoaded', () => { const n = document.getElementById('nav'); if (n && !document.getElementById('lgbuild')) { const b = document.createElement('span'); b.id = 'lgbuild'; b.className = 'sm'; b.style.cssText = 'margin-inline-start:auto;opacity:.75;align-self:center'; b.textContent = BUILD; n.appendChild(b); } });
if (document.readyState !== 'loading') setTimeout(() => document.dispatchEvent(new Event('DOMContentLoaded')), 0);
/* ---------- routing ---------- */
function route(fromData) {
  const h = location.hash.slice(1) || 'dashboard';
  const base = h.startsWith('aw-') ? 'dashboard' : h;
  $$('#nav a').forEach(a => a.setAttribute('aria-current', a.getAttribute('href') === '#' + base ? 'page' : 'false'));
  const v = $('#view');
  if (fromData && (['verify', 'guide'].includes(h) || (h === 'new' && (S.np || $('#nf [data-touched]') || ($('#n_name') && $('#n_name').value))))) return;
  const keepScroll = fromData ? window.scrollY : 0;
  try {
    if (h.startsWith('aw-')) viewArtwork(v, h.slice(3), fromData);
    else ({ dashboard: viewDash, new: viewNew, library: viewLib, team: viewTeam, verify: viewVerify, guide: viewGuide, claims: viewClaims }[h] || viewDash)(v, fromData);
  } catch (e) { console.error(e); v.innerHTML = `<div class="empty">Something went wrong drawing this page: ${esc(e.message)}</div>`; }
  if (fromData) window.scrollTo(0, keepScroll);
  fillNames();
}

/* ---------- computing an artwork's state ---------- */
function libForEngine() { return S.lib; }
function summaryStatus(aw) {
  const sm = aw.summary || {};
  const rel = isReleased(aw.id, sm.v, sm.dataHash);
  const acts = allActs(a => a.aw === aw.id && a.type === 'vote');
  return E.status({ config: cfg(), roles: S.roles, version: { v: sm.v || aw.currentV, createdBy: sm.createdBy, extracted: sm.scanned ? {} : null }, acts, dataHash: sm.dataHash, score: sm.counts ? { score: sm.score, counts: sm.counts } : null, released: rel });
}
function isReleased(awId, v, dataHash) {
  const r = S.releases[awId + '__v' + v]; if (!r || !dataHash || r.dataHash !== dataHash) return null;
  const role = S.roles[r.by]; if (!role || role.dept !== 'regulatory') return null;
  const act = (S.acts[r.by] || []).find(a => a.type === 'release' && a.aw === awId && a.v === v && a.dataHash === dataHash);
  return act ? r : null;
}
function computeVersion(aw, ver) {
  const dh = hashFor(aw.id, ver);
  const out = { dh, ev: null, sc: null, waived: {}, st: null };
  if (ver.extracted) {
    out.ev = E.evaluate(ver.extracted, libForEngine(), { imported: !!aw.imported, physicalState: aw.physicalState });
    allActs(a => a.type === 'waiver' && a.aw === aw.id && a.v === ver.v && a.dataHash === dh && S.roles[a.uid]?.dept === 'regulatory').forEach(a => { out.waived[a.finding] = a; });
    out.sc = E.score(out.ev.findings, out.waived);
  }
  const rel = isReleased(aw.id, ver.v, dh);
  out.rel = rel;
  out.st = E.status({ config: cfg(), roles: S.roles, version: ver, acts: allActs(a => a.aw === aw.id && a.type === 'vote'), dataHash: dh, score: out.sc, released: rel });
  return out;
}
async function writeSummary(aw, ver) {
  const dh = await dataHashOf(ver);
  const ev = ver.extracted ? E.evaluate(ver.extracted, libForEngine(), { imported: !!aw.imported, physicalState: aw.physicalState }) : null;
  const sc = ev ? E.score(ev.findings) : null;
  await S.db.doc('artworks/' + aw.id).update({ updatedAt: now(), currentV: Math.max(aw.currentV || 1, ver.v), summary: { v: ver.v, createdBy: ver.createdBy, scanned: !!ver.extracted, dataHash: dh, score: sc ? sc.score : null, counts: sc ? sc.counts : null, at: now() } });
  return dh;
}

/* ---------- dashboard ---------- */
function viewDash(v) {
  if (!S.ready.artworks && S.db) { v.innerHTML = '<p class="mute">Loading artworks…</p>'; return; }
  const rows = S.artworks.map(aw => ({ aw, st: summaryStatus(aw) }));
  const bucket = c => c === 'rejected' || c === 'changes' ? 'changes' : (c === 'blocked' ? 'review' : c);
  const counts = {}; ST_ORDER.forEach(([k]) => counts[k] = 0); rows.forEach(r => counts[bucket(r.st.code)]++);
  const r = myRole();
  const mine = r ? rows.filter(x => !['released', 'draft'].includes(x.st.code) && cfg().requiredDepts.includes(r.dept) && !x.st.valid.some(a => a.uid === S.me)) : [];
  const q = (S.q || '').toLowerCase(), f = S.f || 'all';
  const list = rows.filter(x => (f === 'all' || bucket(x.st.code) === f) && (!q || [x.aw.name, x.aw.sku, x.aw.brand, x.aw.category].join(' ').toLowerCase().includes(q)));
  const cols = { draft: 'var(--line)', review: 'var(--co)', changes: 'var(--maj)', ready: 'var(--ok)', released: 'var(--ok)' };
  v.innerHTML = `
  <div class="row" style="justify-content:space-between;margin-bottom:18px"><h1>Artwork approvals</h1><a class="btn pri" href="#new">+ New artwork</a></div>
  ${!r && S.me ? `<div class="zone" style="margin-bottom:16px">You are not assigned to a team yet, so you can view but not vote. <a href="#team">Request a team</a>.</div>` : ''}
  <div class="kpis">${ST_ORDER.map(([k, l]) => `<button class="kpi" data-f="${k}" style="--c:${cols[k]};text-align:left;border-top:0;border-bottom:0;border-inline-start:0;cursor:pointer;${f === k ? 'background:var(--zone)' : ''}"><b>${counts[k]}</b><span>${l}</span></button>`).join('')}</div>
  ${mine.length ? `<section style="margin-top:22px"><h2>Waiting on your vote (${mine.length})</h2><div class="row" style="margin-top:10px">${mine.slice(0, 12).map(x => `<a class="btn" href="#aw-${esc(x.aw.id)}">${esc(x.aw.name)} <span class="mute sm">v${x.aw.summary?.v || 1}</span></a>`).join('')}</div></section>` : ''}
  <section style="margin-top:26px">
   <div class="row" style="justify-content:space-between"><h2>All artworks</h2>
    <div class="row"><input id="q" placeholder="Search name, SKU, brand" value="${esc(S.q || '')}" style="max-width:260px"><select id="f" style="max-width:200px"><option value="all">All stages</option>${ST_ORDER.map(([k, l]) => `<option value="${k}" ${f === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
   ${list.length ? `<div class="scroll" style="margin-top:12px"><table class="stack"><thead><tr><th>Artwork</th><th>SKU</th><th class="n">Ver.</th><th class="n">Score</th><th>Departments</th><th>Status</th><th>Updated</th></tr></thead><tbody>
   ${list.map(({ aw, st }) => { const sm = aw.summary || {}; return `<tr><td><a class="lnk" href="#aw-${esc(aw.id)}">${esc(aw.name)}</a><div class="mute sm">${esc(aw.brand || '')}${aw.category ? ' · ' + esc(aw.category) : ''}</div></td><td>${esc(aw.sku || '')}</td><td class="n">v${sm.v || aw.currentV || 1}</td><td class="n">${sm.score == null ? '—' : `<b class="${sm.counts?.critical ? 'critical' : sm.score >= cfg().minScore ? 'okc' : 'major'}">${sm.score}</b>`}</td><td><div class="dots">${cfg().requiredDepts.map(d => { const b = st.byDept[d] || {}; const c = b.reject?.length ? 'r' : b.changes?.length ? 'c' : b.approve?.length ? 'a' : ''; return `<span class="dot ${c}" title="${esc(DEPTS[d] || d)}"></span>`; }).join('')}</div></td><td><span class="st st-${st.code}">${esc(st.label)}</span></td><td class="sm mute">${fmtD(aw.updatedAt)}</td></tr>`; }).join('')}
   </tbody></table></div><p class="sm mute">Scores on this list are from each artwork's last scan; open an artwork to re-check against the current library. Dots: ${cfg().requiredDepts.map(d => esc(DEPTS[d] || d)).join(' · ')}.</p>` : `<div class="empty" style="margin-top:12px">${S.artworks.length ? 'Nothing matches this filter.' : 'No artworks yet. Upload the first one from <a href="#new">New artwork</a>.'}</div>`}
  </section>`;
  $$('.kpi', v).forEach(b => b.onclick = () => { S.f = S.f === b.dataset.f ? 'all' : b.dataset.f; viewDash(v); fillNames(); });
  $('#q', v).oninput = e => { S.q = e.target.value; const p = e.target.selectionStart; viewDash(v); const i = $('#q'); i.focus(); i.setSelectionRange(p, p); };
  $('#f', v).onchange = e => { S.f = e.target.value; viewDash(v); };
}

/* ---------- files: PDF/images → page previews ---------- */
function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); }); }
/* Reading libraries ship inside the site (lib/), so company firewalls or a CDN outage can't stop reading.
   The public CDN is only a fallback for older installs that lack the lib/ folder. */
const LIB = p => new URL('lib/' + p, location.href).href;
async function loadLib(local, cdn) { try { await loadScript(LIB(local)); } catch (e) { await loadScript(cdn); } }
async function pdfjs() {
  if (window.pdfjsLib) return window.pdfjsLib;
  await loadLib('pdf.worker.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js');
  await loadLib('pdf.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
  return window.pdfjsLib;
}
const toBlob = (c, q) => new Promise(r => c.toBlob(r, 'image/jpeg', q || 0.88));
async function imageToJpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Not a readable image: ' + file.name)); i.src = url; });
    const k = Math.min(1, 2200 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
    return await toBlob(c);
  } finally { URL.revokeObjectURL(url); }
}
async function pdfToJpegs(buf, maxPages) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
  const out = [];
  for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) {
    const page = await doc.getPage(p); const vp0 = page.getViewport({ scale: 1 });
    const scale = Math.min(3, 2200 / Math.max(vp0.width, vp0.height)); const vp = page.getViewport({ scale });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: x, viewport: vp }).promise; out.push(await toBlob(c));
  }
  return out;
}
async function prepareLocal(files, progress) {
  const out = [];
  for (const f of files) {
    progress('Reading ' + f.name);
    const buf = await f.arrayBuffer(); const h = await sha(buf);
    const jpgs = isDocx({ type: f.type, name: f.name }) ? [] : /pdf/i.test(f.type) || /\.pdf$/i.test(f.name) ? await pdfToJpegs(buf, 6) : [await imageToJpeg(f)];
    out.push({ file: f, sha256: h, jpgs });
  }
  return out;
}
async function uploadLocal(local, progress) {
  const meta = [], previews = [];
  for (const l of local) {
    progress('Uploading ' + l.file.name);
    const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const fileBlob = isDocx({ type: l.file.type, name: l.file.name }) && l.file.type !== DOCX ? new Blob([l.file], { type: DOCX }) : l.file;
    let up;
    try { up = await S.assets.upload(fileBlob); }
    catch (e) { if (isDocx({ type: l.file.type, name: l.file.name })) throw new Error('Word files cannot be stored in this version of the app. Save it as PDF and upload that.'); throw e; }
    meta.push({ assetId: up.id, name: l.file.name, type: fileBlob.type || l.file.type, size: l.file.size, sha256: l.sha256 });
    for (const j of l.jpgs) { const u = await S.assets.upload(j); previews.push({ assetId: u.id, of: l.file.name }); }
  }
  return { files: meta, pages: previews };
}
async function prepareFiles(files, progress) { return uploadLocal(await prepareLocal(files, progress), progress); }

/* ---------- Claude extraction ---------- */
const EX_SCHEMA = `{
 "productName": string|null, "brand": string|null,
 "physicalState": "solid"|"liquid"|null,
 "servingSize": number|null, "servingUnit": "g"|"ml"|null,
 "nutrition": [ { "nutrient": one of ${JSON.stringify(E.NUTRIENT_LIST)} or null, "label": "as printed", "per100": number|null, "perServe": number|null, "pctRDA": number|null, "unit": "kcal"|"kJ"|"g"|"mg"|"µg"|"IU" } ],
 "ingredientsText": "full ingredient statement exactly as printed"|null,
 "ingredients": ["each ingredient, and each sub-ingredient of compound ingredients, as a separate item, keeping INS numbers"],
 "allergenStatement": string|null,
 "vegMark": "veg"|"nonveg"|"none"|"unclear",
 "fssaiLogo": "yes"|"no"|"unclear", "licenceNumbers": [string],
 "netQuantity": string|null, "mrp": string|null, "consumerCare": string|null, "manufacturerAddress": string|null,
 "mfgDate": string|null, "bestBefore": string|null, "batch": string|null, "countryOfOrigin": string|null,
 "storage": string|null, "instructions": string|null,
 "claims": ["every claim, slogan or promise printed anywhere: nutrition, health, taste, superlative, comparative, endorsement"],
 "logos": ["every logo or symbol seen, e.g. FSSAI, veg mark, +F, Jaivik Bharat, vegan, recycling"],
 "warnings": [string],
 "allText": "all readable text on every panel, panel by panel",
 "uncertain": ["short description of each item you could not read with confidence"],
 "unreadable": ["field names from this schema (e.g. ingredientsText, nutrition, licenceNumbers, manufacturerAddress, allergenStatement, fssaiLogo) that ARE printed on the artwork but could not be read — never list a field that is simply absent"],
 "skuOrCode": "SKU, item or material code printed on the artwork"|null,
 "gtin": "barcode number digits if printed"|null,
 "suggest": { "category": "the FSSAI food category this product most likely belongs to"|null, "packFormat": "Pouch"|"Carton"|"Bottle"|"Can"|"Jar"|"Wrapper"|"Sachet"|"Multipack"|"Other"|null, "imported": boolean }
}`;
async function maxImages() { try { const l = await S.sample.limits?.(); if (typeof l?.images === 'number') return l.images; return l?.images ? 6 : 0; } catch (e) { return 0; } }
/* ---------- artwork reader ----------
   1. Text layer: print PDFs usually carry their words as live text — read exactly, no guessing.
   2. Every page rendered at high resolution and cut into overlapping sections, so small back-panel
      print, logos and symbols are seen at full size (a whole dieline shrunk to one picture is unreadable).
   3. Claude reads the sections in batches, then turns everything into structured label data. */
const TILE = 1400, OVERLAP = 140, MAX_SIDE = 5200, MAX_PAGES = 4;
async function loadImage(blob) {
  const url = URL.createObjectURL(blob);
  try { return await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Not a readable image')); i.src = url; }); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
function inkiness(ctx, w, h) { // how much is printed in a section: skip empty margins
  try { const c = document.createElement('canvas'); c.width = 48; c.height = 48; const x = c.getContext('2d'); x.drawImage(ctx.canvas, 0, 0, w, h, 0, 0, 48, 48);
    const d = x.getImageData(0, 0, 48, 48).data; let m = 0, q = 0, n = 0; for (let i = 0; i < d.length; i += 4) { const l = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]; m += l; q += l * l; n++; } m /= n; return Math.sqrt(Math.max(0, q / n - m * m)); } catch (e) { return 99; }
}
async function cutTiles(big, page, out) {
  const W = big.width, H = big.height;
  const cols = Math.max(1, Math.ceil((W - OVERLAP) / (TILE - OVERLAP))), rows = Math.max(1, Math.ceil((H - OVERLAP) / (TILE - OVERLAP)));
  const tw = Math.ceil((W + OVERLAP * (cols - 1)) / cols), th = Math.ceil((H + OVERLAP * (rows - 1)) / rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x0 = Math.min(W - tw, c * (tw - OVERLAP)), y0 = Math.min(H - th, r * (th - OVERLAP));
    const t = document.createElement('canvas'); t.width = Math.min(tw, W); t.height = Math.min(th, H);
    const x = t.getContext('2d'); x.drawImage(big, Math.max(0, x0), Math.max(0, y0), t.width, t.height, 0, 0, t.width, t.height);
    if (inkiness(x, t.width, t.height) < 5) continue;
    out.push({ blob: await toBlob(t, 0.9), label: `page ${page}, row ${r + 1} of ${rows}, column ${c + 1} of ${cols}` });
  }
}
function overviewOf(big) { const k = Math.min(1, 1600 / Math.max(big.width, big.height)); const c = document.createElement('canvas'); c.width = Math.round(big.width * k); c.height = Math.round(big.height * k); const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(big, 0, 0, c.width, c.height); return toBlob(c, 0.85); }
async function renderSources(sources, progress) {
  const R = { tiles: [], overview: [], text: '' };
  for (const src of sources) {
    const isPdf = /pdf/i.test(src.type || '') || /\.pdf$/i.test(src.name || '');
    if (isDocx(src)) {
      progress(`Reading ${src.name || 'Word document'}…`);
      const M = await mammothLib(); const ab = await src.blob.arrayBuffer();
      const t = (await M.extractRawText({ arrayBuffer: ab })).value || '';
      if (t.trim()) R.text += `\n[${src.name || 'document'}]\n` + t;
      const imgs = [];
      try { await M.convertToHtml({ arrayBuffer: ab }, { convertImage: M.images.imgElement(img => img.read('base64').then(b => { imgs.push({ type: img.contentType, b }); return { src: '' }; })) }); } catch (e) { }
      for (const im of imgs.slice(0, 6)) {
        try { const bin = Uint8Array.from(atob(im.b), c => c.charCodeAt(0)); const img = await loadImage(new Blob([bin], { type: im.type }));
          if (img.naturalWidth < 300 && img.naturalHeight < 300) continue;
          const big = document.createElement('canvas'); const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight)); big.width = Math.round(img.naturalWidth * k); big.height = Math.round(img.naturalHeight * k);
          const x = big.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, big.width, big.height); x.drawImage(img, 0, 0, big.width, big.height);
          R.overview.push(await overviewOf(big)); await cutTiles(big, R.overview.length, R.tiles); big.width = big.height = 0; } catch (e) { }
      }
      continue;
    }
    if (isPdf) {
      const lib = await pdfjs();
      const doc = await lib.getDocument({ data: new Uint8Array(await src.blob.arrayBuffer()), isEvalSupported: false }).promise;
      for (let p = 1; p <= Math.min(doc.numPages, MAX_PAGES); p++) {
        progress(`Rendering page ${p} of ${src.name || 'artwork'} at full resolution…`);
        const page = await doc.getPage(p);
        try { const tc = await page.getTextContent(); (R.big = R.big || []).push(...tc.items.filter(i => i.str && i.str.trim().length > 1 && i.transform).map(i => ({ t: i.str.trim(), h: Math.hypot(i.transform[2], i.transform[3]), y: -i.transform[5], x: i.transform[4] }))); const t = tc.items.map(i => (i.str || '') + (i.hasEOL ? '\n' : ' ')).join('').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim(); if (t) R.text += `\n[${src.name || 'file'} — page ${p}]\n` + t; } catch (e) { }
        const vp0 = page.getViewport({ scale: 1 }); const vp = page.getViewport({ scale: Math.min(4, MAX_SIDE / Math.max(vp0.width, vp0.height)) });
        const big = document.createElement('canvas'); big.width = Math.round(vp.width); big.height = Math.round(vp.height);
        const x = big.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, big.width, big.height);
        await page.render({ canvasContext: x, viewport: vp }).promise;
        R.overview.push(await overviewOf(big)); await cutTiles(big, p, R.tiles);
        big.width = big.height = 0;
      }
    } else {
      progress(`Preparing ${src.name || 'image'}…`);
      const img = await loadImage(src.blob); const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      (R.sizes = R.sizes || []).push({ name: src.name || 'image', w: img.naturalWidth, h: img.naturalHeight });
      const big = document.createElement('canvas'); big.width = Math.round(img.naturalWidth * k); big.height = Math.round(img.naturalHeight * k);
      const x = big.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, big.width, big.height); x.drawImage(img, 0, 0, big.width, big.height);
      R.overview.push(await overviewOf(big)); await cutTiles(big, R.overview.length, R.tiles); big.width = big.height = 0;
    }
  }
  return R;
}
const isDocx = src => /wordprocessingml/i.test(src.type || '') || /\.docx$/i.test(src.name || '');
async function mammothLib() { if (window.mammoth) return window.mammoth; await loadLib('mammoth.browser.min.js', 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js'); return window.mammoth; }
async function tesseractLib() { if (window.Tesseract) return window.Tesseract; await loadLib('tesseract/tesseract.min.js', 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js'); return window.Tesseract; }
async function ocrWorker(T, logger) {
  try { return await T.createWorker('eng', 1, { logger, workerPath: LIB('tesseract/worker.min.js'), corePath: LIB('tesseract/'), langPath: LIB('tesseract/lang'), gzip: true }); }
  catch (e) { return T.createWorker('eng', 1, { logger }); }   // fall back to the public CDN
}
async function readArtwork(sources, aw, progress) {
  if (S.sample) {
    try { return await readWithAI(sources, aw, progress); }
    catch (e) { if (!(e && (e.code === 'not_granted' || /not available/i.test(e.message || '')))) throw e; }
  }
  return readWithoutAI(sources, aw, progress);
}
/* Built-in reader: exact text from PDFs and Word files; text recognition (OCR) for images and
   outlined PDFs; then rule-based parsing. Works with no AI key. Logos need a human check. */
async function readWithoutAI(sources, aw, progress) {
  progress = progress || (() => { });
  const R = await renderSources(sources, progress);
  let text = R.text, ocr = false, ocrText = ''; const bigLines = [];
  const marks = { veg: 0, nonveg: 0 };
  // Veg / non-veg mark: look for the square outline with a filled shape inside, by colour.
  for (let i = 0; i < R.tiles.length; i++) {
    progress(`Looking for the veg / non-veg mark (${i + 1} of ${R.tiles.length})…`);
    try { const c = await blobCanvas(R.tiles[i].blob, 1400); const m = findFoodMarks(c); marks.veg += m.veg; marks.nonveg += m.nonveg; c.width = c.height = 0; } catch (e) { }
  }
  if (text.replace(/\s+/g, '').length < 300 && R.tiles.length) {
    progress('Loading the text recogniser (first time takes a minute)…');
    const T = await tesseractLib(); let i = 0, pass = '';
    const worker = await ocrWorker(T, m => { if (m.status === 'recognizing text') progress(`Recognising text in section ${i + 1} of ${R.tiles.length}${pass}… ${Math.round((m.progress || 0) * 100)}%`); });
    try {
      await worker.setParameters({ tessedit_pageseg_mode: '3', preserve_interword_spaces: '1' });   // automatic layout: keeps side-by-side columns apart
      for (; i < R.tiles.length; i++) {
        const base = await blobCanvas(R.tiles[i].blob, 0);
        let best = null;
        for (const deg of [0, 90, 270]) {
          if (best && best.conf >= 45) break;           // readable upright: skip the slower turned attempts
          pass = deg ? ` (turned ${deg}°)` : '';
          const prep = prepForOcr(base, deg);
          const { data } = await worker.recognize(prep);
          const conf = data.confidence || 0, t = (data.text || '').trim();
          if (!deg) (data.lines || []).forEach(l => { const tx = (l.text || '').trim(); if (l.bbox && /[A-Za-z]{3}/.test(tx) && l.confidence > 50) bigLines.push({ tile: i, t: tx, h: (l.bbox.y1 - l.bbox.y0) / prep.width, w: (l.bbox.x1 - l.bbox.x0) / prep.width, y: l.bbox.y0 / prep.width }); });
          if (!best || conf > best.conf + 5) best = { conf, t, deg, prep };
        }
        if (best && best.conf >= 35) {
          ocrText += '\n' + best.t;
          if (/nutrition|per\s*serv|%\s*rda|per\s*100/i.test(best.t)) {   // tables read better as one block: add a second reading of this section
            pass = ' (table)';
            await worker.setParameters({ tessedit_pageseg_mode: '6' });
            try { const { data } = await worker.recognize(best.prep); ocrText += '\n' + (data.text || ''); } finally { await worker.setParameters({ tessedit_pageseg_mode: '3' }); }
          }
        }
        base.width = base.height = 0;
      }
      // Whole-page pass for big light text on coloured panels (product names, front-of-pack claims):
      // negative image + local thresholding, at page size so large letters stay whole.
      await worker.setParameters({ tessedit_pageseg_mode: '3', thresholding_method: '2' });
      for (let k = 0; k < R.overview.length; k++) {
        pass = ' (page ' + (k + 1) + ', large text)';
        try {
          const pc = await blobCanvas(R.overview[k], 1600), prep = prepForOcr(pc, 0, true, true);
          const { data } = await worker.recognize(prep);
          if ((data.confidence || 0) >= 45 && data.text) ocrText += '\n' + data.text.trim();
          (data.lines || []).forEach(l => { const tx = (l.text || '').trim(); if (l.bbox && /[A-Za-z]{3}/.test(tx) && l.confidence > 40) bigLines.push({ tile: 'p' + k, t: tx, h: (l.bbox.y1 - l.bbox.y0) / prep.width, w: (l.bbox.x1 - l.bbox.x0) / prep.width, y: l.bbox.y0 / prep.width }); });
          pc.width = pc.height = 0;
        } catch (e) { }
      }
    } finally { await worker.terminate(); }
    text += ocrText; ocr = true;
  }
  if (text.replace(/\s+/g, '').length < 20) throw new Error('No readable text was found in this file. Try the print PDF, or a sharper image.');
  progress('Working out the label details…');
  const x = cleanExtract(E.parseLabelText(text, { name: aw.name, physicalState: aw.physicalState, ocr }));
  let unr = (x.unreadable || []).slice();
  if (!x.productName) {
    const pdfC = (R.big || []).map(b => ({ src: 'pdf', tile: 'pdf', t: b.t, h: b.h, w: Math.max(b.h * 3, b.t.length * b.h * 0.5), y: b.y, x: b.x }));
    const nm = pickProductName(pdfC.length ? pdfC : bigLines, !!pdfC.length);
    if (nm) x.productName = nm;
  }
  if (!x.productName) {   // built-in reader can't judge the brand name on the front; the file name usually carries it
    const nm = sources.map(s => String(s.name || '').replace(/\.[a-z0-9]+$/i, '').replace(/\(\d+\)/g, ' ').replace(/\d+\s*[x×*]\s*\d+(\s*[x×*]\s*\d+)?\s*mm/gi, ' ').replace(/\b\d{1,2}[-.]\d{1,2}[-.]\d{2,4}\b/g, ' ').replace(/\b(new|kld|old|rev\w*|draft|print|cdr|flat bottom|stand ?up|pouch|carton|label|sticker|jar)\b/gi, ' ').replace(/\d{8,14}/g, ' ').replace(/[_]+/g, ' ').replace(/\b(front|back|side|f|b|fop|bop|final|artwork|aw|v\d+)\b/gi, ' ').replace(/[\s\-]+$/g, '').replace(/\s+/g, ' ').trim()).find(t => t.length >= 3);
    if (nm) x.productName = nm;
  }
  const gFile = gtinOf(sources.map(s => s.name || '').join(' '));
  if (gFile) x.gtin = gFile;   // the barcode number in the file name beats one read from a picture
  if (marks.veg && !marks.nonveg) { x.vegMark = 'veg'; unr = unr.filter(k => k !== 'vegMark'); }
  else if (marks.nonveg && !marks.veg) { x.vegMark = 'nonveg'; unr = unr.filter(k => k !== 'vegMark'); }
  // The FSSAI logo carries the word "fssai" on its own; the licence line has "FSSAI Lic. No." with it.
  if (/(^|\n)[^a-z0-9\n]{0,4}fssai[^a-z0-9\n]{0,4}(\n|$)/i.test(ocrText) || /(^|[^A-Za-z])(?!FSSAI\b)[fFIlJj|]?[sS]{1,2}[aA][iIl1!\]|](?=\s*(?:LIC|Lic|lic)\b)/.test(ocrText) || /(^|\n)\s*fssai\s*(\n|$)/.test(text)) { x.fssaiLogo = 'yes'; unr = unr.filter(k => k !== 'fssaiLogo'); }
  x.unreadable = unr;
  const small = (R.sizes || []).filter(z => Math.max(z.w, z.h) < 1500);
  if (small.length) (x.uncertain = x.uncertain || []).unshift('Low-resolution picture (' + small.map(z => z.name + ': ' + z.w + '×' + z.h + ' px').join(', ') + ') — small print may be misread. Upload the print PDF or an export of at least 2,000 px for a reliable check');
  x.source = 'built-in reader'; if (!x.allText) x.allText = text.slice(0, 30000);
  x.readWith = { method: ocr ? 'built-in (text recognition)' : 'built-in (file text)', textLayer: !ocr, sections: R.tiles.length, sectionsRead: R.tiles.length, marks, problems: [] };
  return x;
}
/* Product name = the biggest, word-like text on the pack, preferring text printed more than once (front and back).
   Table rows, numbers, contact details, statutory lines and sideways text are never taken as a name. */
const NAME_SKIP = /\b(nutrition\w*|ingredients?|serving\w*|per\s*(100|serve)|energy|kcal|protein\s*\(|carbohydrate|sugars?\s*\(|sodium|fat\s*\(|rda|net\s*(wt|weight|quantity)|mrp|usp|batch|mfg|expiry|use\s*by|best\s*before|lic\.?|licen[cs]e|fssai|manufactured|marketed|owned|customer|care|email|call\s*us|follow\s*us|scan|country\s*of\s*origin|registered|trademark|nutraceutical|health\s*supplement|for\s*adults|not\s*for|warning|storage|allergen|daily\s*prebiotics|www|\.com|rebuilt)\b|[@|:]|\d{3,}/i;
function pickProductName(lines, fromPdf) {
  const clean = t => String(t || '').replace(/[™®©"“”'|*•]+/g, ' ').replace(/\s+/g, ' ').trim();
  const ok = l => { const t = clean(l.t), letters = t.replace(/[^A-Za-z]/g, '').length, digits = t.replace(/\D/g, '').length;
    return letters >= 4 && digits <= letters * 0.15 && !NAME_SKIP.test(t) && (fromPdf || l.w > l.h * 2) && t.split(' ').length <= 8; };
  const C = lines.filter(ok).map(l => ({ ...l, t: clean(l.t) }));
  if (!C.length) return null;
  const key = t => t.toLowerCase().replace(/[^a-z]/g, '');
  const reps = {}; C.forEach(l => { const k = key(l.t); (reps[k] = reps[k] || new Set()).add(String(l.tile).replace(/^p/, '')); });
  const score = l => l.h * (1 + 0.6 * Math.min(2, (reps[key(l.t)] ? reps[key(l.t)].size : 1) - 1)) * (/^[A-Z0-9 &+\-]+$/.test(l.t) ? 1.1 : 1);
  const top = C.slice().sort((a, b) => score(b) - score(a))[0];
  // join lines of the same headline (stacked lines next to the top one, similar size)
  const lo = fromPdf ? 0.25 : 0.6, near = fromPdf ? 1.2 : 1.4;
  const group = C.filter(l => l.tile === top.tile && l.h >= top.h * lo && l.h <= top.h * 1.6 && Math.abs(l.y - top.y) < top.h * near && (!fromPdf || Math.abs(l.x - top.x) < top.h * 3))
    .sort((a, b) => a.y - b.y || (a.x || 0) - (b.x || 0));
  const seen = new Set(), parts = group.map(l => l.t).filter(t => !seen.has(key(t)) && seen.add(key(t)));
  let nm = parts.join(' ').replace(/\s+/g, ' ').trim();
  if (nm.length < 4 || nm.length > 80) nm = top.t;
  return /[a-z]/.test(nm) ? nm : nm.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
}
async function blobCanvas(blob, maxSide) {
  const img = await loadImage(blob); const k = maxSide ? Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight)) : 1;
  const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height); return c;
}
/* Grey, contrast-stretched, enlarged if small, optionally turned — gives the recogniser a cleaner page. */
function prepForOcr(src, deg, invert, noUp) {
  const up = !noUp && Math.max(src.width, src.height) < 1600 ? 2 : 1;
  const w = src.width * up, h = src.height * up, side = deg % 180 ? [h, w] : [w, h];
  const c = document.createElement('canvas'); c.width = side[0]; c.height = side[1];
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.translate(c.width / 2, c.height / 2); g.rotate(deg * Math.PI / 180); g.drawImage(src, -w / 2, -h / 2, w, h);
  const d = g.getImageData(0, 0, c.width, c.height), a = d.data; let lo = 255, hi = 0; const L = new Uint8Array(a.length / 4);
  for (let i = 0, j = 0; i < a.length; i += 4, j++) { const v = (a[i] * 299 + a[i + 1] * 587 + a[i + 2] * 114) / 1000 | 0; L[j] = v; if (v < lo) lo = v; if (v > hi) hi = v; }
  let dark = 0; for (let j = 0; j < L.length; j++) if (L[j] < 128) dark++;
  const inv = invert ? !(dark > L.length * 0.55) : dark > L.length * 0.55;                    // mostly dark background → light text: flip it
  const span = Math.max(1, hi - lo);
  const W = c.width, H = c.height, V = new Uint8Array(W * H);
  for (let i = 0, j = 0; i < a.length; i += 4, j++) { let v = (L[j] - lo) * 255 / span; if (inv) v = 255 - v; V[j] = v; }
  // erase table rules and box lines (long straight dark runs) — they make the reader skip whole columns
  const minH = Math.max(60, W * 0.15 | 0), minV = Math.max(60, H * 0.12 | 0), kill = new Uint8Array(W * H);
  const hist = new Uint32Array(256); for (let j = 0; j < V.length; j++) hist[V[j] | 0]++;
  let med = 0; for (let acc = 0; med < 255 && (acc += hist[med]) < V.length / 2; med++);
  const cut = invert || med < 120 ? -1 : Math.min(160, med - 60);   // only on light backgrounds; never on the negative pass
  for (let y = 0; y < H; y++) { let s = -1; for (let x = 0; x <= W; x++) { const dk = x < W && V[y * W + x] < cut; if (dk && s < 0) s = x; else if (!dk && s >= 0) { if (x - s >= minH) for (let k = s; k < x; k++) kill[y * W + k] = 1; s = -1; } } }
  for (let x = 0; x < W; x++) { let s = -1; for (let y = 0; y <= H; y++) { const dk = y < H && V[y * W + x] < cut; if (dk && s < 0) s = y; else if (!dk && s >= 0) { if (y - s >= minV) for (let k = s; k < y; k++) kill[k * W + x] = 1; s = -1; } } }
  for (let i = 0, j = 0; i < a.length; i += 4, j++) { const v = kill[j] ? 255 : V[j]; a[i] = a[i + 1] = a[i + 2] = v; }
  g.putImageData(d, 0, 0); return c;
}
/* Finds the FSSAI veg mark (green square outline with a green filled circle) and non-veg mark
   (brown/red square outline with a filled triangle or circle). Returns counts found. */
function findFoodMarks(c) {
  const W = c.width, H = c.height, a = c.getContext('2d').getImageData(0, 0, W, H).data, out = { veg: 0, nonveg: 0 };
  const isG = (r, g, b) => g > 80 && g > r * 1.3 && g > b * 1.15;
  const isB = (r, g, b) => r > 80 && r > g * 1.45 && r > b * 1.6 && g < 140;
  for (const [kind, test] of [['veg', isG], ['nonveg', isB]]) {
    const lab = new Int32Array(W * H), comps = []; let n = 0;
    for (let p = 0; p < W * H; p++) {
      if (lab[p] || !test(a[p * 4], a[p * 4 + 1], a[p * 4 + 2])) continue;
      n++; let cnt = 0, x0 = W, y0 = H, x1 = 0, y1 = 0; const st = [p]; lab[p] = n;
      while (st.length) { const q = st.pop(), x = q % W, y = (q / W) | 0; cnt++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (const r of [q - 1, q + 1, q - W, q + W]) { if (r < 0 || r >= W * H || lab[r]) continue; if ((r % W) - x > 1 || x - (r % W) > 1) continue; if (test(a[r * 4], a[r * 4 + 1], a[r * 4 + 2])) { lab[r] = n; st.push(r); } } }
      const w = x1 - x0 + 1, h = y1 - y0 + 1; if (w >= 4 && h >= 4 && w < W * 0.5) comps.push({ cnt, x0, y0, w, h, fill: cnt / (w * h), cx: x0 + w / 2, cy: y0 + h / 2 });
    }
    // printed marks often have a coloured dot inside a light square whose frame is grey or thin: find the dot, then the frame
    const lum = (x, y) => { const q = (y * W + x) * 4; return (a[q] * 299 + a[q + 1] * 587 + a[q + 2] * 114) / 1000; };
    for (const o of comps) {
      if (o.w < 8 || o.h / o.w < 0.8 || o.h / o.w > 1.25 || o.fill < 0.6 || o.fill > 0.9) continue;
      const cx = Math.round(o.cx), cy = Math.round(o.cy), rr = o.w / 2; let ringOk = 0, ringL = 0, d = [];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const x = Math.round(cx + dx * rr * 1.35), y = Math.round(cy + dy * rr * 1.35); if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const L0 = lum(x, y); if (L0 > 170) { ringOk++; ringL += L0; }
        for (let t = rr * 1.5; t < rr * 3.2; t++) { const x2 = Math.round(cx + dx * t), y2 = Math.round(cy + dy * t); if (x2 < 0 || y2 < 0 || x2 >= W || y2 >= H) break; if (lum(x2, y2) < L0 - 45) { d.push(t); break; } }
      }
      if (ringOk === 4 && d.length === 4 && Math.max(...d) / Math.min(...d) < 1.35 && !comps.some(i => i !== o && i.x0 < o.x0 && i.x0 + i.w > o.x0 + o.w && i.y0 < o.y0 && i.y0 + i.h > o.y0 + o.h)) out[kind]++;
    }
    for (const o of comps) {
      if (o.w < 12 || o.h / o.w < 0.85 || o.h / o.w > 1.18 || o.fill < 0.1 || o.fill > 0.55) continue;   // a square outline
      const inner = comps.find(i => i !== o && Math.abs(i.cx - o.cx) < o.w * 0.12 && Math.abs(i.cy - o.cy) < o.h * 0.15 && i.w > o.w * 0.25 && i.w < o.w * 0.75 && i.fill > 0.4 && i.fill < 0.92);
      if (inner) out[kind]++;
    }
  }
  return out;
}
async function readWithAI(sources, aw, progress) {
  progress = progress || (() => { });
  const n = await maxImages(); if (!n) throw new Error('Image reading is not available for your account here; enter the label data by hand.');
  const R = await renderSources(sources, progress);
  const hasText = R.text.replace(/\s+/g, '').length > 300;
  const per = Math.max(1, Math.min(n, 4));
  const seen = [], problems = [];
  if (!R.tiles.length && !hasText) throw new Error('Nothing readable was found in the file (it rendered blank).');
  for (let i = 0; i < R.tiles.length; i += per) {
    const batch = R.tiles.slice(i, i + per);
    progress(`Claude is reading sections ${i + 1}–${i + batch.length} of ${R.tiles.length}…`);
    const list = batch.map((t, k) => `Image ${k + 1} = ${t.label}`).join('\n');
    const ask = hasText
      ? `These images are high-resolution sections of one packaging artwork (overlapping edges). The file's exact wording is available separately as text, so do NOT retype ordinary text. Report only:
1. LOGOS AND SYMBOLS: every logo, mark or symbol you see, with its image number. Look carefully for the FSSAI logo (the stylised lowercase word "fssai", usually small, beside the licence number), the veg mark (green square with green dot) or non-veg mark (brown square with brown triangle/dot), +F fortified logo, Jaivik Bharat organic logo, vegan logo, recycling marks, allergen icons.
2. TEXT INSIDE GRAPHICS: any words that are part of pictures, logos, stylised headings or outlined artwork.
3. NUTRITION TABLE / LICENCE / DATES: if visible, say which image shows them.
4. Anything you can see is printed but cannot read.
Be brief and factual.`
      : `These images are high-resolution sections of one packaging artwork (overlapping edges, so text may repeat). Transcribe ALL text exactly as printed, section by section, keeping tables as rows (label | per 100 | per serve | %RDA). Then list every logo, mark or symbol with its image number — look carefully for the FSSAI logo (stylised lowercase "fssai", usually small beside the licence number), the veg / non-veg mark, +F, Jaivik Bharat, vegan logo. Finally list anything printed that you cannot read.`;
    try {
      const r = await withTimeout(sig => S.sample([{ role: 'user', content: ask + '\n\n' + list }], { images: batch.map(t => t.blob), modelTier: 'complex', signal: sig }), 240000);
      seen.push(`--- Sections ${i + 1}-${i + batch.length} ---\n` + (r.text || ''));
    } catch (e) {
      if (e && (e.code === 'not_granted')) throw e;
      problems.push(`sections ${i + 1}–${i + batch.length}: ${errText(e)}`);
      if (e && e.code === 'rate_limited') await new Promise(r => setTimeout(r, 8000));
    }
  }
  if (!seen.length && !hasText) throw new Error('Claude could not read any section of the artwork (' + problems.join('; ') + ')');
  progress('Putting the label data together…');
  const prompt = `You are reading packaging artwork for an Indian packaged-food product (${aw.name || 'unknown name'}). Build the label data from the sources below.
${hasText ? `SOURCE A — the print file's own text layer. Its WORDS AND NUMBERS ARE EXACT (prefer them over any visual reading), but columns may be interleaved and table cells may be out of order; use source B and the overview images to put them back together.\n<<<\n${R.text.slice(0, 60000)}\n>>>\n` : 'SOURCE A — none (the artwork has no live text; rely on source B).\n'}
SOURCE B — a careful visual reading of high-resolution sections of the artwork:
<<<
${seen.join('\n').slice(0, 40000)}
>>>
The attached image(s) show the whole artwork small, for layout only (which panel is the front, where things sit).
Rules:
- Transcribe; do not correct, infer or calculate (only "suggest" holds judgement). Numbers as numbers without units. "<0.5" → 0.49 and note it in "uncertain".
- Batch number, dates and MRP are often printed as a blank caption filled in on the packing line (e.g. "BATCH NO. :", "MFG. DATE :", "MRP : ₹"). If the caption is printed, record it as present, e.g. "BATCH NO. : (printed at packing)". Only use null if there is no such caption at all.
- A field that is printed but unreadable goes in "unreadable" (and stays null); a field that is genuinely not on the artwork is null and NOT listed there.
- fssaiLogo: "yes" if source B or the images show the FSSAI logo; "unclear" if a licence number is printed but the logo could not be confirmed; "no" only if clearly absent.
- manufacturerAddress: include marketer/brand-owner name and address, and any statement on where the manufacturer's address is given (e.g. via QR code or batch code).
- suggest.imported: true only if the artwork says the product is imported (importer details, or a country of origin other than India).
- claims: marketing/nutrition/health/comparative/endorsement claims only — not product names, ingredient names, serving sizes or mandatory statements.
- nutrition: one row per printed nutrient; per100 = per 100 g/ml column; perServe = per serving column; pctRDA = %RDA column (null where shown as ** or blank).
${hasText ? '- allText: return "" (the app fills it from source A itself).\n' : ''}Return ONLY JSON matching:
${EX_SCHEMA}`;
  let val;
  try { val = await withTimeout(sig => S.sample.json(prompt, { images: R.overview.slice(0, 1), modelTier: 'complex', signal: sig }), 300000); }
  catch (e) {
    if (e && e.code === 'not_granted') throw e;
    progress('Retrying the last step without pictures…');
    val = await withTimeout(sig => S.sample.json(prompt, { modelTier: 'complex', signal: sig }), 300000);
  }
  const x = cleanExtract(val);
  if (hasText) x.allText = (R.text + '\n' + seen.join('\n')).slice(0, 30000);
  x.readWith = { textLayer: hasText, sections: R.tiles.length, sectionsRead: seen.length, problems };
  return x;
}
async function sourcesForVersion(ver) {
  const out = [];
  for (const f of (ver.files || [])) { const b = await fetchBlob(f.assetId); if (b) out.push({ blob: b, name: f.name, type: f.type || b.type }); }
  if (!out.length) throw new Error('Could not load the original artwork file from storage.');
  return out;
}
function withTimeout(run, ms) {
  const ac = new AbortController(); let t;
  return Promise.race([run(ac.signal), new Promise((_, rej) => { t = setTimeout(() => { ac.abort(); rej(new Error('Claude took too long to answer (over ' + Math.round(ms / 60000) + ' min)')); }, ms); })]).finally(() => clearTimeout(t));
}
function errText(e) { if (!e) return 'unknown error'; if (e.code === 'not_granted') return 'Claude access was not allowed in this browser — reload the page and click Allow when asked'; if (e.code === 'rate_limited') return 'too many requests just now — wait a minute and try again'; return (e.message || e.code || String(e)).slice(0, 300); }
function cleanExtract(x) {
  x = x && typeof x === 'object' ? x : {};
  const arr = a => Array.isArray(a) ? a.map(s => typeof s === 'string' ? s.slice(0, 500) : s).filter(s => s != null && s !== '') : [];
  const str = s => s == null ? null : String(s).slice(0, 4000);
  const n = s => { const v = E.num(s); return v == null ? null : v; };
  return {
    productName: str(x.productName), brand: str(x.brand), physicalState: ['solid', 'liquid'].includes(x.physicalState) ? x.physicalState : null,
    servingSize: n(x.servingSize), servingUnit: ['g', 'ml'].includes(x.servingUnit) ? x.servingUnit : null,
    nutrition: arr(x.nutrition).filter(r => r && typeof r === 'object').slice(0, 60).map(r => ({ nutrient: E.NUTRIENTS[r.nutrient] ? r.nutrient : (E.nutrientKey(r) || null), label: str(r.label) || '', per100: n(r.per100), perServe: n(r.perServe), pctRDA: n(r.pctRDA), unit: str(r.unit) || '', ...(r.unsure ? { unsure: true } : {}), ...(r.pctRaw ? { pctRaw: String(r.pctRaw) } : {}) })),
    ingredientsText: str(x.ingredientsText), ingredients: arr(x.ingredients).map(String).slice(0, 200),
    allergenStatement: str(x.allergenStatement), vegMark: ['veg', 'nonveg', 'none', 'unclear'].includes(x.vegMark) ? x.vegMark : 'unclear',
    fssaiLogo: x.fssaiLogo === true || x.fssaiLogo === 'yes' ? 'yes' : x.fssaiLogo === 'unclear' ? 'unclear' : 'no', licenceNumbers: arr(x.licenceNumbers).map(String),
    unreadable: arr(x.unreadable).map(String).slice(0, 30),
    netQuantity: str(x.netQuantity), mrp: str(x.mrp), consumerCare: str(x.consumerCare), manufacturerAddress: str(x.manufacturerAddress),
    mfgDate: str(x.mfgDate), bestBefore: str(x.bestBefore), batch: str(x.batch), countryOfOrigin: str(x.countryOfOrigin), storage: str(x.storage), instructions: str(x.instructions),
    claims: arr(x.claims).map(String).slice(0, 80), logos: arr(x.logos).map(String).slice(0, 40), warnings: arr(x.warnings).map(String).slice(0, 40), ...(arr(x.labelIssues).length ? { labelIssues: arr(x.labelIssues).map(String).slice(0, 10) } : {}),
    allText: x.allText == null ? '' : String(x.allText).slice(0, 30000), uncertain: arr(x.uncertain).map(String).slice(0, 40),
    skuOrCode: str(x.skuOrCode), gtin: x.gtin == null ? null : String(x.gtin).replace(/[^0-9]/g, '').slice(0, 14) || null,
    suggest: { category: str(x.suggest?.category), packFormat: PACKS.includes(x.suggest?.packFormat) ? x.suggest.packFormat : null, imported: !!x.suggest?.imported },
    source: 'claude', extractedAt: now()
  };
}
const PACKS = ['Pouch', 'Carton', 'Bottle', 'Can', 'Jar', 'Wrapper', 'Sachet', 'Multipack', 'Other'];
async function blobsForVersion(ver) { const out = []; for (const p of (ver.pages || [])) { const b = await fetchBlob(p.assetId); if (b) out.push(b); } return out; }

/* ---------- product master (barcode memory) ---------- */
const gtinOf = s => { const m = String(s || '').match(/(?:^|\D)(\d{13}|\d{12}|\d{14}|\d{8})(?:\D|$)/); return m ? m[1] : null; };
async function productByGtin(g) {
  if (!g || !S.db) return null;
  try { const d = await S.db.doc('products/' + g).get(); if (d.exists) return { ...d.data(), source: 'your product list' }; } catch (e) { }
  if (SA && window.LG_PLATFORM.barcode) { try { const r = await window.LG_PLATFORM.barcode(g); if (r && r.name) return r; } catch (e) { } }
  return null;
}
async function rememberProduct(g, aw) {
  if (!g) return;
  try { await S.db.doc('products/' + g).set({ gtin: g, name: aw.name, brand: aw.brand || '', category: aw.category || '', packFormat: aw.packFormat || '', physicalState: aw.physicalState || '', sku: aw.sku || '', lastArtwork: aw.id, updatedBy: S.me, updatedAt: now() }); } catch (e) { console.warn('product master', e); }
}

/* ---------- new artwork ---------- */
function viewNew(v) {
  const canUp = !!S.assets;
  S.np = null;
  v.innerHTML = `<h1>New artwork</h1><p class="mute" style="max-width:68ch">Choose the print-ready artwork first (PDF or image, all panels). Claude reads it straight away and fills in the details below; check them and change anything that is wrong, then create it. It is then checked against the regulatory library, scored and sent to every department for approval.</p>
  ${!canUp ? `<div class="zone" style="margin:14px 0">${SA ? 'Uploading needs Contributor access or higher. Ask an admin to change your account.' : `Uploading needs Contributor access or higher on this artifact${S.me ? '' : ' and a signed-in view'}. Ask the owner to share it with you as a Contributor.`}</div>` : ''}
  <form id="nf" class="panel" style="margin-top:16px">
   <div class="fld"><label for="n_files">1. Artwork files * (PDF, image or Word .docx — up to 4 pages read per PDF)</label><div class="drop"><input id="n_files" type="file" accept="application/pdf,image/png,image/jpeg,image/webp,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple required></div>
    <div class="row" style="margin-top:8px"><span id="n_read" class="sm mute">Details fill in automatically once the files are read${S.sample ? '' : ' (built-in reader — logos are checked by a person)'}.</span></div><div class="prog" style="margin-top:6px"><i id="n_rprog"></i></div></div>
   <h3 style="margin:18px 0 8px">2. Check the details <span class="sm mute" id="n_hint"></span></h3>
   <div class="form">
   <div class="fld"><label for="n_name">Product name *</label><input id="n_name" required maxlength="140"></div>
   <div class="fld"><label for="n_sku">SKU / material code or barcode</label><input id="n_sku" maxlength="60"></div>
   <div class="fld"><label for="n_brand">Brand</label><input id="n_brand" maxlength="80"></div>
   <div class="fld"><label for="n_cat">Food category (FSSAI)</label><input id="n_cat" maxlength="120" placeholder="e.g. Breakfast cereal"></div>
   <div class="fld"><label for="n_pack">Pack format</label><select id="n_pack">${PACKS.map(p => `<option>${p}</option>`).join('')}</select></div>
   <div class="fld"><label for="n_state">Physical state</label><select id="n_state"><option value="solid">Solid (per 100 g)</option><option value="liquid">Liquid (per 100 ml)</option></select></div>
   <div class="fld"><label><input type="checkbox" id="n_imp"> Imported product</label></div>
   <div class="fld wide"><label for="n_note">Note for reviewers</label><textarea id="n_note" maxlength="2000" style="min-height:60px"></textarea></div>
  </div><div class="row" style="margin-top:14px"><button class="btn pri" ${canUp ? '' : 'disabled'}>Create and check</button><span id="n_msg" class="sm mute"></span></div>
  <div class="prog" style="margin-top:12px"><i id="n_prog"></i></div></form>
  <style>.auto input,.auto select{border-color:var(--co);background:var(--zone)}.auto label::after{content:" · filled from artwork";font-weight:400;color:var(--co2)}</style>`;
  const ids = ['n_name', 'n_sku', 'n_brand', 'n_cat', 'n_pack', 'n_state', 'n_imp'];
  ids.forEach(id => { const el = $('#' + id); const mark = () => { el.dataset.touched = '1'; el.closest('.fld').classList.remove('auto'); }; el.addEventListener('input', mark); el.addEventListener('change', mark); });
  const fill = (id, val, onlyEmpty) => { const el = $('#' + id); if (!el || el.dataset.touched || val == null || val === '') return; if (onlyEmpty && el.closest('.fld').classList.contains('auto')) return; if (el.type === 'checkbox') el.checked = !!val; else el.value = val; el.closest('.fld').classList.add('auto'); };
  const fromProduct = (p, label) => { fill('n_name', p.name, true); fill('n_brand', p.brand, true); fill('n_cat', p.category, true); if (PACKS.includes(p.packFormat)) fill('n_pack', p.packFormat, true); if (['solid', 'liquid'].includes(p.physicalState)) fill('n_state', p.physicalState, true); fill('n_sku', p.sku, true); return label; };
  $('#n_files').onchange = () => {
    const files = Array.from($('#n_files').files); const rmsg = t => { const m = $('#n_read'); if (m) m.textContent = t; }; const rbar = p => { const b = $('#n_rprog'); if (b) b.style.width = p + '%'; };
    if (!files.length) return;
    if (files.some(f => f.size > 32 * 1024 * 1024)) { rmsg('Each file must be under 32 MB.'); return; }
    const tok = {}; S.np = tok;
    tok.local = prepareLocal(files, t => { if (S.np === tok) rmsg(t); });
    tok.extract = tok.local.then(async local => {
      if (S.np === tok) { rmsg('Reading the artwork… (you can start typing meanwhile)'); rbar(40); }
      const srcs = local.map(l => ({ blob: l.file, name: l.file.name, type: l.file.type }));
      const r = await readArtwork(srcs, { physicalState: $('#n_state').value }, t => { if (S.np === tok) rmsg(t); });
      return r || readWithoutAI(srcs, { physicalState: $('#n_state').value }, t => { if (S.np === tok) rmsg(t); });
    });
    tok.extract.then(async x => {
      if (S.np !== tok) return; rbar(100);
      const read = !!x; x = x || {};
      const g = gtinOf(files.map(f => f.name).join(' ')) || x.gtin;
      tok.gtin = g;
      const dup = g && S.artworks.find(a => a.gtin === g || gtinOf(a.sku) === g);
      if (dup) { const w = $('#n_dup') || (() => { const d = document.createElement('div'); d.id = 'n_dup'; d.className = 'zone sm'; d.style.marginTop = '8px'; $('#n_read').after(d); return d; })(); w.innerHTML = `An artwork with barcode ${esc(g)} already exists: <a href="#aw-${esc(dup.id)}"><b>${esc(dup.name)}</b></a>. If this is a revision, open it and use <b>Upload new version</b> so its history and approvals stay together.`; }
      fill('n_name', x.productName); fill('n_brand', x.brand); fill('n_sku', x.skuOrCode || x.gtin);
      fill('n_cat', x.suggest?.category); fill('n_pack', x.suggest?.packFormat);
      fill('n_state', x.physicalState || (x.servingUnit === 'ml' ? 'liquid' : x.servingUnit === 'g' ? 'solid' : null));
      const origin = String(x.countryOfOrigin || '').toLowerCase();
      fill('n_imp', x.suggest?.imported || (origin && !/india|bharat/.test(origin)) || null);
      const notes = [];
      if (g) {
        const p = await productByGtin(g);
        if (S.np !== tok) return;
        if (p) notes.push('Barcode ' + g + ' matched ' + p.source + (p.source === 'your product list' ? '' : ' — public data, check it') + '.');
        if (p) fromProduct(p);
        else notes.push('Barcode ' + g + ' found, but it is not in your product list yet' + (SA ? ' or the public database' : '') + '. It will be remembered after you create this artwork.');
      }
      const partial = read && !x.productName && !(x.nutrition || []).length && !x.ingredientsText;
      if (!read) notes.push('Automatic reading of the artwork is not switched on here, so fill in anything still empty.');
      if (partial) notes.unshift('⚠ This file shows only part of the pack (no name, ingredients or nutrition table found). Upload every panel — front, back and sides — or the compliance check will report most declarations as missing.');
      const anyAuto = $$('#nf .fld.auto').length > 0;
      rmsg((notes.length ? notes.join(' ') + ' ' : '') + (anyAuto ? 'Highlighted fields were filled automatically — check them before creating.' : ''));
      const m = $('#n_read'); if (m && partial) m.className = 'sm major';
      $('#n_hint').textContent = '';
    }).catch(err => { if (S.np === tok) { rbar(0); rmsg('Could not read it automatically (' + (err.code === 'rate_limited' ? 'too many requests, try again shortly' : err.message || err.code) + '). Fill in the details by hand; the scan will be retried on create.'); } });
  };
  $('#nf').onsubmit = async e => {
    e.preventDefault();
    const btn = $('#nf button.pri'); const msg = t => $('#n_msg').textContent = t; const bar = p => $('#n_prog').style.width = p + '%';
    const tok = S.np;
    if (!tok) { msg('Choose the artwork files first.'); return; }
    btn.disabled = true;
    try {
      msg('Preparing files…'); const local = await tok.local;
      let extracted = null;
      msg('Waiting for the reading to finish…'); bar(15); try { extracted = await tok.extract; } catch (err) { extracted = null; }
      const name = $('#n_name').value.trim(); if (!name) { msg('Enter the product name.'); $('#n_name').focus(); btn.disabled = false; return; }
      const id = newId('aw');
      const aw = { name, sku: $('#n_sku').value.trim(), brand: $('#n_brand').value.trim(), category: $('#n_cat').value.trim(), packFormat: $('#n_pack').value, physicalState: $('#n_state').value, imported: $('#n_imp').checked, createdBy: S.me, createdAt: now(), updatedAt: now(), currentV: 1, autofilled: ids.filter(i => $('#' + i).closest('.fld').classList.contains('auto')).map(i => i.slice(2)) };
      bar(30); const prep = await uploadLocal(local, msg); bar(70);
      await S.db.doc('artworks/' + id).set(aw); aw.id = id;
      const ver = { v: 1, createdBy: S.me, createdAt: now(), files: prep.files, pages: prep.pages, note: $('#n_note').value.trim(), extracted: extracted || null };
      if (!ver.extracted) { msg('Reading the artwork…'); try { ver.extracted = await readArtwork(local.map(l => ({ blob: l.file, name: l.file.name, type: l.file.type })), aw, msg); } catch (err) { toast('Automatic reading failed: ' + (err.message || err.code) + '. Enter the label data by hand.', true); } }
      await S.db.doc(`artworks/${id}/versions/v1`).set(ver);
      bar(90); await writeSummary(aw, ver);
      const g = tok.gtin || gtinOf(aw.sku) || ver.extracted?.gtin || gtinOf(local.map(l => l.file.name).join(' '));
      if (g) { await S.db.doc('artworks/' + id).update({ gtin: g }); await rememberProduct(g, aw); }
      bar(100);
      S.np = null; S.tab = ver.extracted ? 'findings' : 'data'; location.hash = 'aw-' + id;
    } catch (err) { msg(''); toast(err.code ? dbErr(err) : (err.message || String(err)), true); btn.disabled = false; }
  };
}

/* ---------- artwork detail ---------- */
function viewArtwork(v, id, fromData) {
  const aw = S.artworks.find(a => a.id === id);
  if ((!S.cur || S.cur !== id) && S.db) {
    S.cur = id; S.versions = []; S.selV = null; S.ready.versions = false; if (S.unsubV) S.unsubV();
    S.unsubV = S.db.collection(`artworks/${id}/versions`).onSnapshot(s => { S.versions = s.docs.map(d => d.data()).sort((a, b) => a.v - b.v); S.ready.versions = true; schedule(); }, e => { S.ready.versions = true; note('Could not load versions: ' + esc(e.message || e.code)); });
  }
  if (!aw) { v.innerHTML = S.ready.artworks ? '<div class="empty">This artwork was not found. <a href="#dashboard">Back to dashboard</a></div>' : '<p class="mute">Loading…</p>'; return; }
  if (!S.ready.versions) { v.innerHTML = '<p class="mute">Loading versions…</p>'; return; }
  const latest = S.versions[S.versions.length - 1];
  const ver = S.versions.find(x => x.v === S.selV) || latest;
  if (!ver) { v.innerHTML = '<div class="empty">This artwork has no versions yet.</div>'; return; }
  const isLatest = ver === latest;
  const C = computeVersion(aw, ver);
  const sc = C.sc, st = C.st;
  const ring = (() => { const s = sc ? sc.score : 0, col = !sc ? 'var(--line)' : sc.counts.critical ? 'var(--crit)' : s >= cfg().minScore ? 'var(--ok)' : 'var(--maj)'; const R = 46, L = 2 * Math.PI * R; return `<svg width="124" height="124" viewBox="0 0 124 124" role="img" aria-label="Compliance score ${sc ? s : 'not scanned'}"><circle cx="62" cy="62" r="${R}" fill="none" stroke="var(--line)" stroke-width="12"/><circle cx="62" cy="62" r="${R}" fill="none" stroke="${col}" stroke-width="12" stroke-linecap="round" stroke-dasharray="${L * s / 100} ${L}" transform="rotate(-90 62 62)"/><text x="62" y="62" text-anchor="middle" font-family="Space Grotesk" font-size="34" font-weight="700" fill="currentColor">${sc ? s : '—'}</text><text x="62" y="84" text-anchor="middle" font-size="11" fill="currentColor" opacity=".7">${sc ? 'of 100' : 'not scanned'}</text></svg>`; })();
  v.innerHTML = `
  <p class="sm"><a href="#dashboard">← Dashboard</a></p>
  <div class="row" style="justify-content:space-between;align-items:flex-start;gap:20px">
   <div style="flex:1 1 360px"><h1>${esc(aw.name)}</h1>
    <p class="mute" style="margin:6px 0 10px">${esc([aw.sku, aw.brand, aw.category, aw.packFormat, aw.physicalState, aw.imported ? 'imported' : ''].filter(Boolean).join(' · '))}</p>
    <div class="row"><span class="st st-${st.code}" style="font-size:16px">${esc(st.label)}</span>${!isLatest ? '<span class="chip major">Viewing an older version</span>' : ''}${C.rel ? `<span class="chip okc">Released ${fmtD(C.rel.at)}</span>` : ''}</div>
    <div class="row" style="margin-top:12px"><span class="sm mute">Version</span>${S.versions.map(x => `<button class="btn sm ${x === ver ? 'pri' : ''}" data-v="${x.v}">v${x.v}</button>`).join('')}
     ${isLatest && S.assets && !C.rel ? '<label class="btn sm" style="cursor:pointer">Upload new version<input type="file" id="nv" accept="application/pdf,image/png,image/jpeg,image/webp,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple hidden></label>' : ''}${C.rel && isLatest && S.assets ? '<label class="btn sm" style="cursor:pointer">Start revision (new version)<input type="file" id="nv" accept="application/pdf,image/png,image/jpeg,image/webp,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple hidden></label>' : ''}</div>
   </div>
   <div class="verdict panel">${ring}<div class="sm">${sc ? E.SEV_ORDER.map(s => `<div class="${s}"><b>${sc.counts[s] || 0}</b> ${SEVL[s].toLowerCase()}</div>`).join('') + `<div class="mute">Gate: ≥ ${cfg().minScore}, no critical</div>` : '<span class="mute">Scan or enter label data to score.</span>'}</div></div>
  </div>
  ${C.dh === null ? '<p class="sm mute">Checking data integrity…</p>' : (ver.extracted && aw.summary && aw.summary.v === ver.v && aw.summary.dataHash && aw.summary.dataHash !== C.dh ? '<div class="zone sm" style="margin-top:12px">The stored summary for this version does not match its label data (it may have been edited outside the app). Approvals are checked against the actual data, shown here.</div>' : '')}
  <div class="grid2" style="margin-top:22px">
   <aside><div class="pages">${(ver.pages || []).map((p, i) => `<img ${blobAttr(p.assetId, 'src')} alt="Artwork page ${i + 1} of version ${ver.v}" data-i="${i}" loading="lazy">`).join('') || '<div class="empty">No preview</div>'}</div>
    <p class="sm mute" style="margin-top:8px">${(ver.files || []).map(f => `${esc(f.name)} · ${(f.size / 1024 / 1024).toFixed(2)} MB · <a ${blobAttr(f.assetId, 'href')} target="_blank" rel="noopener">original</a><br><code>sha256 ${esc(f.sha256)}</code>`).join('<br>')}</p>
    ${ver.note ? `<div class="zone sm" style="margin-top:8px"><b>Reviewer note:</b> ${esc(ver.note)}</div>` : ''}
   </aside>
   <section><div class="tabs" role="tablist">${[['findings', 'Findings'], ['data', 'Label data'], ['approvals', 'Approvals'], ['history', 'History']].map(([k, l]) => `<button role="tab" aria-selected="${S.tab === k}" data-t="${k}">${l}${k === 'approvals' ? (byVotes() ? ` (${st.approvals || 0}/${cfg().minVotes || 4})` : ` (${cfg().requiredDepts.length - st.missing.length}/${cfg().requiredDepts.length})`) : ''}</button>`).join('')}</div><div id="tabc"></div></section>
  </div>`;
  $$('[data-v]', v).forEach(b => b.onclick = () => { S.selV = +b.dataset.v; S.dirty = false; route(); });
  $$('.pages img', v).forEach(img => img.onclick = () => modal(`<img src="${img.src}" alt="${esc(img.alt)}">`));
  $$('[data-t]', v).forEach(b => b.onclick = () => { if (S.dirty) { if (!S._confirmTab) { S._confirmTab = 1; toast('You have unsaved label-data edits. Click the tab again to discard them.', true); return; } } S._confirmTab = 0; S.dirty = false; S.tab = b.dataset.t; route(); });
  const nv = $('#nv', v); if (nv) nv.onchange = () => newVersion(aw, latest, Array.from(nv.files));
  const tc = $('#tabc', v), locked = !!C.rel || !isLatest;
  ({ findings: tabFindings, data: tabData, approvals: tabApprovals, history: tabHistory }[S.tab] || tabFindings)(tc, aw, ver, C, locked);
}
async function newVersion(aw, latest, files) {
  if (!files.length) return;
  const v = (latest?.v || 0) + 1;
  try {
    note(`Preparing version ${v}… <span id="nvm"></span>`);
    const prep = await prepareFiles(files, t => { const m = $('#nvm'); if (m) m.textContent = t; });
    const ver = { v, createdBy: S.me, createdAt: now(), files: prep.files, pages: prep.pages, note: '', extracted: null, previous: latest?.v || null };
    await S.db.doc(`artworks/${aw.id}/versions/v${v}`).set(ver);
    { note('Reading version ' + v + '… <span id="nvm"></span>'); try { ver.extracted = await readArtwork(await sourcesForVersion(ver), aw, t => { const m = $('#nvm'); if (m) m.textContent = t; }); } catch (e) { toast('Automatic reading failed — label data copied from the previous version; check it against the new artwork.', true); } }
    if (!ver.extracted && latest?.extracted) ver.extracted = { ...latest.extracted, source: 'copied from v' + latest.v, extractedAt: now() };
    if (ver.extracted) await S.db.doc(`artworks/${aw.id}/versions/v${v}`).update({ extracted: ver.extracted });
    await writeSummary(aw, ver); S.selV = v; note(''); toast('Version ' + v + ' created. Earlier approvals do not carry over.');
  } catch (e) { toast(e.code ? dbErr(e) : e.message, true); }
}

function suggestHtml(f) {
  if (!(f.suggest || []).length) return '';
  return `<details class="sm" style="margin-top:6px" open><summary><b>What could work instead</b></summary><ul style="margin:4px 0 0 18px;padding:0">${f.suggest.map(s => `<li><b>${esc(s.text)}</b>${s.when ? ` <span class="mute">— ${esc(s.when)}</span>` : ''}</li>`).join('')}</ul></details>`;
}
function viewClaims(v) {
  const aws = S.artworks.slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
  v.innerHTML = `<h1>Claim checker</h1>
   <p class="mute">Type or paste any line you plan to print — a claim, tagline or front-of-pack callout, one per line. Each line is checked against the regulatory library, and where it does not fit you get wording that can work instead. Suggestions are a starting point: the regulatory team still signs off.</p>
   <div class="zone"><label class="sm" for="cc_txt">Lines to check</label>
    <textarea id="cc_txt" rows="5" style="width:100%" placeholder="Probiotic enriched&#10;Clinically proven ingredients&#10;High in fibre"></textarea>
    <div class="row" style="margin-top:8px"><label class="sm">Check nutrition claims against <select id="cc_aw"><option value="">no artwork (wording only)</option>${aws.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select></label>
    <button class="btn pri" id="cc_go">Check</button></div></div>
   <div id="cc_out" style="margin-top:14px"></div>`;
  $('#cc_go', v).onclick = async () => {
    const lines = $('#cc_txt', v).value.split(/\n+/).map(l => l.trim()).filter(Boolean).slice(0, 40);
    const out = $('#cc_out', v); if (!lines.length) { out.innerHTML = '<p class="mute">Type at least one line.</p>'; return; }
    let ex = {}; const awId = $('#cc_aw', v).value;
    if (awId && S.db) { try { const aw = S.artworks.find(a => a.id === awId); const d = await S.db.doc(`artworks/${awId}/versions/v${aw.currentV || 1}`).get(); const vd = d.exists ? d.data() : null; if (vd && vd.extracted) ex = { nutrition: vd.extracted.nutrition || [], physicalState: vd.extracted.physicalState || aw.physicalState, servingSize: vd.extracted.servingSize }; } catch (e) { } }
    out.innerHTML = lines.map(l => {
      const r = E.checkLine(l, S.lib, ex), real = r.findings.filter(f => f.id !== 'claim:unknown');
      const unk = r.findings.find(f => f.id === 'claim:unknown');
      const rw = [].concat(...real.map(f => f.rewrites || []));
      return `<article class="fnd" style="--sc:var(--${r.ok ? (unk ? 'line' : 'ok') : 'crit'})"><h4>“${esc(l)}”</h4>
        <div class="sm"><b class="${r.ok ? 'okc' : 'critical'}">${r.ok ? (unk ? 'No rule against it — but it is not a standard claim: keep substantiation on file.' : 'Fits the library rules.') : 'Does not fit as written.'}</b></div>
        ${real.map(f => `<div style="margin-top:8px"><span class="chip ${f.severity}">${SEVL[f.severity]}</span> <b>${esc(f.title)}</b>${f.detail ? `<div class="sm">${esc(f.detail)}</div>` : ''}<div class="ref">${esc(f.ref || '')}</div>${suggestHtml(f)}</div>`).join('')}
        ${rw.length ? `<div class="zone sm" style="margin-top:8px"><b>Rewritten line${rw.length > 1 ? 's' : ''} to consider:</b><ul style="margin:4px 0 0 18px;padding:0">${rw.map(w => `<li>“${esc(w.text)}”${w.when ? ` <span class="mute">— ${esc(w.when)}</span>` : ''}</li>`).join('')}</ul></div>` : ''}
      </article>`;
    }).join('');
  };
}
function tabFindings(el, aw, ver, C, locked) {
  const rk = aw.id + ':' + ver.v, RS = READING[rk];
  const banner = RS && RS.busy ? `<div class="zone" style="margin-bottom:12px"><b>Reading the artwork…</b> <span class="sm" id="readstep" data-key="${esc(rk)}">${esc(RS.step || '')}</span><div class="sm mute">Takes 1–3 minutes. Keep this tab open; you can look at other tabs meanwhile.</div></div>`
    : RS && RS.error ? `<div class="zone" style="margin-bottom:12px;border-inline-start:5px solid var(--crit)"><b class="critical">Reading stopped.</b> <span class="sm">${esc(RS.error)}</span>${RS.step ? `<div class="sm mute">Last step: ${esc(RS.step)}</div>` : ''}<div class="row" style="margin-top:8px"><button class="btn sm" id="scan2">Try again</button></div></div>`
    : (!S.sample && !locked && ver.extracted && ver.extracted.source === 'built-in reader' ? '<div class="zone sm" style="margin-bottom:12px">Read with the built-in reader. Text and numbers come straight from the file' + ((ver.extracted.unreadable || []).length ? '; anything marked “Needs a human check” should be confirmed on the <b>Label data</b> tab' : '') + '.</div>' : '')
    + (ver.lastRead && ver.lastRead.ok === false && !RS ? `<div class="zone sm" style="margin-bottom:12px">The last reading attempt (${fmtD(ver.lastRead.at)}) stopped: ${esc(ver.lastRead.error || '')}</div>` : '')
    + (ver.extracted && ver.extracted.readWith && (ver.extracted.readWith.problems || []).length ? `<div class="zone sm" style="margin-bottom:12px">Some sections could not be read (${esc(ver.extracted.readWith.problems.join('; '))}). Results may have extra “Needs a human check” notes.</div>` : '');
  if (!ver.extracted) { el.innerHTML = banner + `<div class="empty">This version has not been read yet. ${!(RS && RS.busy) && !locked ? '<button class="btn pri" id="scan">Read artwork</button> or ' : ''}enter the label data in the <b>Label data</b> tab.</div>`; const b = $('#scan', el) || $('#scan2', el); if (b) b.onclick = () => rescan(aw, ver); const b2 = $('#scan2', el); if (b2) b2.onclick = () => rescan(aw, ver); return; }
  const f = C.ev.findings.slice().sort((a, b) => E.SEV_ORDER.indexOf(a.severity) - E.SEV_ORDER.indexOf(b.severity));
  const canWaive = isReg() && !locked && C.dh;
  const adv = ver.advisory;
  el.innerHTML = banner + `
   <div class="row" style="justify-content:space-between;margin-bottom:12px"><p class="sm mute" style="margin:0">${f.length} finding(s), ${C.ev.passes.length} checks passed. Checked against the library as it is now${ver.extracted.source ? ' · data source: ' + esc(ver.extracted.source) : ''}.</p>
    <div class="row">${!locked && !(RS && RS.busy) ? '<button class="btn sm" id="scan">Re-read artwork</button>' + (S.sample ? '<button class="btn sm" id="adv">Ask Claude for a second opinion</button>' : '') : ''}</div></div>
   ${f.length ? f.map(x => { const w = C.waived[x.id]; return `<article class="fnd ${w ? 'waived' : ''}" style="--sc:var(--${x.severity === 'critical' ? 'crit' : x.severity === 'major' ? 'maj' : x.severity === 'minor' ? 'min' : 'line'})">
     <div class="row"><span class="chip ${x.severity}">${SEVL[x.severity]}</span><span class="sm mute">${esc(x.category)}</span>${w ? '<span class="chip okc">Waived</span>' : ''}</div>
     <h4>${esc(x.title)}</h4>${x.detail ? `<div class="sm">${esc(x.detail)}</div>` : ''}${suggestHtml(x)}
     <div class="ref">${x.refUrl && /^https:\/\//.test(x.refUrl) ? `<a href="${esc(x.refUrl)}" target="_blank" rel="noopener">${esc(x.ref)}</a>` : esc(x.ref)}</div>
     ${w ? `<div class="sm" style="margin-top:6px">Waived by ${uidName(w.uid)} on ${fmtD(w.at)}: “${esc(w.reason)}”${w.uid === S.me && !locked ? ' <button class="btn sm" data-unwaive="' + esc(x.id) + '">Withdraw waiver</button>' : ''}</div>` : (canWaive && x.severity !== 'info' ? `<div style="margin-top:8px"><button class="btn sm" data-waive="${esc(x.id)}">Waive with justification…</button></div>` : '')}
   </article>`; }).join('') : '<div class="empty okc">No findings. Every check passed.</div>'}
   <details style="margin-top:14px"><summary class="sm">Checks passed (${C.ev.passes.length})</summary><ul class="sm mute">${C.ev.passes.map(p => `<li>${esc(p)}</li>`).join('')}</ul></details>
   ${adv ? `<section class="zone" style="margin-top:16px"><h3>Claude's second opinion <span class="sm mute">(advisory, not scored · ${fmtD(adv.at)})</span></h3>${(adv.items || []).map(i => `<div style="margin-top:8px"><span class="chip ${i.severity === 'major' ? 'major' : 'minor'}">${esc(i.severity)}</span> <b>${esc(i.title)}</b><div class="sm">${esc(i.detail)}</div></div>`).join('') || '<p class="sm">No further concerns raised.</p>'}</section>` : ''}
   ${S.lib.watch.length ? `<section style="margin-top:16px"><h3>On the regulatory watch</h3>${S.lib.watch.filter(w => w.active !== false).map(w => `<div class="sm" style="margin-top:6px"><span class="chip ${w.status === 'pending' ? 'major' : 'minor'}">${esc(w.status)}</span> <b>${esc(w.title)}</b> — ${esc(w.effective || '')}. ${esc(w.detail || '')}</div>`).join('')}</section>` : ''}`;
  const b = $('#scan', el); if (b) b.onclick = () => { if (b.dataset.sure !== '1' && /edited/.test(ver.extracted.source || '')) { b.dataset.sure = '1'; b.textContent = 'Replace hand-edited data? Click again'; return; } rescan(aw, ver); };
  const b2 = $('#scan2', el); if (b2) b2.onclick = () => rescan(aw, ver);
  const a = $('#adv', el); if (a) a.onclick = () => advisory(aw, ver, a);
  $$('[data-waive]', el).forEach(btn => btn.onclick = () => waive(aw, ver, C, btn.dataset.waive));
  $$('[data-unwaive]', el).forEach(btn => btn.onclick = async () => { try { await S.db.doc(`signoffs/${S.me}/acts/${safeId(aw.id + '__v' + ver.v + '__w__' + btn.dataset.unwaive)}`).delete(); } catch (e) { toast(dbErr(e), true); } });
}
const READING = {};
function paintReading(key) { const el = document.getElementById('readstep'); if (el && el.dataset.key === key) el.textContent = READING[key].step || ''; }
async function rescan(aw, ver) {
  const key = aw.id + ':' + ver.v; if (READING[key] && READING[key].busy) return;
  READING[key] = { busy: true, step: 'Loading the original file…', started: Date.now() }; route(true);
  const vdoc = S.db.doc(`artworks/${aw.id}/versions/v${ver.v}`);
  try {
    const x = await readArtwork(await sourcesForVersion(ver), aw, t => { READING[key].step = t; paintReading(key); });
    READING[key].step = 'Saving…'; paintReading(key);
    await vdoc.update({ extracted: x, lastRead: { ok: true, at: now(), by: S.me, textLayer: !!x.readWith?.textLayer, sections: x.readWith?.sections || 0, sectionsRead: x.readWith?.sectionsRead || 0, problems: (x.readWith?.problems || []).slice(0, 5) } });
    ver.extracted = x; await writeSummary(aw, ver);
    READING[key] = { busy: false, done: true };
    toast(x.readWith?.problems?.length ? 'Artwork read, with some sections skipped — see the note on the Findings tab.' : 'Artwork read. Findings updated.');
  } catch (e) {
    const msg = errText(e); READING[key] = { busy: false, error: msg, step: READING[key].step };
    try { await vdoc.update({ lastRead: { ok: false, at: now(), by: S.me, step: READING[key].step || '', error: msg } }); } catch (x) { }
  }
  route(true);
}
async function advisory(aw, ver, btn) {
  btn.disabled = true; btn.textContent = 'Reviewing…';
  try {
    const n = await maxImages();
    const prompt = `You are a senior food regulatory reviewer in India (FSSAI Labelling & Display Regs 2020, Advertising & Claims Regs 2018, Legal Metrology, ASCI code). A rule engine has already checked arithmetic, %RDA, listed claims, ingredients and mandatory fields. Look only for what a rule engine misses: misleading imagery or serving suggestions without a disclaimer, front-of-pack vs back-of-pack contradictions, text too small or low contrast, ambiguous claims, child-directed messaging, missing qualifiers, additive class names missing before INS numbers, and space for upcoming front-of-pack warning labels. Be specific and brief. Do not repeat these existing findings: ${JSON.stringify(computeVersion(aw, ver).ev.findings.map(f => f.title)).slice(0, 4000)}.
Label data read from the artwork: ${JSON.stringify(ver.extracted).slice(0, 12000)}
Return ONLY JSON: {"items":[{"severity":"major"|"minor","title":string,"detail":string}]} with at most 10 items.`;
    const r = await S.sample.json(prompt, { images: n ? (await blobsForVersion(ver)).slice(0, n) : undefined, modelTier: 'complex' });
    const items = (Array.isArray(r?.items) ? r.items : []).slice(0, 10).map(i => ({ severity: i.severity === 'major' ? 'major' : 'minor', title: String(i.title || '').slice(0, 200), detail: String(i.detail || '').slice(0, 800) }));
    await S.db.doc(`artworks/${aw.id}/versions/v${ver.v}`).update({ advisory: { at: now(), by: S.me, items } });
  } catch (e) { toast(e.code === 'rate_limited' ? 'Too many requests — try again in a minute.' : (e.message || e.code), true); btn.disabled = false; btn.textContent = 'Ask Claude for a second opinion'; }
}
function waive(aw, ver, C, fid) {
  const f = C.ev.findings.find(x => x.id === fid);
  modal(`<h2>Waive finding</h2><p class="sm"><b>${esc(f.title)}</b><br>${esc(f.detail)}</p><p class="sm mute">A waiver is recorded under your name, tied to this exact version and label data. It counts only while you are in Regulatory Affairs and is void if the label data changes.</p>
   <div class="fld"><label for="wr">Justification (min. 20 characters, cite the document or approval reference)</label><textarea id="wr" maxlength="1000"></textarea></div>
   <div class="row" style="margin-top:12px"><button class="btn pri" id="wok">Record waiver</button><button class="btn" data-close>Cancel</button></div>`);
  $('#wok').onclick = async () => {
    const r = $('#wr').value.trim(); if (r.length < 20) { $('#wr').focus(); return; }
    try { await S.db.doc(`signoffs/${S.me}/acts/${safeId(aw.id + '__v' + ver.v + '__w__' + fid)}`).set({ type: 'waiver', aw: aw.id, v: ver.v, finding: fid, title: f.title, severity: f.severity, reason: r, dataHash: C.dh, dept: myRole()?.dept || null, at: now() }); closeModal(); }
    catch (e) { toast(dbErr(e), true); }
  };
}

/* ---------- label data editor ---------- */
const FIELDS = [['productName', 'Name of the food'], ['physicalState', 'Physical state', 'sel', ['', 'solid', 'liquid']], ['servingSize', 'Serving size (number)', 'num'], ['servingUnit', 'Serving unit', 'sel', ['', 'g', 'ml']], ['vegMark', 'Veg / non-veg mark', 'sel', ['unclear', 'veg', 'nonveg', 'none']], ['fssaiLogo', 'FSSAI logo present', 'sel', ['unclear', 'yes', 'no']], ['licenceNumbers', 'FSSAI licence number(s), comma separated', 'list'], ['netQuantity', 'Net quantity'], ['mrp', 'MRP'], ['consumerCare', 'Consumer care details'], ['manufacturerAddress', 'Manufacturer / packer / brand owner name & address', 'area'], ['mfgDate', 'Date of manufacture / packing'], ['bestBefore', 'Best before / use by'], ['batch', 'Batch / lot number'], ['countryOfOrigin', 'Country of origin'], ['storage', 'Storage instructions'], ['instructions', 'Instructions for use'], ['allergenStatement', 'Allergen declaration', 'area'], ['ingredientsText', 'Ingredient statement (as printed)', 'area'], ['ingredients', 'Ingredients, one per line (incl. sub-ingredients)', 'lines'], ['claims', 'Claims, one per line', 'lines'], ['allText', 'All text on the artwork', 'area']];
function tabData(el, aw, ver, C, locked) {
  const x = ver.extracted || { nutrition: [] };
  const rows = (x.nutrition || []).length ? x.nutrition : E.NUTRIENT_LIST.slice(0, 13).map(k => ({ nutrient: k, label: E.NUTRIENTS[k].label, unit: E.NUTRIENTS[k].unit }));
  const inp = ([k, l, t, opts]) => { let val = x[k]; if (k === 'fssaiLogo' && typeof val === 'boolean') val = val ? 'yes' : 'no'; const dis = locked ? 'disabled' : ''; let c;
    if (t === 'sel') c = `<select id="d_${k}" ${dis}>${opts.map(o => `<option ${String(val ?? '') === o ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
    else if (t === 'bool') c = `<label class="row"><input type="checkbox" id="d_${k}" ${val ? 'checked' : ''} ${dis}> Yes</label>`;
    else if (t === 'area' || t === 'lines') c = `<textarea id="d_${k}" ${dis}>${esc(t === 'lines' ? (val || []).join('\n') : val || '')}</textarea>`;
    else c = `<input id="d_${k}" ${t === 'num' ? 'inputmode="decimal"' : ''} value="${esc(t === 'list' ? (val || []).join(', ') : val ?? '')}" ${dis}>`;
    return `<div class="fld ${t === 'area' || t === 'lines' ? 'wide' : ''}"><label for="d_${k}">${esc(l)}</label>${c}</div>`; };
  el.innerHTML = `${locked ? '<div class="zone sm" style="margin-bottom:12px">This version is locked (released or superseded). Upload a new version to change it.</div>' : '<div class="zone sm" style="margin-bottom:12px">Check every value against the artwork. Saving changes the data fingerprint, so any votes already cast on this version stop counting and must be cast again.</div>'}
  <h3>Nutrition information</h3><div class="scroll"><table class="ntab"><thead><tr><th>Nutrient</th><th>Label as printed</th><th class="n">Per 100</th><th class="n">Per serve</th><th class="n">% RDA</th><th>Unit</th><th></th></tr></thead><tbody id="nrows">
  ${rows.map(r => nrow(r, locked)).join('')}</tbody></table></div>
  ${locked ? '' : '<button class="btn sm" id="addn" style="margin-top:8px">+ Add row</button>'}
  <h3 style="margin-top:20px">Declarations and text</h3><div class="form" style="margin-top:10px">${FIELDS.map(inp).join('')}</div>
  ${locked ? '' : '<div class="row" style="margin-top:16px;position:sticky;bottom:0;background:var(--bg);padding:10px 0"><button class="btn pri" id="save">Save label data and re-check</button><span class="sm mute" id="smsg"></span></div>'}`;
  if (locked) return;
  el.addEventListener('input', () => { S.dirty = true; });
  $('#addn', el).onclick = () => { $('#nrows', el).insertAdjacentHTML('beforeend', nrow({}, false)); S.dirty = true; };
  el.addEventListener('click', e => { if (e.target.matches('[data-deln]')) { e.target.closest('tr').remove(); S.dirty = true; } });
  $('#save', el).onclick = async () => {
    const nx = { ...x, nutrition: $$('#nrows tr', el).map(tr => { const g = n => tr.querySelector(`[data-k=${n}]`).value; return { nutrient: g('nutrient') || null, label: g('label'), per100: E.num(g('per100')), perServe: E.num(g('perServe')), pctRDA: E.num(g('pctRDA')), unit: g('unit') }; }).filter(r => r.nutrient || r.label) };
    FIELDS.forEach(([k, , t]) => { const i = $('#d_' + k, el); if (t === 'bool') nx[k] = i.checked; else if (t === 'num') nx[k] = E.num(i.value); else if (t === 'list') nx[k] = i.value.split(',').map(s => s.trim()).filter(Boolean); else if (t === 'lines') nx[k] = i.value.split('\n').map(s => s.trim()).filter(Boolean); else nx[k] = i.value.trim() || null; });
    if (!nx.ingredients?.length && nx.ingredientsText) nx.ingredients = nx.ingredientsText.split(/[,;]/).map(s => s.trim()).filter(Boolean);
    nx.source = (x.source && !String(x.source).includes('edited') ? x.source + ', ' : '') + 'edited by hand'; nx.editedBy = S.me; nx.editedAt = now();
    try { await S.db.doc(`artworks/${aw.id}/versions/v${ver.v}`).update({ extracted: nx }); ver.extracted = nx; await writeSummary(aw, ver); S.dirty = false; S.tab = 'findings'; toast('Saved. Findings re-checked.'); route(); }
    catch (e) { toast(dbErr(e), true); }
  };
}
function nrow(r, locked) {
  const dis = locked ? 'disabled' : '';
  return `<tr><td><select data-k="nutrient" ${dis}><option value="">other</option>${E.NUTRIENT_LIST.map(k => `<option value="${k}" ${r.nutrient === k ? 'selected' : ''}>${E.NUTRIENTS[k].label}</option>`).join('')}</select></td><td><input data-k="label" value="${esc(r.label || '')}" ${dis}></td><td><input data-k="per100" inputmode="decimal" value="${esc(r.per100 ?? '')}" ${dis}></td><td><input data-k="perServe" inputmode="decimal" value="${esc(r.perServe ?? '')}" ${dis}></td><td><input data-k="pctRDA" inputmode="decimal" value="${esc(r.pctRDA ?? '')}" ${dis}></td><td><input data-k="unit" value="${esc(r.unit || '')}" style="width:70px" ${dis}></td><td>${locked ? '' : '<button class="btn sm" data-deln aria-label="Remove row">✕</button>'}</td></tr>`;
}

/* ---------- approvals ---------- */
function tabApprovals(el, aw, ver, C, locked) {
  const st = C.st, c = cfg(), r = myRole(), dh = C.dh;
  const myVote = (S.acts[S.me] || []).find(a => a.type === 'vote' && a.aw === aw.id && a.v === ver.v);
  const gateOK = C.sc && C.sc.counts.critical === 0 && C.sc.score >= c.minScore;
  const canRelease = st.code === 'ready' && S.admin && r?.dept === 'regulatory' && !C.rel && dh;
  el.innerHTML = `
  ${C.rel ? `<div class="zone" style="margin-bottom:14px"><b class="okc">Released for print</b> by ${uidName(C.rel.by)} on ${fmtD(C.rel.at)} at score ${esc(C.rel.score)}. Print vendors' files can be checked under <a href="#verify">Verify print file</a>.</div>` : ''}
  ${canRelease ? `<div class="zone" style="margin-bottom:14px"><b>${byVotes() ? `${st.approvals} approvals (needed ${c.minVotes || 4})` : 'All departments have approved'} and the score passes the gate.</b><p class="sm">Releasing locks this version and records its file fingerprints for print verification.</p><button class="btn ok" id="rel">Release version ${ver.v} for print</button></div>` : ''}
  ${st.code === 'ready' && !canRelease && !C.rel ? '<div class="zone sm" style="margin-bottom:14px">Ready for release. A Regulatory head with Editor access releases it.</div>' : ''}
  ${byVotes() ? `<div class="zone sm" style="margin-bottom:12px"><b>Rule:</b> score at least ${esc(c.minScore)} with no critical findings, and at least <b>${esc(c.minVotes || 4)}</b> approvals from the team. <b>${st.approvals || 0}</b> so far${st.votesNeeded ? ` — ${st.votesNeeded} more needed` : ''}.${!gateOK && C.sc ? ' The score gate is not met yet.' : ''}</div>` : ''}
  ${!byVotes() && !C.rel && st.code !== 'ready' && st.missing.length ? `<p class="sm mute">Still needed: ${st.missing.map(d => esc(DEPTS[d] || d)).join(', ')}.${!gateOK && C.sc ? ' The score gate is not met yet.' : ''}</p>` : ''}
  ${voteDepts().map(d => { const b = st.byDept[d] || { approve: [], changes: [], reject: [] }; const valid = [...b.approve, ...b.changes, ...b.reject]; const inval = st.invalid.filter(i => i.act.dept === d && i.act.v === ver.v);
   const mine = r?.dept === d && !locked; const list = (c.checklists || {})[d] || [];
   return `<div class="dept ${b.approve.length && !b.changes.length && !b.reject.length ? 'done' : ''}"><div class="row" style="justify-content:space-between"><h3>${esc(DEPTS[d] || d)}</h3><span class="sm ${b.reject.length ? 'critical' : b.changes.length ? 'major' : b.approve.length ? 'okc' : 'mute'}">${b.reject.length ? 'Rejected' : b.changes.length ? 'Changes requested' : b.approve.length ? 'Approved' : 'Awaiting vote'}</span></div>
    ${valid.map(a => voteLine(a)).join('')}${inval.map(i => voteLine(i.act, i.why)).join('')}
    ${mine ? `<form class="vf" data-d="${d}" style="margin-top:10px;border-top:1px solid var(--line);padding-top:10px"><div class="sm" style="font-weight:600">Your vote${myVote ? ' (replaces your previous vote)' : ''}</div>
      ${list.map((t, i) => `<label class="row sm" style="margin-top:6px;flex-wrap:nowrap;align-items:flex-start"><input type="checkbox" data-ci="${i}" style="flex:none;margin-top:2px"> ${esc(t)}</label>`).join('')}
      <textarea data-cm placeholder="Comment (required for changes or rejection)" style="margin-top:8px;min-height:60px" maxlength="2000"></textarea>
      <div class="row" style="margin-top:8px"><button type="button" class="btn ok sm" data-dec="approve" ${(byVotes() || d === 'regulatory' || d === 'qc') && !gateOK ? 'disabled title="Score gate not met or critical findings open"' : ''}>Approve</button><button type="button" class="btn sm" data-dec="changes">Request changes</button><button type="button" class="btn bad sm" data-dec="reject">Reject</button><span class="sm mute" data-msg></span></div>
      ${(byVotes() || d === 'regulatory' || d === 'qc') && !gateOK ? '<p class="sm mute">Approval opens once there are no open critical findings and the score is at least ' + c.minScore + '.</p>' : ''}</form>` : ''}
   </div>`; }).join('')}
  ${!r ? '<p class="sm mute">You are not on a team, so you cannot vote. <a href="#team">Request a team</a>.</p>' : (!byVotes() && !c.requiredDepts.includes(r.dept) ? '<p class="sm mute">Your team is not a required approver in the current workflow.</p>' : '')}`;
  $$('.vf', el).forEach(f => $$('[data-dec]', f).forEach(b => b.onclick = async () => {
    const dec = b.dataset.dec, checks = $$('[data-ci]', f).map(i => i.checked), cm = $('[data-cm]', f).value.trim(), m = $('[data-msg]', f);
    if (dec === 'approve' && checks.some(x => !x)) { m.textContent = 'Tick every checklist item to approve.'; return; }
    if (dec !== 'approve' && cm.length < 5) { m.textContent = 'Add a comment explaining what to change.'; return; }
    if (!dh) { m.textContent = 'Still fingerprinting the data — try again in a second.'; return; }
    const key = safeId(aw.id + '__v' + ver.v + '__vote');
    const prev = (S.acts[S.me] || []).find(a => a.id === key);
    const hist = prev ? [...(prev.history || []).slice(-19), { decision: prev.decision, comment: prev.comment, at: prev.at, dataHash: prev.dataHash }] : [];
    b.disabled = true;
    try { await S.db.doc(`signoffs/${S.me}/acts/${key}`).set({ type: 'vote', aw: aw.id, v: ver.v, dept: f.dataset.d, decision: dec, comment: cm, checklist: ((c.checklists || {})[f.dataset.d] || []).map((t, i) => ({ t, ok: checks[i] })), dataHash: dh, score: C.sc ? C.sc.score : null, at: now(), history: hist }); await S.db.doc('artworks/' + aw.id).update({ updatedAt: now() }); toast('Vote recorded.'); }
    catch (e) { m.textContent = dbErr(e); b.disabled = false; }
  }));
  const rb = $('#rel', el); if (rb) rb.onclick = async () => {
    rb.disabled = true;
    const rec = { aw: aw.id, v: ver.v, by: S.me, dataHash: dh, fileHashes: (ver.files || []).map(f => f.sha256), score: C.sc.score, at: now(), name: aw.name, sku: aw.sku || '' };
    try { await S.db.doc(`signoffs/${S.me}/acts/${safeId(aw.id + '__v' + ver.v + '__release')}`).set({ type: 'release', ...rec }); await S.db.doc(`releases/${aw.id}__v${ver.v}`).set(rec); await S.db.doc('artworks/' + aw.id).update({ updatedAt: now() }); toast('Released for print.'); }
    catch (e) { toast(dbErr(e), true); rb.disabled = false; }
  };
}
function voteLine(a, why) {
  const cls = a.decision === 'approve' ? 'okc' : a.decision === 'reject' ? 'critical' : 'major';
  return `<div class="vote ${why ? 'bad' : ''}"><b class="${cls}">${a.decision === 'approve' ? 'Approved' : a.decision === 'reject' ? 'Rejected' : 'Changes requested'}</b> ${uidName(a.uid)}${roleTitle(a.uid) ? ` <span class="sm">(${esc(roleTitle(a.uid))})</span>` : ''} <span class="sm mute">${fmtD(a.at)}</span>${a.comment ? `<span class="sm">“${esc(a.comment)}”</span>` : ''}${why ? `<span class="sm mute" style="text-decoration:none">(does not count: ${esc(why)})</span>` : ''}</div>`;
}
function tabHistory(el, aw) {
  const acts = allActs(a => a.aw === aw.id).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  el.innerHTML = `<h3>Versions</h3><div class="scroll"><table class="stack"><thead><tr><th>Version</th><th>Uploaded by</th><th>When</th><th>Files</th><th class="n">Score now</th></tr></thead><tbody>
  ${S.versions.slice().reverse().map(v => { const C = computeVersion(aw, v); return `<tr><td>v${v.v}${C.rel ? ' <span class="chip okc">released</span>' : ''}</td><td>${uidName(v.createdBy)}</td><td class="sm">${fmtD(v.createdAt)}</td><td class="sm">${(v.files || []).map(f => esc(f.name)).join(', ')}</td><td class="n">${C.sc ? C.sc.score : '—'}</td></tr>`; }).join('')}</tbody></table></div>
  <h3 style="margin-top:20px">Sign-off trail</h3><p class="sm mute">Votes, waivers and releases are written by each person into their own record, which nobody else, including the owner, can edit.</p>
  ${acts.length ? `<div class="scroll"><table class="stack"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Version</th><th>Detail</th></tr></thead><tbody>${acts.map(a => `<tr><td class="sm">${fmtD(a.at)}</td><td>${uidName(a.uid)}</td><td>${a.type === 'vote' ? esc((DEPTS[a.dept] || a.dept) + ': ' + a.decision) : a.type === 'waiver' ? 'Waived finding' : 'Released'}</td><td>v${esc(a.v)}</td><td class="sm">${esc(a.type === 'waiver' ? a.title + ' — ' + a.reason : a.comment || '')}${(a.history || []).length ? `<div class="mute">${a.history.length} earlier vote(s) replaced</div>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No sign-offs yet.</div>'}`;
}

/* ---------- library ---------- */
const LF = {
  rda: [['id', 'ID'], ['key', 'Nutrient', 'sel', ['', ...E.NUTRIENT_LIST]], ['name', 'Name'], ['value', 'Value', 'num'], ['unit', 'Unit'], ['mandatoryPct', '%RDA per serve must be declared', 'bool']],
  claims: [['id', 'ID'], ['claim', 'Claim'], ['check', 'Check type', 'sel', ['auto', 'manual']], ['nutrient', 'Nutrient', 'sel', ['', ...E.NUTRIENT_LIST]], ['basis', 'Basis', 'sel', ['per100', 'pctRDA100']], ['op', 'Operator', 'sel', ['<=', '<', '>=']], ['solid', 'Limit — solids (per 100 g)', 'num'], ['liquid', 'Limit — liquids (per 100 ml)', 'num'], ['unit', 'Unit (per100 basis)'], ['severity', 'Severity if manual', 'sel', ['major', 'critical', 'minor']], ['patterns', 'Wording patterns (one per line, regex allowed)', 'lines']],
  terms: [['id', 'ID'], ['term', 'Term'], ['title', 'Finding title'], ['patterns', 'Patterns (one per line, regex allowed)', 'lines'], ['severity', 'Severity', 'sel', ['major', 'critical', 'minor', 'info']], ['body', 'Body (FSSAI / ASCI / …)'], ['rule', 'What the rule requires', 'area']],
  ingredients: [['id', 'ID'], ['name', 'Name'], ['ins', 'INS number'], ['synonyms', 'Synonyms (one per line)', 'lines'], ['status', 'Status', 'sel', ['permitted', 'restricted', 'under_review', 'approval_needed', 'not_permitted']], ['limit', 'Limit / conditions'], ['nonVeg', 'Animal origin (non-veg)', 'bool'], ['labelStatement', 'Required label statement']],
  allergens: [['id', 'ID'], ['name', 'Allergen group'], ['keywords', 'Ingredient keywords (one per line)', 'lines']],
  mandatory: [['id', 'ID'], ['field', 'Label data field', 'sel', FIELDS.map(f => f[0]).concat(['nutrition'])], ['title', 'Declaration'], ['severity', 'Severity', 'sel', ['critical', 'major', 'minor']], ['appliesWhen', 'Applies when', 'sel', ['', 'imported']]],
  internal: [['id', 'ID'], ['title', 'Rule'], ['type', 'Type', 'sel', ['forbidden_term', 'required_text', 'nutrient_max', 'nutrient_min']], ['patterns', 'Patterns (one per line)', 'lines'], ['nutrient', 'Nutrient', 'sel', ['', ...E.NUTRIENT_LIST]], ['solid', 'Limit — solids per 100 g', 'num'], ['liquid', 'Limit — liquids per 100 ml', 'num'], ['severity', 'Severity', 'sel', ['major', 'critical', 'minor', 'info']]],
  watch: [['id', 'ID'], ['title', 'Change'], ['status', 'Status', 'sel', ['pending', 'notified', 'in force', 'closed']], ['effective', 'Effective date / timeline'], ['detail', 'What it means for artworks', 'area']]
};
const COMMON = [['exceptions', 'Ignore these phrases (one per line, regex allowed) — e.g. a mandatory disclaimer that contains the word', 'lines'], ['ref', 'Legal reference'], ['refUrl', 'Source URL (https)'], ['note', 'Note', 'area'], ['active', 'Active', 'bool']];
function libCols(k, e) {
  switch (k) {
    case 'rda': return [[e.name], [`${e.value} ${e.unit}`, 'n'], [e.mandatoryPct ? 'Yes' : '']];
    case 'claims': return [[e.claim], [e.check === 'manual' ? 'Manual evidence' : `${E.NUTRIENTS[e.nutrient]?.label || e.nutrient} ${e.op || '<='} ${e.solid ?? '—'} / ${e.liquid ?? '—'} ${e.basis === 'pctRDA100' ? '% RDA' : e.unit || ''}`]];
    case 'terms': return [[e.term], [e.severity], [e.body]];
    case 'ingredients': return [[e.name + (e.ins ? ' (INS ' + e.ins + ')' : '')], [String(e.status || '').replace('_', ' ')], [e.limit || (e.nonVeg ? 'Animal origin' : '')]];
    case 'allergens': return [[e.name], [(e.keywords || []).join(', ')]];
    case 'mandatory': return [[e.title], [e.severity], [e.appliesWhen || 'always']];
    case 'internal': return [[e.title], [e.type], [e.severity]];
    case 'watch': return [[e.title], [e.status], [e.effective]];
  }
  return [];
}
const LIBHEAD = { rda: ['Nutrient', 'Reference value', '%RDA mandatory'], claims: ['Claim', 'Condition (solid / liquid)'], terms: ['Term', 'Severity', 'Body'], ingredients: ['Ingredient', 'Status', 'Limit / note'], allergens: ['Group', 'Keywords'], mandatory: ['Declaration', 'Severity', 'Applies'], internal: ['Rule', 'Type', 'Severity'], watch: ['Change', 'Status', 'Effective'] };
function viewLib(v) {
  const k = S.libTab, items = k === 'proposals' || k === 'import' ? [] : (S.lib[k] || []);
  const q = (S.lq || '').toLowerCase();
  const shown = items.filter(e => !q || JSON.stringify(e).toLowerCase().includes(q)).sort((a, b) => String(a.name || a.claim || a.term || a.title || a.id).localeCompare(String(b.name || b.claim || b.term || b.title || b.id)));
  const ver = items.filter(e => e.verified).length;
  const openP = S.proposals.filter(p => p.status === 'open').length;
  v.innerHTML = `<h1>Regulatory library</h1><p class="mute" style="max-width:72ch">Every check the scanner runs reads its limits from here. Regulatory heads (Editors) change entries directly; everyone else proposes changes for a head to approve. Entries marked <b>unverified</b> came from secondary sources and must be checked against the Gazette text before you rely on them.</p>
  <div class="sub">${LIBS.map(([kk, l]) => `<button aria-pressed="${k === kk}" data-l="${kk}">${l} <span class="mute">${(S.lib[kk] || []).length}</span></button>`).join('')}<button aria-pressed="${k === 'proposals'}" data-l="proposals">Proposals${openP ? ` <b>${openP}</b>` : ''}</button><button aria-pressed="${k === 'import'}" data-l="import">Import from notification</button></div>
  <div id="libc"></div>`;
  $$('[data-l]', v).forEach(b => b.onclick = () => { S.libTab = b.dataset.l; viewLib(v); fillNames(); });
  const c = $('#libc', v);
  if (k === 'proposals') return libProposals(c);
  if (k === 'import') return libImport(c);
  c.innerHTML = `<div class="row" style="justify-content:space-between"><div class="row"><span class="chip ${ver === items.length && items.length ? 'okc' : 'major'}">${ver}/${items.length} verified</span>${k === 'internal' ? '<span class="sm mute">Your company\'s own guidelines (e.g. FSAN or brand rules) — applied on top of the law.</span>' : ''}</div>
   <div class="row"><input id="lq" placeholder="Search" value="${esc(S.lq || '')}" style="max-width:220px"><button class="btn pri sm" id="ladd">${S.admin ? '+ Add entry' : '+ Propose entry'}</button></div></div>
   ${shown.length ? `<div class="scroll" style="margin-top:10px"><table class="stack"><thead><tr>${LIBHEAD[k].map(h => `<th>${h}</th>`).join('')}<th>Source</th><th>Verified</th><th></th></tr></thead><tbody>
   ${shown.map(e => `<tr style="${e.active === false ? 'opacity:.5' : ''}">${libCols(k, e).map(([t, cl]) => `<td class="${cl || ''}">${esc(t)}</td>`).join('')}<td class="sm">${e.refUrl && /^https:\/\//.test(e.refUrl) ? `<a href="${esc(e.refUrl)}" target="_blank" rel="noopener">${esc(e.ref || 'source')}</a>` : esc(e.ref || '')}</td><td class="sm">${e.verified ? `<span class="okc">✓</span> ${e.verifiedBy ? uidName(e.verifiedBy) : ''} ${e.verifiedOn ? esc(e.verifiedOn.slice(0, 10)) : ''}` : '<span class="major">unverified</span>'}</td><td><button class="btn sm" data-ed="${esc(e.id)}">${S.admin ? 'Edit' : 'Propose change'}</button></td></tr>`).join('')}</tbody></table></div>` : `<div class="empty" style="margin-top:10px">${items.length ? 'No entries match.' : k === 'internal' ? 'No company rules yet. Add your internal guideline rules (forbidden words, required statements, nutrient caps).' : 'This list is empty.'}</div>`}`;
  $('#lq', c).oninput = e => { S.lq = e.target.value; const p = e.target.selectionStart; viewLib(v); fillNames(); const i = $('#lq'); i.focus(); i.setSelectionRange(p, p); };
  $('#ladd', c).onclick = () => libEdit(k, null);
  $$('[data-ed]', c).forEach(b => b.onclick = () => libEdit(k, items.find(e => e.id === b.dataset.ed)));
}
function libEdit(k, e) {
  const fields = [...LF[k], ...COMMON]; const x = e || { active: true };
  modal(`<h2>${e ? (S.admin ? 'Edit' : 'Propose change to') : (S.admin ? 'Add' : 'Propose')} ${esc(LIBS.find(l => l[0] === k)[1].toLowerCase())} entry</h2>
   <div class="form" style="margin-top:12px">${fields.map(([f, l, t, o]) => { const val = x[f]; const id = 'lf_' + f;
     const ctl = t === 'sel' ? `<select id="${id}">${o.map(op => `<option ${String(val ?? '') === op ? 'selected' : ''}>${esc(op)}</option>`).join('')}</select>` : t === 'bool' ? `<label class="row"><input type="checkbox" id="${id}" ${val || (f === 'active' && val === undefined) ? 'checked' : ''}> Yes</label>` : t === 'lines' || t === 'area' ? `<textarea id="${id}">${esc(t === 'lines' ? (val || []).join('\n') : val || '')}</textarea>` : `<input id="${id}" value="${esc(val ?? '')}" ${f === 'id' && e ? 'disabled' : ''}>`;
     return `<div class="fld ${t === 'lines' || t === 'area' ? 'wide' : ''}"><label for="${id}">${esc(l)}</label>${ctl}</div>`; }).join('')}
    ${S.admin ? `<div class="fld wide"><label><input type="checkbox" id="lf_verified" ${x.verified ? 'checked' : ''}> I have checked this entry against the official Gazette / regulation text</label></div>` : `<div class="fld wide"><label for="lf_reason">Why (cite the notification)</label><textarea id="lf_reason"></textarea></div>`}
   </div><div class="row" style="margin-top:14px"><button class="btn pri" id="lsave">${S.admin ? 'Save' : 'Submit proposal'}</button>${e ? `<button class="btn bad" id="ldel">${S.admin ? 'Delete' : 'Propose deletion'}</button>` : ''}<button class="btn" data-close>Cancel</button><span id="lmsg" class="sm critical"></span></div>`);
  const read = () => { const o = e ? { ...e } : {}; fields.forEach(([f, , t]) => { const i = $('#lf_' + f); if (t === 'bool') o[f] = i.checked; else if (t === 'num') o[f] = i.value.trim() === '' ? null : E.num(i.value); else if (t === 'lines') o[f] = i.value.split('\n').map(s => s.trim()).filter(Boolean); else o[f] = i.value.trim(); }); if (e) o.id = e.id; return o; };
  $('#lsave').onclick = async () => {
    const o = read(); if (!o.id || !/^[A-Za-z0-9_\-.]+$/.test(o.id)) { $('#lmsg').textContent = 'ID is required: letters, digits, - _ . only.'; return; }
    if (o.refUrl && !/^https:\/\//.test(o.refUrl)) { $('#lmsg').textContent = 'Source URL must start with https://'; return; }
    if (k === 'claims' && o.check === 'auto' && !o.nutrient) { $('#lmsg').textContent = 'Automatic claims need a nutrient.'; return; }
    if (k === 'claims' && o.check !== 'manual') delete o.check;
    try {
      if (S.admin) { const vf = $('#lf_verified').checked; o.verified = vf; if (vf && !x.verified) { o.verifiedBy = S.me; o.verifiedOn = now(); } else if (vf) { o.verifiedBy = x.verifiedBy || S.me; o.verifiedOn = x.verifiedOn || now(); } o.updatedBy = S.me; o.updatedAt = now(); await S.db.doc(k + '/' + o.id).set(o); }
      else { const why = $('#lf_reason').value.trim(); if (why.length < 10) { $('#lmsg').textContent = 'Explain the change (min. 10 characters).'; return; } o.verified = false; await S.db.collection('proposals').doc(newId('p')).set({ kind: k, action: 'upsert', target: o.id, data: o, reason: why, by: S.me, at: now(), status: 'open' }); toast('Proposal sent to Regulatory heads.'); }
      closeModal();
    } catch (er) { $('#lmsg').textContent = dbErr(er); }
  };
  const d = $('#ldel'); if (d) d.onclick = async () => {
    try {
      if (S.admin) { if (d.dataset.sure !== '1') { d.dataset.sure = '1'; d.textContent = 'Click again to delete'; return; } await S.db.doc(k + '/' + e.id).delete(); }
      else { const why = $('#lf_reason').value.trim(); if (why.length < 10) { $('#lmsg').textContent = 'Explain why it should be removed.'; return; } await S.db.collection('proposals').doc(newId('p')).set({ kind: k, action: 'delete', target: e.id, data: null, reason: why, by: S.me, at: now(), status: 'open' }); toast('Deletion proposed.'); }
      closeModal();
    } catch (er) { $('#lmsg').textContent = dbErr(er); }
  };
}
function libProposals(c) {
  const ps = S.proposals;
  c.innerHTML = ps.length ? ps.map(p => `<div class="panel" style="margin-bottom:10px"><div class="row" style="justify-content:space-between"><div><span class="chip ${p.status === 'open' ? 'major' : p.status === 'applied' ? 'okc' : 'info'}">${esc(p.status)}</span> <b>${esc(p.action === 'delete' ? 'Delete' : 'Add / change')} ${esc(p.kind)} · ${esc(p.target)}</b></div><span class="sm mute">${uidName(p.by)} · ${fmtD(p.at)}</span></div>
   <p class="sm">${esc(p.reason || '')}</p>${p.data ? `<details><summary class="sm">Proposed entry</summary><pre class="sm scroll">${esc(JSON.stringify(p.data, null, 1))}</pre></details>` : ''}
   ${p.status === 'open' && S.admin ? `<div class="row" style="margin-top:8px"><button class="btn ok sm" data-ap="${esc(p.id)}">Apply to library</button><button class="btn sm" data-rj="${esc(p.id)}">Decline</button></div>` : ''}${p.decidedBy ? `<p class="sm mute">Decided by ${uidName(p.decidedBy)} on ${fmtD(p.decidedAt)}</p>` : ''}</div>`).join('') : '<div class="empty">No proposals.</div>';
  $$('[data-ap]', c).forEach(b => b.onclick = async () => { const p = S.proposals.find(x => x.id === b.dataset.ap); if (!LIBS.some(l => l[0] === p.kind)) return; try { if (p.action === 'delete') await S.db.doc(p.kind + '/' + safeId(p.target)).delete(); else await S.db.doc(p.kind + '/' + safeId(p.target)).set({ ...p.data, id: safeId(p.target), verified: false, updatedBy: S.me, updatedAt: now(), proposedBy: p.by }); await S.db.doc('proposals/' + p.id).update({ status: 'applied', decidedBy: S.me, decidedAt: now() }); toast('Applied. The entry is marked unverified until someone checks it against the Gazette.'); } catch (e) { toast(dbErr(e), true); } });
  $$('[data-rj]', c).forEach(b => b.onclick = async () => { try { await S.db.doc('proposals/' + b.dataset.rj).update({ status: 'declined', decidedBy: S.me, decidedAt: now() }); } catch (e) { toast(dbErr(e), true); } });
}
function libImport(c) {
  c.innerHTML = `<div class="panel"><h3>Turn a notification into library entries</h3><p class="sm mute">Paste the text of an FSSAI Gazette notification, amendment, advisory or ASCI guideline. Claude drafts entries; nothing goes live until a Regulatory head applies each one, and every imported entry starts as unverified.</p>
  ${S.sample ? '' : '<p class="sm critical">Claude is not available in this view.</p>'}
  <div class="form"><div class="fld"><label for="ik">Library list</label><select id="ik">${LIBS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div><div class="fld"><label for="iref">Reference (notification name, date)</label><input id="iref"></div><div class="fld"><label for="iurl">Source URL (https)</label><input id="iurl"></div>
  <div class="fld wide"><label for="itx">Notification text</label><textarea id="itx" style="min-height:200px" maxlength="60000"></textarea></div></div>
  <div class="row" style="margin-top:10px"><button class="btn pri" id="igo" ${S.sample ? '' : 'disabled'}>Draft entries</button><span class="sm mute" id="imsg"></span></div><div id="iout"></div></div>`;
  $('#igo', c).onclick = async () => {
    const k = $('#ik').value, tx = $('#itx').value.trim(), ref = $('#iref').value.trim(), url = $('#iurl').value.trim();
    if (tx.length < 40) { $('#imsg').textContent = 'Paste the notification text first.'; return; }
    $('#igo').disabled = true; $('#imsg').textContent = 'Reading…';
    try {
      const shape = '{' + LF[k].map(([f, l, t, o]) => `"${f}": ${t === 'num' ? 'number|null' : t === 'bool' ? 'boolean' : t === 'lines' ? '[string]' : t === 'sel' ? o.map(x => JSON.stringify(x)).join('|') : 'string'} /* ${l} */`).join(', ') + ', "ref": string, "note": string}';
      const r = await S.sample.json(`From this Indian food-regulation text, extract every item that belongs in a "${LIBS.find(l => l[0] === k)[1]}" list used to check packaging artwork. Use only what the text states; do not add outside knowledge. ids: lowercase letters, digits and underscores. Patterns are case-insensitive regular expressions matching how the wording appears on packs. Return ONLY JSON {"entries":[${shape}]}.\n\nTEXT:\n${tx.slice(0, 50000)}`, { modelTier: 'complex' });
      const ents = (Array.isArray(r?.entries) ? r.entries : []).slice(0, 50).map(e => ({ ...e, id: safeId(String(e.id || newId('x')).toLowerCase()), ref: ref || e.ref || '', refUrl: /^https:\/\//.test(url) ? url : '', verified: false, active: true }));
      $('#imsg').textContent = ents.length + ' draft entries. Untick any you do not want.';
      $('#iout', c).innerHTML = ents.length ? `<div class="scroll" style="margin-top:10px"><table><tbody>${ents.map((e, i) => `<tr><td><input type="checkbox" data-ii="${i}" checked></td><td><b>${esc(e.name || e.claim || e.term || e.title || e.id)}</b><pre class="sm" style="white-space:pre-wrap">${esc(JSON.stringify(e, null, 1))}</pre></td></tr>`).join('')}</tbody></table></div><button class="btn pri" id="isub">Create ${ents.length} proposals</button>` : '';
      const s = $('#isub', c); if (s) s.onclick = async () => { s.disabled = true; let n = 0; for (const cb of $$('[data-ii]', c)) { if (!cb.checked) continue; const e = ents[+cb.dataset.ii]; try { await S.db.collection('proposals').doc(newId('p')).set({ kind: k, action: 'upsert', target: e.id, data: e, reason: 'Imported from: ' + (ref || 'pasted notification'), by: S.me, at: now(), status: 'open' }); n++; } catch (er) { toast(dbErr(er), true); break; } } toast(n + ' proposals created.'); S.libTab = 'proposals'; route(); };
    } catch (e) { $('#imsg').textContent = e.message || e.code; }
    $('#igo').disabled = false;
  };
}

/* ---------- team & workflow ---------- */
function onceCol(path) { return new Promise((res, rej) => { let u = null, done = false; u = S.db.collection(path).onSnapshot(s => { if (done) return; done = true; res(s.docs.map(d => ({ id: d.id, ...d.data() }))); setTimeout(() => { try { u && u(); } catch (e) { } }, 0); }, e => { if (!done) { done = true; rej(e); } }); }); }
async function downloadBackup(btn) {
  btn.disabled = true; const old = btn.textContent;
  try {
    const out = { exportedAt: now(), app: BUILD, library: S.lib, roles: S.roles, releases: S.releases, proposals: S.proposals, artworks: [] };
    for (let i = 0; i < S.artworks.length; i++) { const a = S.artworks[i]; btn.textContent = `Exporting ${i + 1} of ${S.artworks.length}…`; let versions = []; try { versions = await onceCol(`artworks/${a.id}/versions`); } catch (e) { } out.artworks.push({ ...a, versions }); }
    const blob = new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }), url = URL.createObjectURL(blob), l = document.createElement('a');
    l.href = url; l.download = 'compliance-backup-' + new Date().toISOString().slice(0, 10) + '.json'; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast('Backup downloaded. Keep it somewhere safe (e.g. the shared drive).');
  } catch (e) { toast('Backup failed: ' + (e.message || e), true); } finally { btn.disabled = false; btn.textContent = old; }
}
function viewTeam(v) {
  const r = myRole(), c = cfg();
  const members = Object.entries(S.roles).sort((a, b) => String(a[1].dept).localeCompare(String(b[1].dept)));
  const myReq = S.rolereq.find(x => x.id === S.me);
  v.innerHTML = `<h1>Team &amp; workflow</h1>${S.admin ? `<div class="row" style="margin-top:8px"><button class="btn sm" id="bk_go">Download full backup</button><span class="sm mute">All artworks, versions, approvals and the library as one file. Do this weekly. Artwork files themselves stay in storage.</span></div>` : ''}
  <section class="panel" style="margin-top:16px"><h2>Your access</h2><p>${S.me ? (r ? `You are in <b>${esc(DEPTS[r.dept] || r.dept)}</b>${r.title ? ' as <b>' + esc(r.title) + '</b>' : r.head ? ' as head' : ''}.` : 'You are not assigned to a team, so you can read but not vote.') : 'Sign in to claude.ai to take part.'} ${S.admin ? 'You have Editor rights: you manage the team, workflow and library.' : ''}</p>
  ${S.me && !r ? `<div class="row"><select id="rq" style="max-width:280px">${Object.entries(DEPTS).map(([k, l]) => `<option value="${k}" ${myReq?.dept === k ? 'selected' : ''}>${l}</option>`).join('')}</select><input id="rqt" placeholder="Your role, e.g. QC Lead" maxlength="60" style="max-width:220px" value="${esc(myReq?.title || '')}"><button class="btn pri" id="rqb">${myReq ? 'Update request' : 'Request to join'}</button></div>${myReq ? '<p class="sm mute">Request pending with an admin.</p>' : ''}` : ''}</section>
  <section style="margin-top:22px"><div class="row" style="justify-content:space-between"><h2>Members (${members.length})</h2></div>
  ${S.admin ? `<div class="panel" style="margin-top:10px"><div class="row"><input id="us" placeholder="Search colleagues by name" style="max-width:320px"><select id="ud" style="max-width:240px">${Object.entries(DEPTS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select><label class="row sm"><input type="checkbox" id="uh"> Head</label></div><div id="ures" class="row" style="margin-top:8px"></div></div>` : ''}
  ${S.admin && S.rolereq.length ? `<div class="zone" style="margin-top:10px"><h3>Requests</h3>${S.rolereq.map(q => `<div class="row" style="margin-top:6px">${uidName(q.id)}${q.title ? ' (' + esc(q.title) + ')' : ''} → ${esc(DEPTS[q.dept] || q.dept)} <button class="btn ok sm" data-ok="${esc(q.id)}">Approve</button><button class="btn sm" data-no="${esc(q.id)}">Dismiss</button></div>`).join('')}</div>` : ''}
  ${members.length ? `<div class="scroll" style="margin-top:10px"><table class="stack"><thead><tr><th>Name</th><th>Role / title</th><th>Department</th><th>Head</th><th>Added</th>${S.admin ? '<th></th>' : ''}</tr></thead><tbody>${members.map(([uid, m]) => `<tr><td>${uidName(uid)}</td><td>${S.admin ? `<input data-ti="${esc(uid)}" value="${esc(m.title || '')}" placeholder="e.g. QC Lead" maxlength="60" style="min-width:140px">` : esc(m.title || '')}</td><td>${S.admin ? `<select data-dep="${esc(uid)}">${Object.entries(DEPTS).map(([k, l]) => `<option value="${k}" ${m.dept === k ? 'selected' : ''}>${l}</option>`).join('')}</select>` : esc(DEPTS[m.dept] || m.dept)}</td><td>${S.admin ? `<input type="checkbox" data-hd="${esc(uid)}" ${m.head ? 'checked' : ''}>` : m.head ? 'Yes' : ''}</td><td class="sm mute">${fmtD(m.at)}</td>${S.admin ? `<td><button class="btn sm" data-rm="${esc(uid)}">Remove</button></td>` : ''}</tr>`).join('')}</tbody></table></div><p class="sm mute">Each person belongs to one department, so one person cannot approve on behalf of two teams. ${SA ? 'Regulatory heads also need an Editor account (set under Login accounts) to release artworks and change the library.' : 'Regulatory heads also need Editor access on this artifact (set in Share) to release artworks and change the library.'}</p>` : '<div class="empty" style="margin-top:10px">No members yet. Admins add colleagues above.</div>'}</section>
  ${SA && S.admin ? '<section class="panel" style="margin-top:22px" id="accounts"></section>' : ''}
  <section class="panel" style="margin-top:22px"><h2>Workflow rules</h2>
   <div class="form" style="margin-top:10px"><div class="fld wide"><label>Approval rule</label><div class="row">
     <label class="row sm"><input type="radio" name="arule" value="votes" ${c.approvalRule === 'votes' ? 'checked' : ''} ${S.admin ? '' : 'disabled'}> Number of approvals: at least <input id="mv" inputmode="numeric" value="${esc(c.minVotes || 4)}" style="width:56px" ${S.admin ? '' : 'disabled'}> people approve (each person votes once)</label>
     <label class="row sm"><input type="radio" name="arule" value="departments" ${c.approvalRule !== 'votes' ? 'checked' : ''} ${S.admin ? '' : 'disabled'}> Every ticked department approves</label></div>
     <p class="sm mute">With either rule, the artwork must also score at least the minimum below with no critical findings.</p></div>
   <div class="fld wide"><label>Departments that must approve every version (department rule)</label><div class="row">${Object.entries(DEPTS).map(([k, l]) => `<label class="row sm"><input type="checkbox" data-rd="${k}" ${c.requiredDepts.includes(k) ? 'checked' : ''} ${S.admin ? '' : 'disabled'}> ${l}</label>`).join('')}</div></div>
   <div class="fld"><label for="ms">Minimum score to release</label><input id="ms" inputmode="numeric" value="${esc(c.minScore)}" ${S.admin ? '' : 'disabled'}></div>
   <div class="fld"><label><input type="checkbox" id="cca" ${c.creatorCanApprove ? 'checked' : ''} ${S.admin ? '' : 'disabled'}> Uploader may approve for departments other than Artwork</label></div>
   ${Object.entries(DEPTS).map(([k, l]) => `<div class="fld wide"><label for="cl_${k}">${l} checklist (one item per line)</label><textarea id="cl_${k}" ${S.admin ? '' : 'disabled'}>${esc(((c.checklists || {})[k] || []).join('\n'))}</textarea></div>`).join('')}</div>
   ${S.admin ? '<button class="btn pri" id="wsave" style="margin-top:12px">Save workflow</button>' : '<p class="sm mute">Only Editors change the workflow.</p>'}</section>`;
  const rqb = $('#rqb', v); if (rqb) rqb.onclick = async () => { try { await S.db.doc('rolereq/' + S.me).set({ dept: $('#rq').value, title: ($('#rqt') ? $('#rqt').value.trim().slice(0, 60) : ''), at: now() }); toast('Request sent.'); } catch (e) { toast(dbErr(e), true); } };
  if (!S.admin) return;
  if (SA && $('#accounts', v)) window.LG_PLATFORM.renderAccounts($('#accounts', v));
  $$('[data-rd], #ms, #mv, [name=arule], #cca, [id^=cl_]', v).forEach(i => i.addEventListener('input', () => { S.dirty = true; }));
  const us = $('#us', v); let t;
  const search = async () => { const hits = await S.user.search(us.value.trim()); $('#ures').innerHTML = (hits || []).slice(0, 12).map(h => `<button class="btn sm" data-add="${esc(h.id)}">${esc(h.name || 'Someone')}</button>`).join('') || '<span class="sm mute">No matches</span>'; $$('[data-add]').forEach(b => b.onclick = async () => { try { await S.db.doc('roles/' + b.dataset.add).set({ dept: $('#ud').value, head: $('#uh').checked, at: now(), by: S.me }); toast('Added.'); } catch (e) { toast(dbErr(e), true); } }); };
  us.onfocus = () => { if (!us.value) search(); }; us.oninput = () => { clearTimeout(t); t = setTimeout(search, 250); };
  $$('[data-dep]', v).forEach(s => s.onchange = () => S.db.doc('roles/' + s.dataset.dep).update({ dept: s.value, at: now(), by: S.me }).catch(e => toast(dbErr(e), true)));
  $$('[data-ti]', v).forEach(s => s.onchange = () => S.db.doc('roles/' + s.dataset.ti).update({ title: s.value.trim().slice(0, 60), at: now(), by: S.me }).then(() => toast('Role saved.')).catch(e => toast(dbErr(e), true)));
  $$('[data-hd]', v).forEach(s => s.onchange = () => S.db.doc('roles/' + s.dataset.hd).update({ head: s.checked }).catch(e => toast(dbErr(e), true)));
  $$('[data-rm]', v).forEach(b => b.onclick = () => { if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Click to confirm'; return; } S.db.doc('roles/' + b.dataset.rm).delete().catch(e => toast(dbErr(e), true)); });
  $$('[data-ok]', v).forEach(b => b.onclick = async () => { const q = S.rolereq.find(x => x.id === b.dataset.ok); try { await S.db.doc('roles/' + q.id).set({ dept: q.dept, title: q.title || '', head: false, at: now(), by: S.me }); await S.db.doc('rolereq/' + q.id).delete(); } catch (e) { toast(dbErr(e), true); } });
  $$('[data-no]', v).forEach(b => b.onclick = () => S.db.doc('rolereq/' + b.dataset.no).delete().catch(e => toast(dbErr(e), true)));
  $('#wsave', v).onclick = async () => {
    const rule = ($('[name=arule]:checked', v) || {}).value || 'departments', mv = Math.round(E.num($('#mv').value) || 0);
    if (rule === 'votes' && (mv < 1 || mv > 50)) { toast('Number of approvals must be between 1 and 50.', true); return; }
    const rd = $$('[data-rd]', v).filter(i => i.checked).map(i => i.dataset.rd); if (rule === 'departments' && !rd.includes('regulatory')) { toast('Regulatory Affairs must stay a required approver.', true); return; }
    const ms = E.num($('#ms').value); if (ms == null || ms < 50 || ms > 100) { toast('Minimum score must be between 50 and 100.', true); return; }
    const cl = {}; Object.keys(DEPTS).forEach(k => cl[k] = $('#cl_' + k).value.split('\n').map(s => s.trim()).filter(Boolean));
    try { await S.db.doc('config/workflow').set({ approvalRule: rule, minVotes: mv || 4, requiredDepts: rd, minScore: ms, creatorCanApprove: $('#cca').checked, checklists: cl, updatedBy: S.me, updatedAt: now() }); S.dirty = false; toast('Workflow saved.'); } catch (e) { toast(dbErr(e), true); }
  };
  const bk = $("#bk_go", v); if (bk) bk.onclick = () => downloadBackup(bk);
}

/* ---------- verify print file ---------- */
function viewVerify(v) {
  v.innerHTML = `<h1>Verify a print file</h1><p class="mute" style="max-width:68ch">Before anything goes to press, drop the exact file the printer or converter will use. Its fingerprint is compared with every released version. Any change — even one character or a colour — gives a different fingerprint. The file never leaves your browser.</p>
  <div class="drop panel" style="margin-top:16px"><input type="file" id="vf"><p class="sm mute">PDF or image, as sent to the printer</p></div><div id="vres" style="margin-top:16px"></div>`;
  $('#vf', v).onchange = async e => {
    const f = e.target.files[0]; if (!f) return; const out = $('#vres'); out.innerHTML = '<p class="mute">Fingerprinting…</p>';
    const h = await sha(await f.arrayBuffer());
    const hits = Object.values(S.releases).filter(r => (r.fileHashes || []).includes(h) && isReleased(r.aw, r.v, r.dataHash));
    out.innerHTML = hits.length ? hits.map(r => `<div class="zone" style="border-inline-start:6px solid var(--ok)"><h2 class="okc">Match — approved for print</h2><p><b>${esc(r.name)}</b> (${esc(r.sku)}), version ${esc(r.v)}, released by ${uidName(r.by)} on ${fmtD(r.at)} at score ${esc(r.score)}. <a href="#aw-${esc(r.aw)}">Open artwork</a></p><code>${esc(h)}</code></div>`).join('') : `<div class="zone" style="border-inline-start:6px solid var(--crit)"><h2 class="critical">No match — do not print</h2><p>This file is not identical to any released artwork version. It may be an older draft, an edited file, or a re-export. Re-export from the released version or get it re-approved.</p><code>${esc(h)}</code></div>`;
    fillNames();
  };
}

/* ---------- guide ---------- */
function viewGuide(v) {
  v.innerHTML = `<h1>How Compliant works</h1><div class="grid2" style="margin-top:18px;align-items:start"><div>
  <h2>The flow</h2><ol style="padding-inline-start:20px"><li><b>Artwork / NPD uploads</b> the print-ready file. Each upload is a numbered version with a file fingerprint.</li><li><b>The app reads the artwork</b> (PDF text, Word, or text recognition for pictures) into structured label data (nutrition table, ingredients, claims, declarations). A person checks it on the Label data tab — the scanner is only as good as this reading.</li><li><b>The rule engine checks</b> it against the library: mandatory declarations, nutrition completeness, per-serve and %RDA arithmetic, energy vs macros, claim thresholds, restricted wording (FSSAI and ASCI), ingredient status, veg/non-veg consistency, allergens and company rules.</li><li><b>Each department votes</b> on that exact version and data. Votes go stale automatically if the data or version changes.</li><li><b>A Regulatory head releases</b> it once every required department has approved, no critical finding is open and the score meets the gate.</li><li><b>Before printing</b>, anyone verifies the printer's file against released fingerprints.</li></ol>
  <h2 style="margin-top:20px">Score</h2><p>Starts at 100. Each open finding deducts: critical 25, major 8, minor 3, info 0. Any open critical caps the score at 49. Regulatory can waive a finding with a written justification; waivers are recorded under their name and void if the data changes.</p></div>
  <div class="zone"><h2>Safeguards built in</h2><ul style="padding-inline-start:20px"><li>Votes, waivers and releases are written into each person's own record, which nobody else — the owner included — can alter.</li><li>A vote counts only if the voter is currently in that department, voted on this version, and the label data is unchanged since.</li><li>One department per person; the uploader cannot approve for other departments (configurable).</li><li>Regulatory and QC cannot approve while critical findings are open.</li><li>Library changes by non-heads are proposals until a head applies them; imported entries start unverified.</li><li>Released versions are locked; changes need a new version and fresh approvals.</li></ul>
  <h2 style="margin-top:16px">What it cannot do</h2><ul style="padding-inline-start:20px"><li>It does not replace the Regulatory sign-off: it is a second pair of eyes, and the library is only as current as your team keeps it. Check the <a href="#library">Regulatory watch</a> list after every FSSAI notification.</li><li>It cannot measure physical font sizes, logo dimensions or colours in mm from a picture — those stay on the Artwork and Packaging checklists.</li><li>Category-specific additive limits need the formulation, which is not on the label: restricted ingredients are flagged for NPD/QC to confirm.</li><li>${SA ? 'Server administrators can change the code and database directly; restrict server access to IT and keep the Editor accounts to Regulatory heads. Every change is also written to a server audit log.' : 'Editors on this artifact can change its rules or code; keep the Editor list to Regulatory heads.'}</li></ul></div></div>`;
}

/* ---------- modal ---------- */
function modal(html) { closeModal(); const m = document.createElement('div'); m.className = 'modal'; m.innerHTML = `<div class="box" role="dialog" aria-modal="true">${html}<div style="text-align:right;margin-top:10px"><button class="btn sm" data-close>Close</button></div></div>`; m.onclick = e => { if (e.target === m || e.target.matches('[data-close]')) closeModal(); }; document.body.appendChild(m); document.addEventListener('keydown', escClose); fillNames(); }
function closeModal() { $$('.modal').forEach(m => m.remove()); document.removeEventListener('keydown', escClose); }
function escClose(e) { if (e.key === 'Escape') closeModal(); }

boot();
}
