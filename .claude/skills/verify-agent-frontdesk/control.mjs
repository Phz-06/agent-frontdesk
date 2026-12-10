#!/usr/bin/env node
// Drives the console's page the way a person does, against the fixture server
// (test/preview-server.ts: three stand-in agents, no desktop app is called).
// It starts its own fixture, its own Vite and its own headless Chrome on free ports, and only
// ever stops what it started. Needs Node 22+ and Chrome (or CHROME_BIN). No other dependency.
// Usage: node .claude/skills/verify-agent-frontdesk/control.mjs help
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// The checkout being verified: the nearest agent-frontdesk package.json above where the command
// is run (so one copy of this script can drive a worktree), else above this script.
function findRoot(start) {
  for (let dir = start; ; dir = path.dirname(dir)) {
    try { if (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name === 'agent-frontdesk') return dir; } catch {}
    if (path.dirname(dir) === dir) return null;
  }
}
const ROOT = findRoot(process.cwd()) || findRoot(HERE);
if (!ROOT) fail('Not inside an agent-frontdesk checkout.');

// ── arguments ────────────────────────────────────────────────────────────────────────────────
const BOOLEAN = new Set(['gone', 'all', 'append', 'full']);
const argv = process.argv.slice(2), flags = {}, words = [];
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg.startsWith('--') && arg.length > 2) { const name = arg.slice(2); flags[name] = BOOLEAN.has(name) ? true : argv[++i]; }
  else words.push(arg);
}
const [command = 'help', ...args] = words;
const RUN = String(flags.run || process.env.VERIFY_RUN || 'default').replace(/[^\w-]/g, '_');
const BASE = path.join(ROOT, '.verify');
const DIR = path.join(BASE, RUN);
const EVIDENCE = path.join(DIR, 'evidence'), LOGS = path.join(DIR, 'logs'), SCRATCH = path.join(DIR, 'scratch');
const STATE = path.join(DIR, 'state.json');

function fail(message) { console.error(`FAIL  ${message}`); process.exit(1); }
const readState = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return null; } };
const writeState = state => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
function record(line) {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  fs.appendFileSync(path.join(EVIDENCE, 'actions.log'), `${new Date().toISOString()}  ${line}\n`);
}

