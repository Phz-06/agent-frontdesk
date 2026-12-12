import { test } from 'node:test';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server/server.js';
import { loadConfig } from '../src/server/config.js';
import { PluginHost } from '../src/server/core/plugin-host.js';
import { indexCommands, rankCommands, sectionHeads } from '../src/client/js/slash-menu.js';
import { required } from './support.js';
import type { CommandsInput, Engine, SlashCommand } from '../src/shared/contract.js';

// A console on a free port with these engines; `get` answers with the status and parsed body.
async function serve(t: { after(fn: () => Promise<void>): void }, ...engines: Engine[]) {
  const host = new PluginHost();
  for (const engine of engines) host.register(engine);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-commands-'));
  const context = await createApp({ host, config: { ...loadConfig(), uploadsDir: directory, defaultCwd: '/work' } });
  const server = context.app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : ''}`;
  t.after(async () => { await context.dispose(); await new Promise(resolve => server.close(resolve)); fs.rmSync(directory, { recursive: true }); });
  return async (url: string): Promise<{ status: number; data: unknown }> => { const response = await fetch(base + url); return { status: response.status, data: await response.json() }; };
}
const engineWith = (id: string, extra: Partial<Engine> = {}): Engine => ({ id, label: id, capabilities: { commands: true }, ...required, ...extra });

test('the "/" list reaches the page bounded: names as typed after "/", each once, short one-line texts, at most 1000', async t => {
  const asked: CommandsInput[] = [];
  // What a careless plugin returns: whatever its own parsing made, typed as the contract says.
  const loose = (items: unknown): SlashCommand[] => JSON.parse(JSON.stringify(items));
  let answer: SlashCommand[] = [];
  const get = await serve(t, engineWith('messy', { commands: input => { asked.push(input); return answer; } }));
  answer = loose([
    { name: '  review  ', description: 'Review\n  a pull request', argumentHint: ' [pr] ', section: 'Commands' },
    { name: 'two words', description: 'has a space inside its name' },
    { name: '/init', description: 'x'.repeat(5000), section: '' },
    { name: 'review', description: 'a later duplicate' },
    { name: '' }, { description: 'no name' }, 'compact', null, { name: 42 },
    { name: 'n'.repeat(201) },
    { name: 'pstack:poteto-mode', argumentHint: 7, section: 'Skills' },
  ]);
  const messy = await get('/api/commands/messy?cwd=/work/project/../app&session=abc-123');
  assert.equal(messy.status, 200);
  assert.deepEqual(messy.data, [
    { name: 'review', description: 'Review a pull request', argumentHint: '[pr]', section: 'Commands' },
    { name: 'init', description: 'x'.repeat(300) },
    { name: 'pstack:poteto-mode', section: 'Skills' },
  ]);
  assert.deepEqual(asked.at(-1), { cwd: '/work/app', sessionId: 'abc-123' });
  // A folder that is not an absolute path is no folder; a new chat has no session.
  await get('/api/commands/messy?cwd=relative/dir');
  assert.deepEqual(asked.at(-1), { cwd: '', sessionId: null });
  answer = Array.from({ length: 1500 }, (_, n) => ({ name: `c${n}` }));
  const long = await get('/api/commands/messy');
  assert.ok(Array.isArray(long.data)); assert.equal(long.data.length, 1000);
  answer = loose({ name: 'not a list' });
  assert.deepEqual((await get('/api/commands/messy')).data, []);
  const before = asked.length;
  assert.equal((await get('/api/commands/messy?session=../../etc')).status, 400, 'a session is an id');
  assert.equal(asked.length, before, 'the engine is not asked for a malformed session');
});

test('an engine without a "/" menu lists nothing, and an engine that fails says why with its status', async t => {
  const get = await serve(t, engineWith('plain', { capabilities: {} }),
    engineWith('failing', { commands: () => { throw Object.assign(new Error('desktop app not running'), { status: 503 }); } }));
  assert.deepEqual(await get('/api/commands/plain?cwd=/work'), { status: 200, data: [] });
  assert.deepEqual(await get('/api/commands/failing?cwd=/work'), { status: 503, data: { error: 'desktop app not running' } });
  assert.equal((await get('/api/commands/absent')).status, 404);
});

const desktop: SlashCommand[] = [
  { name: 'simplify', description: 'Review the changed code' },
  { name: 'preview' },
  { name: 'code-review' },
  { name: 'review' },
  { name: 'pstack:revise' },
  { name: 'Revert' },
  { name: 'init' },
];
const ranked = (query: string): string[] => rankCommands(indexCommands(desktop), query).map(position => desktop[position]?.name ?? '?');

test('the menu ranks a name starting with the query first, then a part of the name, then inside it, then the description, each in the desktop\'s order', () => {
  assert.deepEqual(ranked('rev'), ['review', 'Revert', 'code-review', 'pstack:revise', 'preview', 'simplify']);
  assert.deepEqual(ranked('REV'), ranked('rev'), 'letters match whatever their case');
  assert.deepEqual(ranked(''), desktop.map(item => item.name), 'nothing typed: the desktop\'s list as it is');
  assert.deepEqual(ranked('zzz'), []);
});

test('section headings go where a section starts, and only where one is set', () => {
  assert.deepEqual([...sectionHeads(desktop)], [], 'a flat list has no heading');
  assert.deepEqual([...sectionHeads([
    { name: 'a', section: 'Commands' }, { name: 'b', section: 'Commands' }, { name: 'c' }, { name: 'd', section: 'Skills' }, { name: 'e', section: 'Commands' },
  ])], [[0, 'Commands'], [3, 'Skills'], [4, 'Commands']]);
});
