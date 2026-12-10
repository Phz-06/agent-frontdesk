// Checks RunService's message queue (src/server/core/run-service.ts) in every order its events
// can happen, up to the bounds below. It runs the real RunService and EventHub: the engine and the
// clock are stand-ins this file controls, so each thing that can happen "at some point" (an engine
// call answering, a timer firing, the person pressing something, a turn ending) becomes a step,
// and every order of those steps is tried, breadth first, from a fresh RunService each time.
//
//   npx tsx .claude/skills/verify-run-queue/check.mts              the check
//   npx tsx .claude/skills/verify-run-queue/check.mts --self-test  each property is seen to fail on a broken copy
//   npx tsx .claude/skills/verify-run-queue/check.mts --only stop  one scenario (see SCENARIOS)
//
// Why every order is covered: JavaScript runs one thing at a time, and RunService only gives way
// at an `await` on the engine (read, steer, interrupt) or on a timer. Between two such points
// nothing else can run. So the orders of {person's actions, engine answers, timers, turn ends}
// are all the orders there are.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const args = process.argv.slice(2);
const option = (name: string) => { const at = args.indexOf(`--${name}`); return at < 0 ? undefined : args[at + 1]; };
// A history longer than this is cut (and the cut is reported). The scenarios below end by themselves well before it.
const DEPTH = Number(option('depth') || 60);

// ── bounds: how much of each thing one explored history may hold ─────────────────────────────
interface Bounds {
  sends: string[];        // messages sent directly (RunService.start)
  queued: string[];       // messages queued, in this order (enqueue)
  steers: string[];       // messages typed into the running turn (steer)
  sendNow: number;        // "send now" on a queued message (steerQueued)
  takeBack: number;       // a queued message taken back to edit (dequeue)
  stops: number;          // the stop button (interrupt)
  desktopTurns: number;   // turns the desktop app starts by itself, seen as "busy" by read
  readFailures: number;   // engine.read failing
  steerErrors: number;    // engine.steer failing with something other than "queue it"
}
const NONE: Bounds = { sends: [], queued: [], steers: [], sendNow: 0, takeBack: 0, stops: 0, desktopTurns: 0, readFailures: 0, steerErrors: 0 };
// Each scenario is searched to its end: every order of everything its bounds allow. One big
// scenario holding all of them at once would be the product of these and does not finish.
const SCENARIOS: Array<{ name: string; about: string; bounds: Bounds }> = [
  { name: 'queue', about: 'a turn, three queued messages, one sent now, one taken back', bounds: { ...NONE, sends: ['first'], queued: ['a', 'b', 'c'], sendNow: 1, takeBack: 1 } },
  { name: 'stop', about: 'a turn stopped with two messages queued, one sent now', bounds: { ...NONE, sends: ['first'], queued: ['a', 'b'], stops: 1, sendNow: 1 } },
  { name: 'desktop', about: 'the desktop busy with its own turn, a failing read, two queued, one taken back', bounds: { ...NONE, sends: ['first'], queued: ['a', 'b'], desktopTurns: 1, readFailures: 1, takeBack: 1 } },
  { name: 'steer', about: 'a message typed into the running turn that may fall back to the queue, beside a queued one sent now', bounds: { ...NONE, sends: ['first'], queued: ['a', 'b'], steers: ['s'], sendNow: 1, steerErrors: 1 } },
];
// Timers further away than this never fire here: the 30-minute watch on a silent turn and the
// re-reading it starts (reconcile) are outside this check.
const HORIZON_MS = 10_000;

// ── the clock: timers fire only when a step says so ──────────────────────────────────────────
interface Timer { seq: number; due: number; delay: number; fn: () => void; unref(): Timer; ref(): Timer; hasRef(): boolean }
const clock = { now: 0, seq: 0, timers: [] as Timer[] };
const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval, setImmediate: globalThis.setImmediate };
function installClock(): void {
  const set = (fn: () => void, delay = 0): Timer => {
    const timer: Timer = { seq: ++clock.seq, due: clock.now + Number(delay || 0), delay: Number(delay || 0), fn, unref() { return timer; }, ref() { return timer; }, hasRef() { return false; } };
    clock.timers.push(timer); return timer;
  };
  const clear = (timer: unknown) => { clock.timers = clock.timers.filter(item => item !== timer); };
  Object.assign(globalThis, { setTimeout: set, clearTimeout: clear, setInterval: set, clearInterval: clear });
}
const restoreClock = () => Object.assign(globalThis, real);
// Everything that can run without a new step has run: promise callbacks finish before a macrotask.
const settle = () => new Promise<void>(resolve => real.setImmediate(resolve));
const dueTimer = () => clock.timers.filter(timer => timer.due - clock.now <= HORIZON_MS).sort((a, b) => a.due - b.due || a.seq - b.seq)[0];