// ── processes this run started ───────────────────────────────────────────────────────────────
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
// When the process was started, as the system tells it: a pid alone can come to name another process.
function birth(pid) {
  if (WIN) return '';
  try { return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' }).trim(); } catch { return ''; }
}
const ours = entry => !!entry && alive(entry.pid) && (WIN || birth(entry.pid) === entry.birth);
function start(name, file, fileArgs, env) {
  const log = fs.openSync(path.join(LOGS, `${name}.log`), 'a');
  const child = spawn(file, fileArgs, { cwd: ROOT, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', log, log], shell: WIN && /\.cmd$/i.test(file) });
  child.unref(); fs.closeSync(log);
  return { pid: child.pid, birth: birth(child.pid) };
}
// The whole group the process leads (tsx and npm shims run the real program as a child).
async function stop(entry) {
  if (!ours(entry)) return;
  const signal = name => { try { if (WIN) execFileSync('taskkill', ['/pid', String(entry.pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(-entry.pid, name); } catch {} };
  signal('SIGTERM');
  for (let i = 0; i < 30 && alive(entry.pid); i++) await sleep(100);
  // A server that waits for its open connections to end does not leave on the first signal.
  if (alive(entry.pid)) { signal('SIGKILL'); for (let i = 0; i < 30 && alive(entry.pid); i++) await sleep(100); }
}
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});
async function until(what, check, timeout = 30000) {
  const end = Date.now() + timeout;
  let last = '';
  while (Date.now() < end) {
    try { const value = await check(); if (value) return value; } catch (err) { last = String(err?.message || err); }
    await sleep(150);
  }
  throw new Error(`${what}: not ready after ${timeout} ms${last ? ` (${last})` : ''}`);
}
const bin = name => path.join(ROOT, 'node_modules', '.bin', WIN ? `${name}.cmd` : name);
function chromeBin() {
  const candidates = [process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'];
  return candidates.find(file => file && fs.existsSync(file)) || fail('No Chrome found. Set CHROME_BIN to a Chrome, Chromium or Edge binary.');
}
const tail = (name, lines = 15) => { try { return fs.readFileSync(path.join(LOGS, `${name}.log`), 'utf8').trim().split('\n').slice(-lines).join('\n'); } catch { return ''; } };
function git(...gitArgs) { try { return execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } }

// ── Chrome DevTools Protocol, one short connection per command ───────────────────────────────
async function connect(state = readState()) {
  if (!state?.devtools) fail(`No run "${RUN}" here. Start one: control.mjs up`);
  let targets;
  try { targets = await (await fetch(`http://127.0.0.1:${state.devtools}/json/list`)).json(); } catch { fail('The run\'s Chrome does not answer. Run: control.mjs doctor'); }
  // The tab this run opened (Chrome may open tabs of its own, such as its update page).
  const target = targets.find(item => item.id === state.target) || (state.target ? null : targets.find(item => item.type === 'page'));
  if (!target) fail('The run\'s Chrome no longer has the console\'s tab. Run: control.mjs down, then up');
  state.target = target.id;
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('Could not connect to Chrome')); });
  let next = 0;
  const waiting = new Map(), listeners = new Set();
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && waiting.has(message.id)) { const { resolve, reject } = waiting.get(message.id); waiting.delete(message.id); if (message.error) reject(new Error(message.error.message)); else resolve(message.result); }
    else for (const listener of listeners) listener(message);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++next; waiting.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const once = (method, timeout = 15000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { listeners.delete(listener); reject(new Error(`${method}: nothing after ${timeout} ms`)); }, timeout);
    const listener = message => { if (message.method === method) { clearTimeout(timer); listeners.delete(listener); resolve(message.params); } };
    listeners.add(listener);
  });
  // The value of an expression in the page (a promise is awaited).
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  // A size asked for with `viewport` holds only while a connection is open: set again each time.
  if (state.viewport) await send('Emulation.setDeviceMetricsOverride', { ...state.viewport, deviceScaleFactor: 0, mobile: false });
  const load = async url => { await send('Page.enable'); const loaded = once('Page.loadEventFired'); if (url) await send('Page.navigate', { url }); else await send('Page.reload'); await loaded; };
  return { send, once, evaluate, load, close: () => socket.close(), state };
}

