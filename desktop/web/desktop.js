// Only the app loads this. It puts real files and saved projects in place of the browser's file choosers and downloads.
const { invoke, convertFileSrc } = window.__TAURI__.core, here = window.__TAURI__.webviewWindow.getCurrentWebviewWindow(), listen = (e, f) => here.listen(e, f), $ = id => document.getElementById(id);

/** A survey file on disk that reads like a browser's File. Workers are given its address and fetch it themselves, so nothing large is held here. */
class LocalFile {
  constructor({ id, name, size }) { this.id = id; this.name = name; this.size = size; this.url = convertFileSrc(String(id), 'survey'); }
  async blob(q = '') { const r = await fetch(this.url + q); if (!r.ok) throw new Error(`${this.name} could not be read. It may have been moved.`); return r.blob(); }
  async text() { return (await this.blob()).text(); }
  async arrayBuffer() { return (await this.blob()).arrayBuffer(); }
  slice(a = 0, b = this.size) { const part = () => this.blob(`?from=${a}&to=${b}`); return { text: async () => (await part()).text(), arrayBuffer: async () => (await part()).arrayBuffer() }; }
}
const local = list => list.map(f => new LocalFile(f)), ago = s => { const d = Math.round((Date.now() / 1000 - s) / 60); return d < 2 ? 'just now' : d < 90 ? `${d} min ago` : d < 60 * 36 ? `${Math.round(d / 60)} hours ago` : new Date(s * 1000).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }); };

