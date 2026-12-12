import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeCommands } from '../src/server/claude-commands.js';
import { CodexBridge } from '../src/server/codex-bridge.js';
import { AntigravityBridge } from '../src/server/antigravity-bridge.js';
import { at, dig, fake, must, respond } from './support.js';
import type { CodexDesktopIpc } from '../src/server/codex-desktop.js';
import type { DesktopAutomation } from '../src/server/core/desktop-automation.js';

function tree(root: string, files: Record<string, string>): string {
  for (const [file, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); }
  return root;
}
const temp = (name: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)));
const skill = (fields: string, body = 'Body.') => `---\n${fields}\n---\n${body}\n`;
// An Electron app archive holding one file, as the desktop app ships its bundles.
function writeAsar(file: string, inside: string, text: string): void {
  const parts = inside.split('/'), body = Buffer.from(text);
  let node: object = { [parts.at(-1) ?? '']: { size: body.length, offset: '0' } };
  for (const dir of parts.slice(0, -1).reverse()) node = { [dir]: { files: node } };
  const header = Buffer.from(JSON.stringify({ files: node })), prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(header.length + 8, 4); prefix.writeUInt32LE(header.length, 12);
  fs.writeFileSync(file, Buffer.concat([prefix, header, body]));
}

test('Claude: skills, commands, synced skills and enabled plugins, as the desktop lists them for a folder', () => {
  const root = temp('claude-slash'), claudeHome = path.join(root, 'home/.claude'), cwd = path.join(root, 'repo/app');
  const kit = path.join(root, 'plugins/kit'), proj = path.join(root, 'plugins/proj'), elsewhere = path.join(root, 'plugins/elsewhere');
  tree(claudeHome, {
    'skills/a1/SKILL.md': skill("name: tidy\ndescription: 'It''s tidy'"),
    'skills/hidden/SKILL.md': skill('name: hidden\nuser-invocable: false\ndescription: x'),
    'skills/noisy/SKILL.md': skill('description: switched off in settings'),
    'skills/folded/SKILL.md': skill('description: >\n  Folds over\n  two lines\nargument-hint: "[path]"'),
    'skills/synced/b1/manifest.json': JSON.stringify({ skills: [{ name: 'docs', description: 'Editable docs' }] }),
    'commands/review.md': 'Review the diff\nthen say what broke\n',
    'commands/git/commit.md': skill('argument-hint: [message]\ndescription: Commit'),
    'settings.json': JSON.stringify({ skillOverrides: { noisy: 'off' }, enabledPlugins: { 'kit@market': true, 'elsewhere@market': true, 'idle@market': false } }),
    'plugins/installed_plugins.json': JSON.stringify({ version: 2, plugins: {
      'kit@market': [{ scope: 'user', installPath: kit }], 'idle@market': [{ scope: 'user', installPath: kit }],
      'proj@market': [{ scope: 'project', installPath: proj, projectPath: cwd }], 'elsewhere@market': [{ scope: 'project', installPath: elsewhere, projectPath: '/some/other/project' }],
    } }),
  });
  tree(kit, { '.claude-plugin/plugin.json': JSON.stringify({ name: 'kit' }), 'skills/lint/SKILL.md': skill('description: Lint'), 'commands/ship.md': skill('description: Ship') });
  tree(proj, { 'skills/fmt/SKILL.md': skill('description: Format') });
  tree(elsewhere, { 'skills/nope/SKILL.md': skill('description: not this folder') });
  // A parent folder's project skills count too; the project's own enabled plugins and a command named like the person's.
  tree(path.join(root, 'repo'), { '.claude/skills/deploy/SKILL.md': skill('description: Deploy') });
  tree(cwd, { '.claude/settings.json': JSON.stringify({ enabledPlugins: { 'proj@market': true } }), '.claude/commands/review.md': skill('description: the project review') });

  const list = claudeCommands({ claudeHome, appAsar: path.join(root, 'no-app/app.asar'), home: path.join(root, 'home') }, cwd);
  assert.deepEqual(list.map(command => command.name), ['anthropic-skills:docs', 'deploy', 'folded', 'git:commit', 'kit:lint', 'kit:ship', 'proj:fmt', 'review', 'tidy']);
  const named = (name: string) => must(list.find(command => command.name === name), name);
  assert.equal(named('tidy').description, "It's tidy");
  assert.deepEqual([named('folded').description, named('folded').argumentHint], ['Folds over two lines', '[path]']);
  assert.equal(named('review').description, 'Review the diff', 'the person\'s command wins over the project\'s, and a command without a description is described by its first line');
  assert.equal(named('git:commit').argumentHint, '[message]');
  assert.equal(named('anthropic-skills:docs').description, 'Editable docs');
  // No folder: only what is the person's own.
  assert.deepEqual(claudeCommands({ claudeHome, appAsar: path.join(root, 'no-app/app.asar'), home: path.join(root, 'home') }, '').map(command => command.name), ['anthropic-skills:docs', 'folded', 'git:commit', 'kit:lint', 'kit:ship', 'review', 'tidy']);
  fs.rmSync(root, { recursive: true });
});