// ── one world: a fresh RunService with a stand-in engine ─────────────────────────────────────
type Property = 'exactly-once' | 'one-at-a-time' | 'in-order' | 'no-stuck' | 'no-crash';
const PROPERTIES: Record<Property, string> = {
  'exactly-once': 'A message the console accepted is in exactly one place: waiting in the queue, on its way into the running turn, handed to the desktop once, or handed back to the person. Never two, never none.',
  'one-at-a-time': 'The console never starts a turn in a chat while the turn it started before is still running.',
  'in-order': 'Messages wait in the queue in the order they were queued; one that could not join the running turn goes back to its own place.',
  'no-stuck': 'When nothing is running and nothing is pending, the queue is empty: a queued message is never left with nothing that will send it.',
  'no-crash': 'No step throws something the code does not mean to throw, and no promise is left rejected.',
};
const HARM: Record<Property, string> = {
  'exactly-once': 'A message is typed into the person\'s real chat twice, or silently never arrives.',
  'one-at-a-time': 'Two writers in one desktop chat: the second message lands in the middle of the first turn.',
  'in-order': 'The agent gets the person\'s follow-ups in a different order than they queued them.',
  'no-stuck': 'A queued message sits in the page forever while the agent is idle.',
  'no-crash': 'The server answers 500 or loses a request part-way.',
};
interface Op { kind: 'read' | 'steer' | 'interrupt'; prompt?: string; via?: 'queue' | 'direct'; index?: number; turn: string | null; emitter?: unknown; resolve: (value: unknown) => void; reject: (err: unknown) => void }
interface Step { label: string; run: () => void }
interface Modules { RunService: any; EventHub: any; EngineEvents: any }
const E = 'agent', S = 'chat';

class World {
  service: any; hub: any;
  ops: Op[] = [];
  openTurn: { prompt: string; emitter: any } | null = null;
  desktopBusy = false;
  // Where each accepted message has been: its place in the queue's order, and how often it went where.
  ledger = new Map<string, { order: number; sent: number; steered: number; returned: number; refused: number }>();
  orders = 0;
  used = { sends: 0, queued: 0, steers: 0, sendNow: 0, takeBack: 0, stops: 0, desktopTurns: 0, readFailures: 0, steerErrors: 0 };
  violations: Array<{ property: Property; detail: string }> = [];
  rejections: unknown[] = [];

  constructor(modules: Modules, readonly bounds: Bounds) {
    clock.now = 0; clock.seq = 0; clock.timers = [];
    const world = this;
    const pending = (op: Omit<Op, 'resolve' | 'reject'>) => new Promise((resolve, reject) => { world.ops.push({ ...op, resolve, reject }); });
    const engine = {
      id: E, label: 'Agent', capabilities: { interrupt: true },
      send(_id: string, input: { prompt: string }) {
        if (world.openTurn) world.violate('one-at-a-time', `engine.send("${input.prompt}") while the turn "${world.openTurn.prompt}" is still running`);
        world.entry(input.prompt).sent++;
        const emitter = new modules.EngineEvents();
        world.openTurn = { prompt: input.prompt, emitter };
        return emitter;
      },
      read: () => pending({ kind: 'read', turn: world.openTurn?.prompt ?? null }),
      steer: (_id: string, input: { prompt: string }, emitter: unknown) => pending({ kind: 'steer', prompt: input.prompt, via: world.sendingNow ? 'queue' : 'direct', index: world.sendingNow?.index, turn: world.openTurn?.prompt ?? null, emitter }),
      interrupt: (_id: string, emitter: unknown) => pending({ kind: 'interrupt', turn: world.openTurn?.prompt ?? null, emitter }),
    };
    this.hub = new modules.EventHub();
    this.service = new modules.RunService({ get: () => engine, engines: new Map([[E, engine]]) }, this.hub);
  }
  sendingNow: { index: number } | null = null;
  entry(prompt: string) { let item = this.ledger.get(prompt); if (!item) { item = { order: 0, sent: 0, steered: 0, returned: 0, refused: 0 }; this.ledger.set(prompt, item); } return item; }
  violate(property: Property, detail: string) { this.violations.push({ property, detail }); }
  queue(): Array<{ id: string; prompt: string }> { return this.service.queued(E, S); }
  running(): boolean { return !!this.service.get(E, S); }
  // A call into RunService that may refuse (a status on the error) but must not break.
  attempt(what: string, fn: () => unknown, refused: (err: any) => void): void {
    const broke = (err: any) => { if (err && typeof err === 'object' && err.status) refused(err); else this.violate('no-crash', `${what} threw: ${err?.stack || err}`); };
    try { const result = fn(); if (result instanceof Promise) result.catch(broke); } catch (err) { broke(err); }
  }