export function makeDesk(app) {
  let project = '', opening = '', last = '', before = '', saving = null, warned = false, named = '';
  // A tab that is out of sight gets no frames to draw in and its timers nearly stop, and the map waits for a frame.
  // While files are opening, a worker keeps time and lets anything waiting go on.
  const frame = window.requestAnimationFrame.bind(window), stop = window.cancelAnimationFrame.bind(window), late = new Map(); let drawn = 0, opens = 0;
  window.requestAnimationFrame = f => { const id = frame(t => { late.delete(id); drawn = performance.now(); f(t); }); late.set(id, f); return id; };
  window.cancelAnimationFrame = id => { late.delete(id); stop(id); };
  const clock = new Worker(URL.createObjectURL(new Blob(['let t; onmessage = e => { clearInterval(t); if (e.data) t = setInterval(() => postMessage(0), 100); }'], { type: 'text/javascript' })));
  clock.onmessage = () => { const now = performance.now(); if (now - drawn > 300) for (const [id, f] of [...late]) { if (!late.delete(id)) continue; stop(id); f(now); } };
  const addFiles = async list => { if (!opens++) clock.postMessage(1); try { await app.addFiles(list); } finally { if (!--opens) clock.postMessage(0); } };
  const attempt = f => async (...a) => { try { return await f(...a); } catch (e) { console.error(e); app.say(e.message || String(e), true); } };
  const sure = (text, yes = 'Carry on') => invoke('sure', { text, yes }), site = () => app.site().replace(/[/\\:]+/g, ' ').trim() || 'Project';
  /** One save at a time, so a slow one never lands after a newer one. */
  const inTurn = f => { const p = (saving || Promise.resolve()).then(f); saving = p.catch(() => {}); return p; };

  /** Saves changes without being asked. Work with no project yet goes in the app's own folder. `now` does not wait for things to settle. */
  const auto = now => inTurn(async () => {
    if (!app.ready() || (!project && !app.unsaved())) return;
    const text = app.workspace(); if (text === last) { before = text; return; } if (!now && text !== before) { before = text; return; }
    try { await invoke('autosave', { text, files: app.inUse() }); last = text; warned = false; }
    catch (e) { if (!warned) app.say(String(e) === 'changed' ? `${project} was changed outside this window, so it has stopped saving here. Press Save to choose which to keep.` : String(e), true); warned = true; }
  });
  setInterval(auto, 1500); document.addEventListener('visibilitychange', () => { if (document.hidden) auto(true); });

  const save = attempt(async anew => {
    if (!app.ready()) return; await saving; const text = app.workspace(), all = { text, name: site(), files: app.inUse(), anew: !!anew }; let name;
    try { name = await invoke('save_project', { ...all, force: false }); }
    catch (e) { if (String(e) !== 'changed') throw e; if (!await sure(`${project} was changed outside this window. Replace it with what is open here?`, 'Replace it')) return; name = await invoke('save_project', { ...all, force: true }); }
    if (!name) return; project = name; last = text; warned = false; app.kept(); app.say(`Saved ${name}`);
  });

  /** Opens a project with its survey files: here if nothing is open yet, or in a tab of its own. */
  const open = attempt(async how => {
    if (app.busy()) return; const path = how || await invoke('choose_project'); if (!path || await invoke('show_open', { path })) return;
    if (app.lines()) return invoke('new_tab', { path });
    const p = await invoke('open_project', { path }); opening = p.path; await addFiles([new File([p.text], `${p.name.replace(/\.\w+$/, '')}.json`), ...local(p.files)]);
  });
  const add = attempt(async sea => { const got = local(await invoke('pick', { sea })); if (!got.length) return; if (sea) await app.addSea(got[0]); else await addFiles(got); });
  /** The tab says which project it holds. */
  const label = () => { const text = project ? project.replace(/\.\w+$/, '') : app.lines() ? site() : 'New project'; if (text !== named) { named = text; invoke('title', { text }); } };
  setInterval(label, 700);

  // Every file button in the page opens the system's own dialog.
  document.addEventListener('click', e => {
    const a = e.target.closest('a[href^="https:"]'), i = e.target.closest('label')?.querySelector('input[type=file]') || (e.target.type === 'file' ? e.target : null);
    if (a) { e.preventDefault(); attempt(() => invoke('link', { url: a.href }))(); return; }
    if (!i) return; e.preventDefault(); e.stopPropagation(); if (i.id.startsWith('loadwork')) open(); else add(i.id.startsWith('seafile'));
  }, true);
  const menu = { open: () => open(), save: () => save(), 'save-as': () => save(true), add: () => add(false), guide: () => $('guide').click() };
  listen('menu', e => menu[e.payload]?.()); listen('open-project', async () => { const p = await invoke('offered'); if (p) open(p); });
  listen('drag', e => document.body.classList.toggle('dragging', e.payload)); listen('dropped', e => { if (e.payload.length) addFiles(local(e.payload)); else app.say('There is nothing there that opens here', true); });
  listen('closing', async () => { try { await auto(true); } finally { invoke('bye'); } });

  // ---- the page ----
  const fresh = document.createElement('button'); fresh.id = 'update'; fresh.hidden = true; fresh.textContent = 'Restart to update'; $('guide').before(fresh);
  const ready = v => { if (!v) return; fresh.title = `Version ${v} is ready. Your projects are saved and come back after.`; fresh.hidden = false; };
  fresh.onclick = attempt(async () => { fresh.disabled = true; await invoke('update_now'); }); listen('update', e => ready(e.payload)); invoke('update_ready').then(ready);
  document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'desktop.css' }));
  const first = $('loadwork2').closest('label'), row = $('work'); first.lastChild.data = 'Open project'; first.title = 'A project saved from here, or a workspace saved from the website';
  row.querySelector('span').textContent = 'Project'; $('loadwork').parentElement.lastChild.data = 'Open'; $('loadwork').parentElement.title = 'Opens another project'; $('savework').title = 'Saves your labels, measurements, figures and settings. After the first time, changes save by themselves.';
  const box = document.createElement('div'); box.id = 'recent'; first.after(box);
  async function recent() {
    const { projects, drafts } = await invoke('recent'), rows = [];
    const row = (name, small, title, go, drop, off) => { const d = document.createElement('div'), b = document.createElement('button'), s = document.createElement('span'), x = document.createElement('button'); b.append(name, s); s.textContent = small; b.title = title; b.onclick = go; b.disabled = off; x.textContent = '×'; x.className = 'x'; x.title = 'Take off this list'; x.setAttribute('aria-label', `Take ${name} off this list`); x.onclick = drop; d.append(b, x); rows.push(d); };
    for (const d of drafts) row(`${d.name}, not saved`, ago(d.when), 'Labels and figures that were never saved to a project', () => open(d.path), async () => { if (await sure('Remove this unsaved work?', 'Remove')) { await invoke('drop_draft', { path: d.path }); recent(); } });
    for (const p of projects) row(p.name, p.found ? `${p.folder}, ${ago(p.when)}` : 'not found', p.path, () => open(p.path), async () => { await invoke('forget', { path: p.path }); recent(); }, !p.found);
    box.replaceChildren(...rows); if (rows.length) box.prepend(Object.assign(document.createElement('p'), { textContent: 'Recent projects' })); $('wait')?.remove();
  }

  return {
    save, sure,
    async export(url, name) { const b = await (await fetch(url)).arrayBuffer(), got = await attempt(() => invoke('export', b, { headers: { name } }))(); if (url.startsWith('blob:')) URL.revokeObjectURL(url); if (got !== undefined) app.say(got ? `Saved ${got}` : ''); },
    /** The project being opened is now on screen. Gives false for work that was never saved to a project, as it still is not. */
    async opened() { if (!opening) return; const draft = /[/\\]unsaved [^/\\]*\.sbproj$/.test(opening); opening = ''; const name = await invoke('attach', { files: app.inUse() }); project = name || ''; last = before = ''; return !draft; },
    /** It was let go before its files were added. */
    async dropped() { if (!opening) return; opening = ''; await invoke('detach'); },
    again() { if (!opening) return false; sessionStorage.setItem('open', opening); location.reload(); return true; },
    async start() { label(); addEventListener('focus', () => { if (!app.lines()) recent(); }); const p = await invoke('begin') || sessionStorage.getItem('open'); sessionStorage.removeItem('open'); recent(); if (p) await open(p); },
    /** Whether a saved project is open, which would take on whatever replaces its labels. */
    named: () => !!project,
  };
}
