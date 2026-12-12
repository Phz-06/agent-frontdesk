// The composer's "/" menu: the current agent's commands, as its desktop composer lists them.
// Typing "/" at the start of the message opens it; letters filter it; Up and Down move; Tab or
// Enter puts "/name " in the composer (sending stays the composer's own); Escape closes it.
// The list is read once per agent and folder and kept (read again behind it when older than
// FRESH_MS), so typing never waits on the server and never asks it per keystroke.
import type { SlashCommand } from '../../shared/contract.js';

/** What a list is read for: the agent, the folder the message will run in, and the chat, if one is open. */
export interface SlashSource { engine: string; cwd: string; sessionId: string | null }
/** An entry with its name and description lower-cased once, for matching. */
export interface Indexed { readonly command: SlashCommand; readonly name: string; readonly description: string }
/** One agent's list for one folder: when it was last asked for, the answer as it came, and that answer as entries. */
interface Cached { at: number; raw: string; list: readonly Indexed[] | null; pending: boolean }
/** A list's rows, one per entry in the desktop's order, and the heading that opens each section. Built the first time the list is shown. */
interface Drawn { rows: HTMLElement[]; heads: Map<number, HTMLElement> }
/** `dismissed`: the token Escape closed the menu on; it stays closed for it until the text before the caret changes. */
type MenuState =
  | { kind: 'closed'; dismissed: string | null }
  | { kind: 'open'; token: string; list: readonly Indexed[]; items: readonly number[]; active: number };
type Open = Extract<MenuState, { kind: 'open' }>;

export interface SlashMenuOptions {
  /** What the composer lists now, or null when the agent (or the chat's mode) has no "/" menu. */
  source(): SlashSource | null;
  /** The list's name, for assistive technology. */
  label: string;
}
export interface SlashMenu {
  /** Handles the key while the menu is open (true: handled, nothing else should act on it). */
  keydown(event: KeyboardEvent): boolean;
  /** Closes the menu and forgets an Escape: the agent, chat, mode or composer changed. */
  close(): void;
}

const FRESH_MS = 15_000, KEPT_LISTS = 32, SLASH = 47;

export function indexCommands(commands: readonly SlashCommand[]): Indexed[] {
  return commands.map(command => ({ command, name: command.name.toLowerCase(), description: (command.description || '').toLowerCase() }));
}
/**
 * The positions (in the desktop's order) of the entries that match `query`, best first: the name
 * starts with it, then a part of the name after ":", "-" or "_" does, then the name holds it, then
 * the description does. Within each, the desktop's order. An empty query is the whole list as is.
 */
export function rankCommands(list: readonly Indexed[], query: string): number[] {
  if (!query) return list.map((_, position) => position);
  const q = query.toLowerCase(), prefix: number[] = [], segment: number[] = [], inside: number[] = [], described: number[] = [];
  list.forEach(({ name, description }, position) => {
    if (name.startsWith(q)) prefix.push(position);
    else if (name.includes(`:${q}`) || name.includes(`-${q}`) || name.includes(`_${q}`)) segment.push(position);
    else if (name.includes(q)) inside.push(position);
    else if (description.includes(q)) described.push(position);
  });
  return prefix.concat(segment, inside, described);
}
/** Where a section heading goes: before each entry whose section is set and differs from the one before it. */
export function sectionHeads(commands: readonly SlashCommand[]): Map<number, string> {
  const heads = new Map<number, string>();
  commands.forEach((command, position) => { if (command.section && command.section !== commands[position - 1]?.section) heads.set(position, command.section); });
  return heads;
}
/** What follows "/" when the caret ends the message's first word and that word starts with "/"; else null. */
function tokenAt(prompt: HTMLTextAreaElement): string | null {
  const { value, selectionStart: at, selectionEnd } = prompt;
  if (at !== selectionEnd || value.charCodeAt(0) !== SLASH) return null;
  const space = value.search(/\s/);
  return at === (space < 0 ? value.length : space) ? value.slice(1, at) : null;
}