  // What can happen next, in a fixed order (a history is the list of choices made).
  steps(): Step[] {
    const out: Step[] = [], used = this.used, queue = this.queue(), BOUNDS = this.bounds;
    const send = BOUNDS.sends[used.sends];
    if (send && !this.running()) out.push({ label: `the person sends "${send}" (start)`, run: () => {
      used.sends++; this.entry(send);
      this.attempt('start', () => this.service.start(E, S, { prompt: send, attachments: [] }), () => { this.entry(send).refused++; });
    } });
    const next = BOUNDS.queued[used.queued];
    if (next) out.push({ label: `the person queues "${next}" (enqueue)`, run: () => {
      used.queued++; this.entry(next).order = ++this.orders;
      this.attempt('enqueue', () => this.service.enqueue(E, S, { prompt: next, attachments: [] }), () => { this.entry(next).refused++; });
    } });
    const typed = BOUNDS.steers[used.steers];
    if (typed && this.running()) out.push({ label: `the person types "${typed}" into the running turn (steer)`, run: () => {
      used.steers++; this.entry(typed);
      this.attempt('steer', () => this.service.steer(E, S, { prompt: typed, attachments: [] }).then((result: any) => { if (result?.status === 'queued') this.entry(typed).order = ++this.orders; }), () => { this.entry(typed).refused++; });
    } });
    if (used.sendNow < BOUNDS.sendNow) queue.forEach((item, index) => out.push({ label: `the person presses "send now" on queued "${item.prompt}" (steerQueued)`, run: () => {
      used.sendNow++; this.sendingNow = { index };
      // Refused with a status after the engine said no: the message is back in the queue (checked by exactly-once).
      this.attempt('steerQueued', () => this.service.steerQueued(E, S, item.id), () => {});
      this.sendingNow = null;
    } }));
    if (used.takeBack < BOUNDS.takeBack) queue.forEach(item => out.push({ label: `the person takes queued "${item.prompt}" back to edit (dequeue)`, run: () => {
      used.takeBack++;
      this.attempt('dequeue', () => { this.service.dequeue(E, S, item.id); this.entry(item.prompt).returned++; }, () => {});
    } }));
    if (used.stops < BOUNDS.stops && this.running()) out.push({ label: 'the person presses stop (interrupt)', run: () => {
      used.stops++; this.attempt('interrupt', () => this.service.interrupt(E, S), () => {});
    } });
    // The engine's answers, in any order.
    this.ops.forEach((op, at) => {
      const done = () => { this.ops.splice(at, 1); };
      if (op.kind === 'read') {
        const busy = this.desktopBusy || !!this.openTurn;
        out.push({ label: `engine.read answers: the desktop is ${busy ? 'busy' : 'idle'}`, run: () => { done(); op.resolve({ session: { status: busy ? 'busy' : 'idle' }, turns: [] }); } });
        if (used.readFailures < this.bounds.readFailures) out.push({ label: 'engine.read fails', run: () => { used.readFailures++; done(); op.reject(new Error('read failed')); } });
      } else if (op.kind === 'steer') {
        // A turn that is running can take the message; without one, the engine can only say no.
        if (this.openTurn) out.push({ label: `engine.steer takes "${op.prompt}" into the running turn`, run: () => { done(); this.entry(op.prompt!).steered++; op.resolve({}); } });
        out.push({ label: `engine.steer cannot take "${op.prompt}": queue it (fallback: 'queue')`, run: () => { done(); op.reject(Object.assign(new Error('这一轮没法插进去，消息已排队'), { fallback: 'queue' })); } });
        if (used.steerErrors < this.bounds.steerErrors) out.push({ label: `engine.steer fails for "${op.prompt}"`, run: () => { used.steerErrors++; done(); op.reject(Object.assign(new Error('steer failed'), { status: 502 })); } });
      } else {
        out.push({ label: 'engine.interrupt answers: stopped', run: () => { done(); if (this.openTurn && this.openTurn.emitter === op.emitter) this.openTurn = null; op.resolve({}); } });
        out.push({ label: 'engine.interrupt answers: stopping, the record will say when ({ pending: true })', run: () => { done(); op.resolve({ pending: true }); } });
      }
    });
    if (this.openTurn) out.push({ label: `the turn "${this.openTurn.prompt}" ends (the engine emits completed)`, run: () => { const turn = this.openTurn!; this.openTurn = null; turn.emitter.emit('completed', {}); } });
    const timer = dueTimer();
    if (timer) out.push({ label: `time passes: the ${timer.delay} ms timer fires`, run: () => {
      clock.timers = clock.timers.filter(item => item !== timer); clock.now = Math.max(clock.now, timer.due);
      try { timer.fn(); } catch (err: any) { this.violate('no-crash', `a timer threw: ${err?.stack || err}`); }
    } });
    if (!this.desktopBusy && used.desktopTurns < BOUNDS.desktopTurns && !this.openTurn) out.push({ label: 'the desktop app starts a turn of its own', run: () => { used.desktopTurns++; this.desktopBusy = true; } });
    if (this.desktopBusy) out.push({ label: 'the desktop app\'s own turn ends', run: () => { this.desktopBusy = false; } });
    return out;
  }