// What a selector (with --text and --nth) names on the page now: only what a person can see.
// With --text, the innermost elements holding that text (in what they show, or in their label).
const LOCATE = `(sel, text, nth) => {
  const shown = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const says = el => ((el.innerText || el.value || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || ''));
  let found = [...document.querySelectorAll(sel)].filter(shown);
  if (text) { found = found.filter(el => says(el).includes(text)); found = found.filter(el => !found.some(other => other !== el && el.contains(other))); }
  const el = found[nth || 0];
  const name = item => item ? (item.tagName.toLowerCase() + (item.id ? '#' + item.id : '') + ' "' + says(item).trim().replace(/\\s+/g, ' ').slice(0, 60) + '"') : '';
  return { count: found.length, el, name: name(el), name_of: name };
}`;
const target = () => ({ selector: args[0], text: flags.text || '', nth: Number(flags.nth || 0) });
const describe = ({ selector, text, nth }) => `${selector}${text ? ` --text "${text}"` : ''}${nth ? ` --nth ${nth}` : ''}`;
async function locate(page, where, { scroll = false } = {}) {
  return page.evaluate(`(() => { const hit = (${LOCATE})(${JSON.stringify(where.selector)}, ${JSON.stringify(where.text)}, ${where.nth});
    if (!hit.el) return { count: hit.count };
    ${scroll ? `hit.el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });` : ''}
    const box = hit.el.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
    const top = document.elementFromPoint(x, y);
    return { count: hit.count, name: hit.name, x, y, disabled: !!hit.el.disabled, covered: top && top !== hit.el && !hit.el.contains(top) && !top.contains(hit.el) ? hit.name_of(top) : '' };
  })()`);
}
async function mustLocate(page, where) {
  if (!where.selector) fail('A CSS selector is needed.');
  const hit = await locate(page, where, { scroll: true });
  if (!hit.name) fail(`Nothing a person can see matches ${describe(where)}${hit.count ? ` (${hit.count} visible, fewer than --nth asks for)` : ''}.`);
  return hit;
}
async function clickAt(page, hit) {
  if (hit.disabled) fail(`${hit.name} is disabled: a person cannot press it.`);
  if (hit.covered) fail(`${hit.name} is covered by ${hit.covered}: a person cannot press it.`);
  const point = { x: hit.x, y: hit.y, button: 'left', clickCount: 1 };
  await page.send('Input.dispatchMouseEvent', { ...point, type: 'mouseMoved', button: 'none' });
  await page.send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed' });
  await page.send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased' });
}
const KEYS = { Enter: [13, '\r'], Tab: [9, ''], Escape: [27, ''], Backspace: [8, ''], Delete: [46, ''], Space: [32, ' '], ArrowUp: [38, ''], ArrowDown: [40, ''], ArrowLeft: [37, ''], ArrowRight: [39, ''], Home: [36, ''], End: [35, ''], PageUp: [33, ''], PageDown: [34, ''] };
async function pressKey(page, combo) {
  const parts = combo.split('+'), name = parts.pop() || '+';
  let modifiers = 0;
  for (const part of parts) {
    const mod = part === 'Mod' ? (process.platform === 'darwin' ? 'Meta' : 'Control') : part;
    const bit = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Shift: 8 }[mod];
    if (!bit) fail(`Unknown modifier "${part}" in ${combo}. Use Alt, Control, Meta, Shift or Mod.`);
    modifiers |= bit;
  }
  let key, code, keyCode, text;
  if (KEYS[name]) { [keyCode, text] = KEYS[name]; key = name === 'Space' ? ' ' : name; code = name; }
  else if (name.length === 1) { key = modifiers & 8 ? name.toUpperCase() : name; keyCode = name.toUpperCase().charCodeAt(0); code = /[a-z]/i.test(name) ? `Key${name.toUpperCase()}` : /\d/.test(name) ? `Digit${name}` : ''; text = key; }
  else fail(`Unknown key "${name}". Named keys: ${Object.keys(KEYS).join(', ')}; or one character.`);
  // A key held with Control, Meta or Alt types nothing.
  if (modifiers & 7) text = '';
  const event = { key, code, modifiers, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
  await page.send('Input.dispatchKeyEvent', { ...event, type: text ? 'keyDown' : 'rawKeyDown', ...(text ? { text, unmodifiedText: text } : {}) });
  await page.send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
}
// The page as assistive technology reads it: one line per named thing, indented by depth.
async function outline(page) {
  const { nodes } = await page.send('Accessibility.getFullAXTree');
  const byId = new Map(nodes.map(node => [node.nodeId, node])), lines = [];
  const SKIP = new Set(['none', 'generic', 'InlineTextBox', 'LineBreak', 'RootWebArea', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell']);
  const walk = (node, depth, under) => {
    const role = node.role?.value || '', name = String(node.name?.value || '').replace(/\s+/g, ' ').trim();
    let inner = depth, label = under;
    // Text that only repeats the name of what holds it is not said twice.
    if (!node.ignored && !SKIP.has(role) && (name || role !== 'StaticText') && !(role === 'StaticText' && name === under)) {
      const states = (node.properties || []).filter(item => ['disabled', 'expanded', 'pressed', 'checked', 'selected', 'focused'].includes(item.name) && item.value?.value !== false && item.value?.value !== 'false').map(item => `${item.name}${item.value?.value === true ? '' : `=${item.value?.value}`}`);
      lines.push(`${'  '.repeat(depth)}${role === 'StaticText' ? '' : `${role} `}${name ? JSON.stringify(name.slice(0, 200)) : ''}${states.length ? ` [${states.join(', ')}]` : ''}`.trimEnd());
      inner = depth + 1; if (name) label = name;
    }
    for (const id of node.childIds || []) { const child = byId.get(id); if (child) walk(child, inner, label); }
  };
  const root = nodes.find(node => !node.parentId) || nodes[0];
  if (root) walk(root, 0, '');
  return lines.join('\n');
}
// Files the fixture's server was started from: when one is newer than the run, the run is stale
// (the page is served from the sources by Vite and is never stale).
function newestServerSource() {
  let newest = 0, file = '';
  const look = entry => {
    let stat; try { stat = fs.statSync(entry); } catch { return; }
    if (stat.isDirectory()) { for (const name of fs.readdirSync(entry)) look(path.join(entry, name)); return; }
    if (stat.mtimeMs > newest) { newest = stat.mtimeMs; file = entry; }
  };
  for (const entry of ['src/server', 'src/shared', 'test/preview-server.ts', 'test/support.ts']) look(path.join(ROOT, entry));
  return { newest, file: path.relative(ROOT, file) };
}

// ── commands ─────────────────────────────────────────────────────────────────────────────────
const commands = {
  async up() {
    const before = readState();
    if (before && ['fixture', 'vite', 'chrome'].some(name => ours(before.pids?.[name]))) fail(`Run "${RUN}" is already up at ${before.url}. Use it, or stop it first: control.mjs down`);
    for (const name of ['tsx', 'vite']) if (!fs.existsSync(bin(name))) fail(`node_modules/.bin/${name} is missing. Run: npm ci`);
    const chrome = chromeBin();
    fs.mkdirSync(BASE, { recursive: true });
    // Nothing of a run is committed: the folder ignores itself.
    if (!fs.existsSync(path.join(BASE, '.gitignore'))) fs.writeFileSync(path.join(BASE, '.gitignore'), '*\n');
    fs.rmSync(SCRATCH, { recursive: true, force: true }); fs.rmSync(LOGS, { recursive: true, force: true });
    for (const dir of [EVIDENCE, LOGS, SCRATCH]) fs.mkdirSync(dir, { recursive: true });
    const api = await freePort(), web = await freePort(), lang = flags.lang === 'en' ? 'en' : 'zh';
    const state = { run: RUN, root: ROOT, url: `http://127.0.0.1:${web}`, web, api, lang, startedAt: Date.now(), head: git('rev-parse', '--short', 'HEAD'), pids: {} };
    try {
      // The fixture: stand-in agents, with the console's own choices kept in this run's scratch folder.
      state.pids.fixture = start('fixture', bin('tsx'), ['test/preview-server.ts'], { PORT: String(api), HOST: '127.0.0.1', BRIDGE_SETTINGS_FILE: path.join(SCRATCH, 'settings.json') }); writeState(state);
      // The page, served from the sources; /api and /uploads go to the fixture.
      state.pids.vite = start('vite', bin('vite'), [], { PORT: String(web), API_PORT: String(api), HOST: '127.0.0.1' }); writeState(state);
      await until('fixture', async () => { const sessions = await (await fetch(`http://127.0.0.1:${api}/api/sessions`)).json(); return sessions.codex?.some(item => item.id === 'acceptance'); });
      await until('page server', async () => (await fetch(`${state.url}/api/engines`)).ok && (await fetch(`${state.url}/`)).ok);
      const profile = path.join(SCRATCH, 'chrome');
      state.pids.chrome = start('chrome', chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', '--window-size=1440,900', '--enable-logging=stderr', '--log-level=0', 'about:blank'], {}); writeState(state);
      state.devtools = await until('Chrome', () => Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]) || 0);
      writeState(state);
      const page = await until('Chrome page', () => connect(state));
      writeState(state);
      // The page's language is the person's choice, kept in the browser: set before the page starts.
      await page.load(`${state.url}/assets/logo/favicon.svg`);
      await page.evaluate(`localStorage.setItem('desktop-bridge:lang', ${JSON.stringify(lang)})`);
      await page.load(`${state.url}/`);
      await until('the console page', () => page.evaluate(`!!document.querySelector('#engine-dock button') && !!document.querySelector('#session-list .session-row')`));
      page.close();
    } catch (err) {
      console.error(`FAIL  ${err.message}`);
      for (const name of ['fixture', 'vite', 'chrome']) { const text = tail(name); if (text) console.error(`--- ${name}.log ---\n${text}`); }
      await commands.down({ quiet: true });
      process.exit(1);
    }
    record(`up  ${state.url}  fixture :${api}  head ${state.head}  lang ${lang}`);
    console.log(`ok    up: ${state.url}  (fixture API :${api}, language ${lang}, checkout ${ROOT} @ ${state.head})`);
    console.log(`      evidence: ${path.relative(process.cwd(), EVIDENCE) || '.'}`);
  },

  async down({ quiet = false } = {}) {
    const state = readState();
    if (!state) { if (!quiet) console.log(`ok    nothing to stop for run "${RUN}"`); return; }
    for (const name of ['chrome', 'vite', 'fixture']) await stop(state.pids?.[name]);
    const left = ['chrome', 'vite', 'fixture'].filter(name => ours(state.pids?.[name]));
    // What is still running keeps its record, so `down` can be run again.
    if (left.length) fail(`Still running after the stop: ${left.map(name => `${name} (pid ${state.pids[name].pid})`).join(', ')}. Run down again.`);
    fs.rmSync(SCRATCH, { recursive: true, force: true });
    fs.rmSync(STATE, { force: true });
    if (!quiet) {
      record('down');
      const kept = fs.existsSync(EVIDENCE) ? fs.readdirSync(EVIDENCE) : [];
      console.log(`ok    down: stopped what this run started; scratch removed`);
      console.log(`      evidence kept in ${path.relative(process.cwd(), EVIDENCE) || '.'}: ${kept.join(', ') || '(none)'}`);
    }
  },

  // Read-only: is this instance worth driving?
  async doctor() {
    const state = readState();
    if (!state) fail(`No run "${RUN}" in ${ROOT}. Start one: control.mjs up`);
    let bad = 0;
    const say = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'ok   ' : 'FAIL '} ${what}${detail ? `: ${detail}` : ''}`); };
    say(state.root === ROOT, 'checkout', `${state.root}${state.root === ROOT ? '' : ` (this command runs in ${ROOT})`}`);
    for (const name of ['fixture', 'vite', 'chrome']) say(ours(state.pids?.[name]), `${name} process`, `pid ${state.pids?.[name]?.pid ?? 'none'}`);
    if (!WIN) for (const [name, port] of [['fixture', state.api], ['vite', state.web]]) {
      // The port is held by a process of the group this run started, not by something else that came up there.
      let owner = '', group = '';
      try { owner = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).trim().split('\n')[0] || ''; group = owner ? execFileSync('ps', ['-o', 'pgid=', '-p', owner], { encoding: 'utf8' }).trim() : ''; } catch {}
      say(!!owner && Number(group) === state.pids?.[name]?.pid, `port ${port} is this run's ${name}`, owner ? `listener pid ${owner}` : 'nothing listens');
    }
    try {
      const sessions = await (await fetch(`${state.url}/api/sessions`)).json(), ids = Object.keys(sessions);
      say(['codex', 'claude'].every(id => sessions[id]?.some?.(item => item.id === 'acceptance')), 'the stand-in agents answer through the page server', ids.join(', '));
      const activity = await (await fetch(`${state.url}/api/activity`)).json();
      const running = (activity.sessions || []).filter(item => item.running).map(item => `${item.engine}/${item.sessionId}`);
      console.log(`info  runs in progress: ${running.join(', ') || 'none'}`);
    } catch (err) { say(false, 'the fixture answers', err.message); }
    try {
      const page = await connect(state);
      const seen = await page.evaluate(`({ href: location.href, title: document.title, lang: document.documentElement.lang, dock: document.querySelectorAll('#engine-dock button').length, rows: document.querySelectorAll('#session-list .session-row').length, chat: document.querySelector('#session-title')?.textContent || '' })`);
      page.close();
      say(seen.href.startsWith(state.url) && seen.title === 'Agent Frontdesk' && seen.dock > 0, 'the page is the console', `${seen.href} · lang ${seen.lang} · ${seen.dock} dock buttons · ${seen.rows} chats listed · open chat "${seen.chat}"`);
    } catch (err) { say(false, 'the page answers', err.message); }
    const source = newestServerSource();
    say(source.newest <= state.startedAt, 'the fixture runs the server sources as they are now', source.newest <= state.startedAt ? '' : `${source.file} changed after the run started; run: control.mjs down, then up`);
    const dirty = git('status', '--porcelain').split('\n').filter(Boolean).length;
    console.log(`info  checkout at ${git('rev-parse', '--short', 'HEAD')} (run started at ${state.head}), ${dirty} uncommitted change${dirty === 1 ? '' : 's'}`);
    if (bad) process.exit(1);
  },

  async goto() {
    const page = await connect(), url = page.state.url + (args[0] || '/');
    // A change of the part after # alone is not a new page load.
    const same = await page.evaluate(`location.href.split('#')[0] === ${JSON.stringify(url.split('#')[0])}`);
    if (same && url.includes('#')) await page.evaluate(`location.hash = ${JSON.stringify(url.slice(url.indexOf('#')))}`); else await page.load(url);
    record(`goto ${url}`); console.log(`ok    at ${await page.evaluate('location.href')}`); page.close();
  },
  async reload() { const page = await connect(); await page.load(); record('reload'); console.log(`ok    reloaded ${await page.evaluate('location.href')}`); page.close(); },

  async click() {
    const page = await connect(), where = target(), hit = await mustLocate(page, where);
    await clickAt(page, hit);
    record(`click ${describe(where)}  → ${hit.name}`); console.log(`ok    clicked ${hit.name}${hit.count > 1 ? `  (match ${where.nth} of ${hit.count}, counted from 0; --nth picks another)` : ''}`); page.close();
  },
  async hover() {
    const page = await connect(), where = target(), hit = await mustLocate(page, where);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hit.x, y: hit.y, button: 'none' });
    record(`hover ${describe(where)}  → ${hit.name}`); console.log(`ok    pointer over ${hit.name}`); page.close();
  },
  // Types into a field as a paste does: the field is pressed, what it held is replaced (--append keeps it).
  async fill() {
    const page = await connect(), where = target(), text = args[1] ?? '', hit = await mustLocate(page, where);
    await clickAt(page, hit);
    if (!flags.append) await page.evaluate(`(() => { const el = document.activeElement; if (el?.select) el.select(); else document.execCommand('selectAll'); })()`);
    if (text) await page.send('Input.insertText', { text }); else if (!flags.append) await pressKey(page, 'Backspace');
    const now = await page.evaluate(`(() => { const el = document.activeElement; return el ? (el.value ?? el.innerText ?? '') : ''; })()`);
    record(`fill ${describe(where)} ${JSON.stringify(text)}  → ${hit.name} now holds ${JSON.stringify(String(now).slice(0, 120))}`); console.log(`ok    ${hit.name} now holds ${JSON.stringify(now)}`); page.close();
  },
  async press() {
    const page = await connect(), combo = args[0] || fail('A key is needed, for example: press Enter, press Mod+K, press Shift+Enter');
    if (flags.in) { const hit = await locate(page, { selector: flags.in, text: '', nth: 0 }); if (!hit.name) fail(`Nothing a person can see matches ${flags.in}.`); await page.evaluate(`document.querySelector(${JSON.stringify(flags.in)}).focus()`); }
    const focus = await page.evaluate(`(() => { const el = document.activeElement; return el ? el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') : 'nothing'; })()`);
    await pressKey(page, combo);
    record(`press ${combo}  (focus on ${focus})`); console.log(`ok    pressed ${combo} with the focus on ${focus}`); page.close();
  },
  // Waits for something a person can see (or, with --gone, for it to leave), or for --js to be true.
  async wait() {
    const page = await connect(), timeout = Number(flags.timeout || 10000), where = target(), what = flags.js ? `--js ${flags.js}` : `${describe(where)}${flags.gone ? ' --gone' : ''}`;
    if (!flags.js && !where.selector) fail('wait needs a selector or --js "<expression>".');
    const started = Date.now();
    let last;
    try {
      await until(what, async () => {
        if (flags.js) { last = await page.evaluate(flags.js); return !!last; }
        last = await locate(page, where); return flags.gone ? !last.name : !!last.name;
      }, timeout);
    } catch { record(`wait ${what}  → TIMED OUT after ${timeout} ms`); page.close(); fail(`Timed out after ${timeout} ms waiting for ${what}${last?.count != null ? ` (${last.count} visible match${last.count === 1 ? '' : 'es'} at the end)` : ''}`); }
    record(`wait ${what}  → after ${Date.now() - started} ms${last?.name ? `: ${last.name}` : ''}`); console.log(`ok    ${flags.gone ? 'gone' : 'there'} after ${Date.now() - started} ms${last?.name ? `: ${last.name}` : ''}`); page.close();
  },
  // What a person reads there. --all: every match, one per line.
  async text() {
    const page = await connect(), where = target();
    if (!where.selector) fail('A CSS selector is needed.');
    const found = await page.evaluate(`(() => { const shown = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'; let list = [...document.querySelectorAll(${JSON.stringify(where.selector)})].filter(shown); const text = ${JSON.stringify(where.text)}; if (text) list = list.filter(el => (el.innerText || el.value || '').includes(text)); return list.map(el => (el.innerText ?? el.value ?? '').trim()); })()`);
    if (!found.length) fail(`Nothing a person can see matches ${describe(where)}.`);
    const out = flags.all ? found.map(item => item.replace(/\n+/g, ' ⏎ ')).join('\n') : found[where.nth] ?? '';
    record(`text ${describe(where)}${flags.all ? ' --all' : ''}  → ${JSON.stringify(out.slice(0, 300))}`); console.log(out); page.close();
  },
  async eval() {
    const page = await connect(), expression = args[0] || fail('An expression is needed.');
    const value = await page.evaluate(expression).catch(err => fail(err.message));
    record(`eval ${expression}  → ${JSON.stringify(value)?.slice(0, 300)}`); console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2)); page.close();
  },
  // Proof of what is on screen now: <name>.png and <name>.txt (address, open chat, and the page as assistive technology reads it).
  async snap() {
    const page = await connect(), name = String(args[0] || `snap-${Date.now()}`).replace(/[^\w.-]/g, '_');
    fs.mkdirSync(EVIDENCE, { recursive: true });
    const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!flags.full });
    fs.writeFileSync(path.join(EVIDENCE, `${name}.png`), Buffer.from(shot.data, 'base64'));
    const seen = await page.evaluate(`({ href: location.href, title: document.title, chat: document.querySelector('#session-title')?.textContent || '', agent: document.querySelector('#engine-label')?.textContent || '', size: innerWidth + 'x' + innerHeight })`);
    fs.writeFileSync(path.join(EVIDENCE, `${name}.txt`), `${new Date().toISOString()}\n${seen.href}\n${seen.title} · agent "${seen.agent}" · chat "${seen.chat}" · ${seen.size}\ncheckout ${ROOT} @ ${git('rev-parse', '--short', 'HEAD')}\n\n${await outline(page)}\n`);
    record(`snap ${name}  → ${name}.png, ${name}.txt (${seen.href})`); console.log(`ok    ${path.relative(process.cwd(), path.join(EVIDENCE, `${name}.png`))} and ${name}.txt`); page.close();
  },
  // The size of the page (for the narrow layout: viewport 390 844). `viewport reset` gives the window's own size back.
  async viewport() {
    const width = Number(args[0]), height = Number(args[1]), state = readState() || fail(`No run "${RUN}" here. Start one: control.mjs up`);
    if (args[0] === 'reset') delete state.viewport;
    else if (width > 0 && height > 0) state.viewport = { width, height };
    else fail('viewport <width> <height>, or: viewport reset');
    writeState(state);
    const page = await connect(state);
    if (!state.viewport) await page.send('Emulation.clearDeviceMetricsOverride');
    await sleep(200);
    const size = await page.evaluate(`innerWidth + 'x' + innerHeight`);
    record(`viewport ${args.join(' ')}  → ${size}`); console.log(`ok    the page is ${size}`); page.close();
  },
  // A second, read-only look at what the server holds: api /api/activity. Other methods: api POST <path> '<json>'.
  async api() {
    const state = readState() || fail(`No run "${RUN}" here. Start one: control.mjs up`);
    const method = /^(GET|POST|PUT|PATCH|DELETE)$/.test(args[0] || '') ? args.shift() : 'GET', route = args[0] || fail('A path is needed, for example: api /api/activity');
    const response = await fetch(state.url + route, { method, ...(args[1] ? { headers: { 'Content-Type': 'application/json' }, body: args[1] } : {}) });
    const body = await response.text();
    let shown = body; try { shown = JSON.stringify(JSON.parse(body), null, 2); } catch {}
    record(`api ${method} ${route}  → ${response.status} ${body.replace(/\s+/g, ' ').slice(0, 300)}`); console.log(`${response.status}\n${shown}`);
    if (!response.ok) process.exit(1);
  },
  // What the page wrote to its console since the run started (errors and warnings; --all: everything).
  async console() {
    const lines = (tail('chrome', 100000) || '').split('\n').filter(line => /:CONSOLE[:(]/.test(line)).filter(line => flags.all || /:(ERROR|WARNING):CONSOLE/.test(line));
    record(`console  → ${lines.length} line${lines.length === 1 ? '' : 's'}`); console.log(lines.join('\n') || '(nothing)');
  },
  async logs() { for (const name of args.length ? args : ['fixture', 'vite']) console.log(`--- ${name}.log ---\n${tail(name, Number(flags.lines || 40))}`); },

  help() {
    console.log(`control.mjs [--run <name>] <command>

  up [--lang zh|en]            start a fixture, the page and a headless Chrome on free ports; open the console
  doctor                       read-only: is this run worth driving?
  down                         stop what this run started, remove its scratch, keep the evidence

  goto <path>                  for example: goto '/#codex/acceptance'
  reload
  click <css> [--text t] [--nth n]
  hover <css> [--text t] [--nth n]
  fill <css> <text> [--append]
  press <key> [--in <css>]     Enter, Tab, Escape, Shift+Enter, Mod+K (Mod is ⌘ on macOS, Control elsewhere)
  wait <css> [--text t] [--gone] [--timeout ms]   or: wait --js '<expression>'
  text <css> [--text t] [--all] [--nth n]
  eval '<expression>'          read-only looks at the page; never use it to make the page do something
  viewport <width> <height>    the page's size (narrow layout: viewport 390 844); viewport reset
  snap <name> [--full]         evidence: <name>.png and <name>.txt
  api [METHOD] <path> [json]   a second look at what the server holds
  console [--all]              what the page wrote to its console
  logs [fixture|vite|chrome] [--lines n]

  Runs live in .verify/<name>/ of the checkout (never committed); evidence in .verify/<name>/evidence/.`);
  },
};

if (!commands[command]) fail(`Unknown command "${command}". Run: control.mjs help`);
await commands[command]();