export function slashMenu(prompt: HTMLTextAreaElement, host: HTMLElement, options: SlashMenuOptions): SlashMenu {
  const cache = new Map<string, Cached>(), drawn = new WeakMap<readonly Indexed[], Drawn>();
  let menu: MenuState = { kind: 'closed', dismissed: null };
  // Whether the list is scrolled away from its top, kept from its scroll event (where reading the
  // offset is free) so a keystroke never forces a layout to find out.
  let scrolled = false;
  const popover = document.createElement('div');
  popover.id = 'slash-menu'; popover.className = 'slash-menu'; popover.hidden = true;
  popover.setAttribute('role', 'listbox'); popover.setAttribute('aria-label', options.label);
  host.prepend(popover);
  prompt.setAttribute('role', 'combobox'); prompt.setAttribute('aria-multiline', 'true');
  prompt.setAttribute('aria-autocomplete', 'list'); prompt.setAttribute('aria-controls', popover.id); prompt.setAttribute('aria-expanded', 'false');

  const read = async ({ engine, cwd, sessionId }: SlashSource): Promise<string> => {
    const query = new URLSearchParams({ cwd });
    if (sessionId) query.set('session', sessionId);
    const response = await fetch(`/api/commands/${encodeURIComponent(engine)}?${query}`);
    if (!response.ok) throw new Error(`Commands unavailable (${response.status})`);
    return response.text();
  };
  // Shows what is kept now; asks again behind it when it is older than FRESH_MS, one request at a
  // time per list. A failed read keeps the last list and waits as long before asking again.
  function revalidate(source: SlashSource): Cached {
    const key = `${source.engine}\n${source.cwd}`;
    let entry = cache.get(key);
    if (!entry) {
      entry = { at: 0, raw: '', list: null, pending: false };
      cache.set(key, entry);
      const oldest = cache.keys().next().value;
      if (cache.size > KEPT_LISTS && oldest !== undefined) cache.delete(oldest);
    }
    if (entry.pending || Date.now() - entry.at < FRESH_MS) return entry;
    const asked = entry;
    asked.pending = true;
    read(source).then(raw => {
      asked.at = Date.now();
      if (raw === asked.raw) return;
      // The server's answer, checked there (GET /api/commands); the same trust boundary as request() in api.ts.
      const commands: SlashCommand[] = JSON.parse(raw);
      asked.raw = raw; asked.list = indexCommands(commands);
      sync();
    }, () => { asked.at = Date.now(); }).finally(() => { asked.pending = false; });
    return asked;
  }
  function draw(list: readonly Indexed[]): Drawn {
    const known = drawn.get(list);
    if (known) return known;
    const rows = list.map(({ command }, position) => {
      const row = document.createElement('div');
      row.className = 'slash-option'; row.id = `slash-option-${position}`; row.dataset.position = String(position);
      row.setAttribute('role', 'option'); row.setAttribute('aria-selected', 'false');
      const head = row.appendChild(document.createElement('span'));
      head.className = 'slash-head';
      head.appendChild(document.createElement('span')).textContent = `/${command.name}`;
      if (command.argumentHint) Object.assign(head.appendChild(document.createElement('span')), { className: 'slash-hint', textContent: command.argumentHint });
      if (command.description) Object.assign(row.appendChild(document.createElement('span')), { className: 'slash-description', textContent: command.description });
      return row;
    });
    const heads = new Map([...sectionHeads(list.map(item => item.command))].map(([position, section]) => {
      const head = document.createElement('div');
      head.className = 'slash-group'; head.setAttribute('role', 'presentation'); head.textContent = section;
      return [position, head];
    }));
    const made = { rows, heads };
    drawn.set(list, made);
    return made;
  }
  const rowAt = (open: Open, active: number): HTMLElement | undefined => draw(open.list).rows[open.items[active] ?? -1];
  function highlight(open: Open, active: number, reveal = true): void {
    rowAt(open, open.active)?.setAttribute('aria-selected', 'false');
    open.active = active;
    const row = rowAt(open, active);
    if (!row) return;
    row.setAttribute('aria-selected', 'true');
    prompt.setAttribute('aria-activedescendant', row.id);
    if (reveal) row.scrollIntoView({ block: 'nearest' });
  }
  function show(list: readonly Indexed[], token: string): void {
    const items = rankCommands(list, token);
    if (!items.length) { close(); return; }
    if (menu.kind === 'open') rowAt(menu, menu.active)?.setAttribute('aria-selected', 'false');
    const { rows, heads } = draw(list), nodes: HTMLElement[] = [];
    for (const position of items) {
      const head = token ? undefined : heads.get(position), row = rows[position];
      if (head) nodes.push(head);
      if (row) nodes.push(row);
    }
    popover.replaceChildren(...nodes);
    const open: Open = { kind: 'open', token, list, items, active: 0 };
    menu = open;
    popover.hidden = false;
    if (scrolled) popover.scrollTop = 0;
    prompt.setAttribute('aria-expanded', 'true');
    highlight(open, 0, false);
  }
  function close(): void {
    if (menu.kind === 'open') {
      rowAt(menu, menu.active)?.setAttribute('aria-selected', 'false');
      popover.hidden = true;
      prompt.setAttribute('aria-expanded', 'false'); prompt.removeAttribute('aria-activedescendant');
    }
    menu = { kind: 'closed', dismissed: null };
  }
  // Called for every change to the text or the caret: costs one character test unless the
  // message starts with "/" or the menu is open or dismissed.
  function sync(): void {
    if (menu.kind === 'closed' && menu.dismissed === null && prompt.value.charCodeAt(0) !== SLASH) return;
    const token = document.activeElement === prompt && !prompt.disabled ? tokenAt(prompt) : null;
    if (menu.kind === 'closed' && menu.dismissed !== null && token === menu.dismissed) return;
    const source = token === null ? null : options.source();
    const list = source ? revalidate(source).list : null;
    if (token === null || !list) { close(); return; }
    if (menu.kind === 'open' && menu.token === token && menu.list === list) return;
    show(list, token);
  }
  function complete(name: string): void {
    const at = prompt.selectionStart, spaced = prompt.value.charAt(at) === ' ';
    close();
    prompt.setRangeText(`/${name}${spaced ? '' : ' '}`, 0, at, 'end');
    if (spaced) prompt.setSelectionRange(name.length + 2, name.length + 2);
    prompt.dispatchEvent(new Event('input', { bubbles: true }));
  }

  prompt.addEventListener('input', event => { if (!(event instanceof InputEvent && event.isComposing)) sync(); });
  prompt.addEventListener('compositionend', sync);
  prompt.addEventListener('keyup', event => { if (!event.isComposing) sync(); });
  prompt.addEventListener('click', sync);
  prompt.addEventListener('focus', () => { const source = options.source(); if (source) revalidate(source); sync(); });
  prompt.addEventListener('blur', close);
  popover.addEventListener('scroll', () => { scrolled = popover.scrollTop > 0; }, { passive: true });
  // The text keeps the focus (and its caret) while a row is pressed.
  for (const type of ['pointerdown', 'mousedown'] as const) popover.addEventListener(type, event => event.preventDefault());
  popover.addEventListener('click', event => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('.slash-option') : null;
    const command = menu.kind === 'open' && row ? menu.list[Number(row.dataset.position)]?.command : undefined;
    if (command) complete(command.name);
  });

  return {
    keydown(event) {
      if (menu.kind !== 'open' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return false;
      const open = menu;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') highlight(open, (open.active + (event.key === 'ArrowDown' ? 1 : -1) + open.items.length) % open.items.length);
      else if ((event.key === 'Tab' || event.key === 'Enter') && !event.shiftKey) { const command = open.list[open.items[open.active] ?? -1]?.command; if (command) complete(command.name); }
      else if (event.key === 'Escape') { close(); menu = { kind: 'closed', dismissed: open.token }; }
      else return false;
      event.preventDefault(); event.stopPropagation();
      return true;
    },
    close,
  };
}