  check(): void {
    const queue = this.queue();
    for (const err of this.rejections.splice(0)) this.violate('no-crash', `a promise was left rejected: ${(err as any)?.stack || err}`);
    for (const [prompt, item] of this.ledger) {
      const waiting = queue.filter(entry => entry.prompt === prompt).length;
      const onItsWay = this.ops.filter(op => op.kind === 'steer' && op.prompt === prompt).length;
      const places = waiting + onItsWay + item.sent + item.steered + item.returned + item.refused;
      if (places !== 1) this.violate('exactly-once', `"${prompt}" is in ${places} places: in the queue ${waiting}, on its way into the turn ${onItsWay}, sent as a turn ${item.sent}, taken into a turn ${item.steered}, taken back ${item.returned}, refused ${item.refused}`);
    }
    const orders = queue.map(entry => this.entry(entry.prompt).order);
    if (orders.some((order, at) => at > 0 && order < orders[at - 1]!)) this.violate('in-order', `the queue is [${queue.map(entry => entry.prompt).join(', ')}], but they were queued in the order [${[...queue].sort((a, b) => this.entry(a.prompt).order - this.entry(b.prompt).order).map(entry => entry.prompt).join(', ')}]`);
    if (!this.ops.length && !dueTimer() && !this.running() && !this.desktopBusy && !this.openTurn && queue.length) this.violate('no-stuck', `nothing is running and nothing is pending, yet [${queue.map(entry => entry.prompt).join(', ')}] still waits in the queue`);
  }

  // Everything a later step's outcome can depend on. Two histories with the same print go the same way.
  print(): string {
    return JSON.stringify([
      this.queue().map(entry => entry.prompt), this.service.get(E, S)?.run.userPrompt ?? null, this.openTurn?.prompt ?? null, this.desktopBusy,
      [...this.service.draining.keys()].length,
      this.ops.map(op => [op.kind, op.prompt, op.via, op.index, op.turn, op.emitter === this.openTurn?.emitter]),
      clock.timers.filter(timer => timer.due - clock.now <= HORIZON_MS).sort((a, b) => a.due - b.due || a.seq - b.seq).map(timer => [timer.delay, timer.due - clock.now]),
      [...this.ledger].map(([prompt, item]) => [prompt, item.order, item.sent, item.steered, item.returned, item.refused]), this.used,
    ]);
  }
}

