// The Claude desktop's "/" menu for a Code session, as it can be read from this machine: the
// built-in commands from the desktop's own fallback table (less the ones the desktop answers
// itself with a picker or a pane), the person's and the project's skills and commands, the
// account's synced skills, and the enabled plugins' skills and commands. MCP prompts are only
// known to a running Claude Code, so they are not listed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readAsarFile } from './services/app-assets.js';
import { readCommandFiles, readJsonFile, type CommandSource } from './services/slash-commands.js';
import { bag, get, list, parseJson, str } from '../shared/guards.js';
import type { SlashCommand } from '../shared/contract.js';

/** Where Claude's files are: its home (~/.claude), and the desktop app whose built-in table is read. */
export interface ClaudeCommandPlaces { claudeHome: string; appAsar: string; home?: string }

// The desktop's fallback list (`qL`, what it shows without a live session) in its main-process bundle,
// and its host command table (`OA`, the names it intercepts) in the page bundle.
const BUILTIN_TABLE = { pattern: /^\/\.vite\/build\/index\.chunk-[^/]+\.js$/, anchor: '{name:"autocompact",description:' };
const HOST_TABLE = { pattern: /^\/assets\/v1\/cabc2328b-[^/]+\.js$/, anchor: 'HOST_SLASH_COMMANDS duplicate' };
// Names the desktop answers itself (a new chat, its model, effort and speed menus), kept out even
// when the host table cannot be read.
const HANDLED_HERE = ['clear', 'new', 'reset', 'model', 'effort', 'fast'];