test('Claude: an edited skill is read again, an unchanged one is not', () => {
  const root = temp('claude-edit'), claudeHome = path.join(root, '.claude'), file = path.join(claudeHome, 'skills/plan/SKILL.md');
  const places = { claudeHome, appAsar: path.join(root, 'none.asar'), home: root };
  const before = new Date('2026-01-01T00:00:00Z'), after = new Date('2026-01-01T00:00:05Z');
  tree(claudeHome, { 'skills/plan/SKILL.md': skill('description: one') }); fs.utimesSync(file, before, before);
  const description = () => claudeCommands(places, '').find(command => command.name === 'plan')?.description;
  assert.equal(description(), 'one');
  // Same size and mtime: the list is served from what was read before, so the new text is not seen.
  fs.writeFileSync(file, skill('description: two')); fs.utimesSync(file, before, before);
  assert.equal(description(), 'one');
  fs.utimesSync(file, after, after);
  assert.equal(description(), 'two');
  fs.rmSync(root, { recursive: true });
});

test('Claude: built-ins come from the desktop\'s own table, less the commands the desktop answers itself', () => {
  const root = temp('claude-asar'), appAsar = path.join(root, 'app.asar');
  writeAsar(appAsar, '.vite/build/index.chunk-a1.js', 'var a=1;var qL=[{name:"autocompact",description:"Set how full",argumentHint:"[auto]"},{name:"goal",description:"Set a goal \\u2014 keep going",argumentHint:"<condition>"},{name:"clear",description:"Clear",aliases:["reset","new"]},{name:"rename",description:"Rename"}],JL=class e{};');
  writeAsar(path.join(root, 'ion-dist.asar'), 'assets/v1/cabc2328b-x1.js', 'var OA=[{name:"autocompact",gate:e=>e.hostInterceptSurface},{name:"rename",inSlot:!0,gate:e=>!0}];function zV(){throw Error("HOST_SLASH_COMMANDS duplicate: x")}');
  const places = { claudeHome: path.join(root, '.claude'), appAsar, home: root };
  assert.deepEqual(claudeCommands(places, ''), [{ name: 'goal', description: 'Set a goal — keep going', argumentHint: '<condition>' }]);
  fs.rmSync(root, { recursive: true });
});

test('Codex: custom prompts are listed, and "/prompts:<id> …" reaches the desktop expanded, as its composer sends it', async () => {
  const codexHome = tree(temp('codex-slash'), {
    'prompts/draft.md': '---\ndescription: "Draft a fix"\nargument-hint: <bug>\n---\n\nDraft a fix for this.\n',
    'prompts/bare.md': 'Just this text.\n',
    'prompts/team/nested.md': 'not listed: prompts are read from the top level only',
    'prompts/notes.txt': 'not a prompt',
  });
  const bridge = new CodexBridge({ codexBin: 'codex', codexHome });
  // As the page receives it (JSON).
  assert.deepEqual(JSON.parse(JSON.stringify(bridge.commands())), [{ name: 'prompts:bare' }, { name: 'prompts:draft', description: 'Draft a fix', argumentHint: '<bug>' }]);
  assert.equal(bridge.expandPrompt('/prompts:draft the login bug'), 'Draft a fix for this.\nthe login bug');
  assert.equal(bridge.expandPrompt('/prompts:bare'), 'Just this text.');
  for (const unchanged of ['/prompts:missing x', '/prompts:team/nested', 'see /prompts:draft', '/review']) assert.equal(bridge.expandPrompt(unchanged), unchanged);

  // Every way a message leaves for the desktop carries the expanded text: the queue, a steer, a new chat.
  const sent: Array<[string, unknown]> = [], steered: unknown[] = [];
  let listed = 0;
  bridge.desktop = fake<CodexDesktopIpc>({ steer: async request => { steered.push(request); } });
  bridge.start = async () => {};
  bridge.wake = async () => {};
  bridge.send = async (method, params) => {
    sent.push([method, params]);
    if (method === 'thread/read') return { result: { thread: { id: 'th', path: '/x', turns: [] } } };
    if (method === 'thread/list') return { result: { data: listed++ ? [{ id: 'new', preview: 'Draft a fix for this.' }] : [] } };
    return { result: {} };
  };
  const run = bridge.startTurn({ threadId: 'th', prompt: '/prompts:draft queued' });
  while (!sent.some(([method]) => method === 'thread/queue/add')) await new Promise(resolve => setTimeout(resolve, 5));
  run.emit('interrupt');
  assert.equal(dig(must(sent.find(([method]) => method === 'thread/queue/add'))[1], 'input', 0, 'text'), 'Draft a fix for this.\nqueued');
  await bridge.steerTurn('th', { prompt: '/prompts:draft mid-turn' });
  assert.deepEqual([dig(steered, 0, 'prompt'), dig(steered, 0, 'inputs', 0, 'text')], ['Draft a fix for this.\nmid-turn', 'Draft a fix for this.\nmid-turn']);
  const typed: unknown[] = [];
  bridge.ui = fake<DesktopAutomation>({ check: async () => ({ available: true }), run: async (_args, options) => { typed.push(options?.input); return { ok: true }; } });
  await bridge.create({ prompt: '/prompts:draft new chat' });
  bridge.observe('new').emit('interrupt');
  assert.deepEqual(typed, ['Draft a fix for this.\nnew chat']);
  fs.rmSync(codexHome, { recursive: true });
});