// ── the search ───────────────────────────────────────────────────────────────────────────────
interface Found { property: Property; detail: string; history: string[] }
async function replay(modules: Modules, bounds: Bounds, choices: number[]): Promise<{ world: World; history: string[] }> {
  const world = new World(modules, bounds), history: string[] = [];
  const onRejection = (err: unknown) => { world.rejections.push(err); };
  process.on('unhandledRejection', onRejection);
  try {
    for (const choice of choices) {
      const step = world.steps()[choice];
      if (!step) throw new Error(`replay lost its way at "${history.at(-1)}": the same choices led somewhere else (the run is not repeatable)`);
      history.push(step.label); step.run(); await settle();
    }
    await settle();
  } finally { process.off('unhandledRejection', onRejection); }
  world.check();
  return { world, history };
}
async function explore(modules: Modules, bounds: Bounds, depth = DEPTH): Promise<{ found: Found[]; states: number; histories: number; cut: number }> {
  const seen = new Set<string>(), found = new Map<Property, Found>();
  let frontier: number[][] = [[]], histories = 0, cut = 0;
  for (let level = 0; frontier.length; level++) {
    const next: number[][] = [];
    for (const choices of frontier) {
      const { world, history } = await replay(modules, bounds, choices); histories++;
      let stop = false;
      for (const violation of world.violations) {
        if (!found.has(violation.property)) found.set(violation.property, { ...violation, history });
        // A queue out of order is still a queue: what follows is explored. Anything else has
        // broken the books this check keeps, so the history ends there.
        if (violation.property !== 'in-order') stop = true;
      }
      if (stop) continue;
      const print = world.print();
      if (seen.has(print)) continue;
      seen.add(print);
      const count = world.steps().length;
      if (level >= depth) { if (count) cut++; continue; }
      for (let choice = 0; choice < count; choice++) next.push([...choices, choice]);
    }
    frontier = next;
  }
  return { found: [...found.values()], states: seen.size, histories, cut };
}
async function load(src: string): Promise<Modules> {
  const from = (file: string) => import(pathToFileURL(path.join(src, file)).href);
  const [run, hub, types] = await Promise.all([from('server/core/run-service.ts'), from('server/core/event-hub.ts'), from('server/types.ts')]);
  return { RunService: run.RunService, EventHub: hub.EventHub, EngineEvents: types.EngineEvents };
}
function tell(found: Found): string {
  return [`  ${found.property}: ${PROPERTIES[found.property]}`, `  Harm: ${HARM[found.property]}`, '  Shortest history that breaks it:', ...found.history.map((label, at) => `    ${String(at + 1).padStart(2)}. ${label}`), `  Then: ${found.detail}`].join('\n');
}