// A JavaScript literal of plain data, read as JSON with its keys quoted; app code is never run.
function literalAt(source: string, start: number): unknown {
  let out = '', depth = 0, quote = false;
  for (let i = start; i < source.length; i++) {
    const c = source[i] ?? '';
    if (quote) { out += c; if (c === '\\') out += source[++i] ?? ''; else if (c === '"') quote = false; continue; }
    if (c === '"') quote = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') { if (--depth === 0) return parseJson(out + c); }
    else if (/[A-Za-z_$]/.test(c) && (out.endsWith('{') || out.endsWith(','))) { const key = /^[\w$]+/.exec(source.slice(i, i + 64))?.[0] ?? c; out += `"${key}"`; i += key.length - 1; continue; }
    out += c;
  }
  return undefined;
}
function readBuiltins(appAsar: string): SlashCommand[] {
  try {
    const source = readAsarFile(appAsar, BUILTIN_TABLE.pattern, { contains: BUILTIN_TABLE.anchor })?.data.toString();
    if (!source) return [];
    const at = source.indexOf(BUILTIN_TABLE.anchor), table = list(literalAt(source, source.lastIndexOf('=[{name:"', at) + 1));
    const host = readAsarFile(path.join(path.dirname(appAsar), 'ion-dist.asar'), HOST_TABLE.pattern, { contains: HOST_TABLE.anchor })?.data.toString() ?? '';
    const handled = new Set([...HANDLED_HERE, ...[...host.matchAll(/\bname:"([^"]+)"/g)].map(match => match[1])]);
    return table.flatMap(entry => {
      const name = str(get(entry, 'name'));
      return name && !handled.has(name) ? [{ name, description: str(get(entry, 'description')), argumentHint: str(get(entry, 'argumentHint')) }] : [];
    });
  } catch { return []; }
}
let builtins: { key: string; commands: SlashCommand[] } | null = null;
function builtinCommands(appAsar: string): SlashCommand[] {
  const key = [appAsar, path.join(path.dirname(appAsar), 'ion-dist.asar')].map(file => { try { return `${file}@${fs.statSync(file).mtimeMs}`; } catch { return file; } }).join('|');
  if (builtins?.key !== key) builtins = { key, commands: readBuiltins(appAsar) };
  return builtins.commands;
}

// The folder and its parents up to (not including) the home folder: each one's .claude is a project layer, nearest first.
function projectLayers(cwd: string, home: string): string[] {
  const layers: string[] = [];
  for (let dir = path.resolve(cwd); dir !== home; dir = path.dirname(dir)) {
    layers.push(path.join(dir, '.claude'));
    if (path.dirname(dir) === dir) break;
  }
  return layers;
}
// Settings merged as Claude Code layers them: the person's, then the project's, then the project's local file.
function settingsOf(claudeHome: string, cwd: string, key: string): Record<string, unknown> {
  const files = [path.join(claudeHome, 'settings.json'), ...(cwd ? ['settings.json', 'settings.local.json'].map(file => path.join(cwd, '.claude', file)) : [])];
  return Object.assign({}, ...files.map(file => bag(get(readJsonFile(file), key)) || {}));
}
// Enabled plugins ("name@marketplace": true), where installed_plugins.json says each is installed for this folder.
function pluginRoots(claudeHome: string, cwd: string): Array<{ prefix: string; root: string }> {
  const installed = bag(get(readJsonFile(path.join(claudeHome, 'plugins', 'installed_plugins.json')), 'plugins')) || {};
  return Object.entries(settingsOf(claudeHome, cwd, 'enabledPlugins')).flatMap(([id, on]) => {
    const root = str(get(list(installed[id]).find(entry => { const project = str(get(entry, 'projectPath')); return !project || (!!cwd && path.resolve(project) === path.resolve(cwd)); }), 'installPath'));
    if (on !== true || !root) return [];
    const name = str(get(readJsonFile(path.join(root, '.claude-plugin', 'plugin.json')), 'name')) || id.split('@')[0] || id;
    return [{ prefix: `${name}:`, root }];
  });
}
// The account's skills the desktop syncs, as their manifests list them.
function syncedSkills(claudeHome: string): SlashCommand[] {
  const dir = path.join(claudeHome, 'skills', 'synced');
  let buckets: string[] = [];
  try { buckets = fs.readdirSync(dir).filter(name => !name.startsWith('.')).sort(); } catch { return []; }
  return buckets.flatMap(bucket => list(get(readJsonFile(path.join(dir, bucket, 'manifest.json')), 'skills')).flatMap(skill => {
    const name = str(get(skill, 'name'));
    return name ? [{ name: `anthropic-skills:${name}`, description: str(get(skill, 'description')) }] : [];
  }));
}

/** The "/" menu of a Claude Code session in this folder: deduplicated by name (first wins) and sorted by name, as the desktop's own list is. */
export function claudeCommands({ claudeHome, appAsar, home = os.homedir() }: ClaudeCommandPlaces, cwd: string): SlashCommand[] {
  const projects = cwd ? projectLayers(cwd, home) : [];
  const sources: CommandSource[] = [
    ...[claudeHome, ...projects].map((dir): CommandSource => ({ dir: path.join(dir, 'skills'), layout: 'skills' })),
    ...[claudeHome, ...projects].map((dir): CommandSource => ({ dir: path.join(dir, 'commands'), layout: 'files', nested: true })),
    ...pluginRoots(claudeHome, cwd).flatMap(({ prefix, root }): CommandSource[] => [
      { dir: path.join(root, 'skills'), layout: 'skills', prefix },
      { dir: path.join(root, 'commands'), layout: 'files', nested: true, prefix },
    ]),
  ];
  const off = settingsOf(claudeHome, cwd, 'skillOverrides');
  const files = readCommandFiles(sources).filter(file => file.fields['user-invocable'] !== 'false' && off[file.name] !== 'off')
    .map(file => ({ name: file.name, description: file.fields['description'] || file.firstLine.slice(0, 120) || undefined, argumentHint: file.fields['argument-hint'] }));
  const seen = new Set<string>();
  return [...builtinCommands(appAsar), ...files, ...syncedSkills(claudeHome)]
    .filter(command => !seen.has(command.name) && !!seen.add(command.name))
    .sort((a, b) => a.name.localeCompare(b.name));
}