test('Antigravity: the language server\'s workflows and commands are listed, and a message naming one is sent as that pick', async () => {
  const goal = { name: 'goal', type: 'SLASH_COMMAND_TYPE_SYSTEM', icon: 'timer', modelFacingText: 'Run until done' };
  const answers: Record<string, unknown> = {
    GetCascadeModelConfigData: { clientModelConfigs: [{ label: 'Flash', modelOrAlias: { model: 'MODEL_A' } }] },
    GetAllWorkflows: { workflows: [{ name: 'deploy', path: '/w/.agent/workflows/deploy.md', description: 'Ship it', content: 'Deploy steps' }] },
    GetSlashCommands: { commands: [{ info: goal, title: 'goal', description: 'Run until the goal is met.\n' }, { info: { name: 'browser', type: 'SLASH_COMMAND_TYPE_SYSTEM' }, description: 'Browser agent' }] },
  };
  const dir = temp('agy-slash');
  const bridge = new AntigravityBridge({ agyHome: dir, agentapiBin: '/bin/false', catalogs: {} }, { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9', ANTIGRAVITY_CSRF_TOKEN: 'csrf' });
  const calls: Array<{ method: string; body: unknown }> = [];
  bridge.fetch = async (url, options) => { const method = String(url).split('/').at(-1) ?? ''; calls.push({ method, body: JSON.parse(String(options?.body)) }); return respond(answers[method] ?? {}); };

  assert.deepEqual(await bridge.commands({ cwd: '/w', sessionId: null }), [{ name: 'deploy', description: 'Ship it' }, { name: 'goal', description: 'Run until the goal is met.' }]);
  assert.deepEqual(calls.find(call => call.method === 'GetSlashCommands')?.body, { workspaceUris: ['file:///w'], cascadeConfig: { plannerConfig: { requestedModel: { model: 'MODEL_A' } } } });
  assert.deepEqual(calls.find(call => call.method === 'GetAllWorkflows')?.body, { workspaceUris: ['file:///w'] });

  const itemsSent = async (prompt: string) => { calls.length = 0; await bridge.sendUserMessage('c1', prompt); return dig(must(calls.find(call => call.method === 'SendUserCascadeMessage')).body, 'items'); };
  assert.deepEqual(await itemsSent('/goal finish the tests'), [{ item: { slashCommand: { info: goal, argumentValues: {} } } }, { text: ' finish the tests' }]);
  assert.deepEqual(await itemsSent('/deploy now'), [{ item: { recipe: { recipeId: '/w/.agent/workflows/deploy.md', title: 'deploy', description: 'Ship it', systemPrompt: 'Deploy steps', uri: 'file:///w/.agent/workflows/deploy.md' } } }, { text: ' now' }]);
  assert.deepEqual(await itemsSent('/goal'), [{ item: { slashCommand: { info: goal, argumentValues: {} } } }]);
  for (const text of ['plain words', '/browser open it', '/unknown thing']) assert.deepEqual(await itemsSent(text), [{ text }]);
  assert.ok(!calls.some(call => call.method === 'GetSlashCommands'), 'the chat\'s list is asked once and kept');
  await bridge.steer('c1', { prompt: '/goal also this', attachments: [] });
  assert.deepEqual(dig(at(calls, -1).body, 'items', 0, 'item', 'slashCommand', 'info', 'name'), 'goal');

  // No language server running: nothing to list.
  const down = new AntigravityBridge({ agyHome: dir, agentapiBin: '/bin/false', catalogs: {} }, {});
  assert.deepEqual(await down.commands({ cwd: '/w', sessionId: null }), []);
  fs.rmSync(dir, { recursive: true });
});