// ── broken copies: each property must be seen to fail ────────────────────────────────────────
// One edit to run-service.ts each. `find` must be in the file exactly once; when the code moves on
// and it is not, the self-test says so and the mutant is brought up to date.
const MUTANTS: Array<{ name: string; breaks: Property; what: string; find: string; replace: string }> = [
  { name: 'send-now-forgets-on-failure', breaks: 'exactly-once', what: 'steerQueued does not put the message back when the turn cannot take it',
    find: `back.splice(later < 0 ? back.length : later, 0, item); this.queues.set(key, back); this.hub.pinned.add(key);`, replace: `this.queues.set(key, back); this.hub.pinned.add(key);` },
  { name: 'send-now-keeps-a-copy', breaks: 'exactly-once', what: 'steerQueued leaves the message in the queue while it also goes into the turn',
    find: `const [item] = list.splice(index, 1);\n    if (!item) throw failure('这条排队消息已经发出或不存在', 409);\n    if (!list.length) this.queues.delete(key);\n    this.publishQueue(engineId, id);\n    try { return await this.deliver(engineId, id, item.input); }`,
    replace: `const item = list[index];\n    if (!item) throw failure('这条排队消息已经发出或不存在', 409);\n    this.publishQueue(engineId, id);\n    try { return await this.deliver(engineId, id, item.input); }` },
  { name: 'start-does-not-refuse', breaks: 'one-at-a-time', what: 'start no longer refuses a chat that has a turn running, and drain no longer looks again after reading',
    find: `if (this.active.has(key)) throw failure('当前会话已有任务正在执行', 409);`, replace: `` },
  { name: 'turn-end-does-not-drain', breaks: 'no-stuck', what: 'the end of a turn no longer sends the next queued message',
    find: `if (this.queues.get(key)?.length) setTimeout(() => this.drain(engineId, id), 400).unref?.();`, replace: `` },
  { name: 'send-now-returns-to-old-index', breaks: 'in-order', what: 'steerQueued puts a refused message back at the index it was taken from (the bug fixed on 2026-12-10)',
    find: `back.splice(later < 0 ? back.length : later, 0, item);`, replace: `back.splice(Math.min(index, back.length), 0, item);` },
];
const SECOND_EDIT: Record<string, { find: string; replace: string }> = {
  'start-does-not-refuse': { find: `        if (this.active.has(key)) break;\n        if (busy)`, replace: `        if (busy)` },
};
async function selfTest(): Promise<boolean> {
  const scratch = path.join(ROOT, '.verify', 'run-queue');
  fs.mkdirSync(path.join(ROOT, '.verify'), { recursive: true });
  if (!fs.existsSync(path.join(ROOT, '.verify', '.gitignore'))) fs.writeFileSync(path.join(ROOT, '.verify', '.gitignore'), '*\n');
  fs.rmSync(scratch, { recursive: true, force: true });
  let ok = true;
  try {
    for (const mutant of MUTANTS) {
      // A copy of the sources inside the checkout (so its imports find node_modules), with one edit.
      const src = path.join(scratch, mutant.name, 'src');
      fs.cpSync(path.join(ROOT, 'src'), src, { recursive: true, filter: file => !file.includes(`${path.sep}client${path.sep}`) && !file.includes(`${path.sep}native${path.sep}`) });
      const file = path.join(src, 'server/core/run-service.ts');
      let text = fs.readFileSync(file, 'utf8');
      const edits = [mutant, ...(SECOND_EDIT[mutant.name] ? [SECOND_EDIT[mutant.name]!] : [])];
      const missing = edits.find(edit => text.split(edit.find).length !== 2);
      if (missing) { ok = false; console.log(`FAIL  ${mutant.name}: its edit no longer fits run-service.ts (the code moved on). Bring the mutant in this file up to date:\n      ${missing.find.split('\n')[0]}`); continue; }
      for (const edit of edits) text = text.replace(edit.find, () => edit.replace);
      fs.writeFileSync(file, text);
      const modules = await load(src), reported = new Set<Property>();
      let hit: Found | undefined, where = '';
      for (const scenario of SCENARIOS) {
        const result = await explore(modules, scenario.bounds);
        for (const item of result.found) reported.add(item.property);
        hit = result.found.find(item => item.property === mutant.breaks);
        if (hit) { where = scenario.name; break; }
      }
      if (hit) console.log(`ok    ${mutant.name}: ${mutant.what} → ${mutant.breaks} fails after ${hit.history.length} steps (scenario ${where})`);
      else { ok = false; console.log(`FAIL  ${mutant.name}: ${mutant.what}, yet ${mutant.breaks} still holds. The check cannot see this break.${reported.size ? ` (It did report: ${[...reported].join(', ')})` : ''}`); }
    }
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
  return ok;
}

// ── run ──────────────────────────────────────────────────────────────────────────────────────
interface Known { property: Property; summary: string }
const known: Known[] = JSON.parse(fs.readFileSync(path.join(HERE, 'known-findings.json'), 'utf8'));
installClock();
let failed = false;
try {
  if (args.includes('--self-test')) failed = !(await selfTest());
  else {
    const modules = await load(path.join(ROOT, 'src')), only = option('only'), all: Found[] = [];
    const scenarios = SCENARIOS.filter(scenario => !only || scenario.name === only);
    if (!scenarios.length) { console.log(`No scenario "${only}". There are: ${SCENARIOS.map(scenario => scenario.name).join(', ')}`); process.exit(1); }
    console.log('RunService queue (src/server/core/run-service.ts), every order of events in each scenario:');
    for (const scenario of scenarios) {
      const started = Date.now(), result = await explore(modules, scenario.bounds);
      console.log(`  ${scenario.name}: ${scenario.about}. ${result.states} states, ${result.histories} histories, ${((Date.now() - started) / 1000).toFixed(1)} s${result.cut ? `. NOT COMPLETE: ${result.cut} histories were cut at ${DEPTH} steps` : ', searched to the end'}`);
      if (result.cut) failed = true;
      // Of each property, the shortest history over all scenarios.
      for (const item of result.found) { const had = all.findIndex(other => other.property === item.property); if (had < 0) all.push(item); else if (item.history.length < all[had]!.history.length) all[had] = item; }
    }
    const result = { found: all };
    for (const property of Object.keys(PROPERTIES) as Property[]) {
      const found = result.found.find(item => item.property === property), listed = known.find(item => item.property === property);
      if (!found && !listed) console.log(`ok    ${property}`);
      else if (found && listed) console.log(`KNOWN ${property}: still broken, as recorded in known-findings.json (${listed.summary})\n${tell(found)}`);
      else if (found) { failed = true; console.log(`FAIL  ${property}\n${tell(found)}`); }
      else { failed = true; console.log(`FAIL  ${property} holds now, but known-findings.json still lists it as broken. Remove its entry.`); }
    }
  }
} finally { restoreClock(); }
process.exit(failed ? 1 : 0);
