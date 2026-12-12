// The Markdown files desktop agents keep their "/" commands in (Claude's skills and commands,
// Codex's custom prompts), read cheaply enough to ask on every opening of the menu: one readdir
// per folder and one stat per file, and a file is read again only when its mtime or size changed.
// Only the head of a file is read for the menu; a command's body is read when it is sent.
import fs from 'node:fs';
import path from 'node:path';
import { parseJson } from '../../shared/guards.js';

/** Where a desktop keeps Markdown commands of one kind, and how a file there is named in its menu. */
export interface CommandSource {
  /** Absolute folder; a missing one yields nothing. */
  dir: string;
  /** files: each <dir>/<name>.md is a command. skills: each <dir>/<folder>/SKILL.md is one, named by its `name` field, else the folder. */
  layout: 'files' | 'skills';
  /** files only: subfolders count too, their names joined to the file's with ":" (Claude's commands). */
  nested?: boolean;
  /** Put before every name from this folder ("prompts:", "<plugin>:"). */
  prefix?: string;
}
/** A command file as read: its name in the menu, where it is, and its frontmatter as written, for the engine's own rules. */
export interface CommandFile {
  name: string;
  file: string;
  fields: Readonly<Record<string, string>>;
  /** The body's first non-empty line within the head that was read ('' when there is none). */
  firstLine: string;
}
interface Head { mtimeMs: number; size: number; fields: Readonly<Record<string, string>>; firstLine: string }
interface JsonEntry { mtimeMs: number; size: number; value: unknown }

const HEAD_BYTES = 8 * 1024;
const heads = new Map<string, Head>();
const jsons = new Map<string, JsonEntry>();

// The frontmatter fence as Codex's desktop matches it: "---" opening the file, closed by a line starting "---".
const FENCE = /^---[ \t]*\r?\n((?:[^\n]*\n)*?)---(?=\s|$)/;
const KEY = /^([\w-]+)[ \t]*:(.*)$/;

function unquote(value: string): string {
  if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) { try { return String(parseJson(value)); } catch { return value.slice(1, -1); } }
  if (value.length > 1 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  return value;
}
// `key: value` lines, the value continued on indented lines; `>` and `|` blocks keep their lines' joining.
function fieldsOf(block: string): Record<string, string> {
  const fields: Record<string, string> = {}, lines = block.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = KEY.exec(lines[i] ?? '');
    if (!match) continue;
    const [, key = '', rest = ''] = match, start = rest.trim(), more: string[] = [];
    while (i + 1 < lines.length && /^([ \t]|$)/.test(lines[i + 1] ?? '')) more.push((lines[++i] ?? '').trim());
    const tail = more.filter(Boolean);
    fields[key] = /^[>|][+-]?\d*$/.test(start) ? tail.join(start.startsWith('|') ? '\n' : ' ') : unquote([start, ...tail].filter(Boolean).join(' '));
  }
  return fields;
}
/** A command file's text split as the desktops split it: its frontmatter fields and its body. */
export function splitFrontmatter(text: string): { fields: Record<string, string>; body: string } {
  const match = FENCE.exec(text);
  return match ? { fields: fieldsOf(match[1] ?? ''), body: text.slice(match[0].length) } : { fields: {}, body: text };
}

function readHead(file: string, size: number): Pick<Head, 'fields' | 'firstLine'> {
  const fd = fs.openSync(file, 'r');
  let text: string;
  try { const buffer = Buffer.alloc(Math.min(size, HEAD_BYTES)); text = buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, 0)).toString('utf8'); }
  finally { fs.closeSync(fd); }
  // Frontmatter cut off by the head is closed where the head ends, as Claude's desktop reads a skill's name.
  const { fields, body } = splitFrontmatter(FENCE.test(text) || !text.startsWith('---') ? text : `${text}\n---`);
  return { fields, firstLine: body.split('\n').map(line => line.trim()).find(Boolean) ?? '' };
}
function headOf(file: string): Head | null {
  let stat: fs.Stats;
  try { stat = fs.statSync(file); } catch { return null; }
  if (!stat.isFile()) return null;
  const cached = heads.get(file);
  if (cached?.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached;
  try {
    const head = { mtimeMs: stat.mtimeMs, size: stat.size, ...readHead(file, stat.size) };
    heads.set(file, head);
    return head;
  } catch { return null; }
}
function entries(dir: string): fs.Dirent[] {
  try { return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); } catch { return []; }
}
function filesIn(dir: string, nested: boolean, at: string[] = []): Array<{ file: string; name: string }> {
  return entries(dir).flatMap(entry => {
    if (entry.isDirectory()) return nested ? filesIn(path.join(dir, entry.name), nested, [...at, entry.name]) : [];
    return entry.isFile() && entry.name.endsWith('.md') ? [{ file: path.join(dir, entry.name), name: [...at, entry.name.slice(0, -3)].join(':') }] : [];
  });
}

/** Every command file of these sources, in the sources' order (each folder's entries by name). */
export function readCommandFiles(sources: readonly CommandSource[]): CommandFile[] {
  return sources.flatMap(({ dir, layout, nested = false, prefix = '' }) => {
    const found = layout === 'files' ? filesIn(dir, nested) : entries(dir).map(entry => ({ file: path.join(dir, entry.name, 'SKILL.md'), name: entry.name }));
    return found.flatMap(({ file, name }) => {
      const head = headOf(file);
      if (!head) return [];
      const own = layout === 'skills' ? head.fields['name'] || name : name;
      return [{ name: `${prefix}${own}`, file, fields: head.fields, firstLine: head.firstLine }];
    });
  });
}
/** The whole body of a command file after its frontmatter, trimmed: what is sent in its place. */
export function commandBody(file: string): string {
  return splitFrontmatter(fs.readFileSync(file, 'utf8')).body.trim();
}
/** A JSON file the desktop keeps (settings, plugin lists), parsed again only when it changed; undefined when missing or unreadable. */
export function readJsonFile(file: string): unknown {
  let stat: fs.Stats;
  try { stat = fs.statSync(file); } catch { return undefined; }
  const cached = jsons.get(file);
  if (cached?.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.value;
  let value: unknown;
  try { value = parseJson(fs.readFileSync(file, 'utf8')); } catch { value = undefined; }
  jsons.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, value });
  return value;
}
