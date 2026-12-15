import { create } from 'zustand';
import { useGameStore } from '@/stores/gameStore';
import { useMenuStore } from '@/stores/menuStore';
import { useUIStore } from '@/stores/uiStore';
import { playSfx } from '@/game/sfx';
import { setInputFilter, type InputAction, type InputDevice } from './actions';

/**
 * Menu navigation for controllers: moves focus around the DOM's real
 * controls (buttons, links, fields) by direction, the way a console menu
 * does, so every menu, panel and dialog works without a pointer.
 *
 *   D-pad / left stick  move between controls (the nearest one that way)
 *   A                   press the focused control
 *   B                   back: closes the open dialog (as Escape does), else back to the lobby
 *   LB / RB             previous / next menu tab
 *   LT / RT             previous / next tab inside the page (a [role=tablist]), else the menu's
 *   Right stick         scrolls the list under the focus
 *
 * Only controls you could click right now are reachable: one hidden or
 * covered by a dialog is skipped, so an open dialog keeps the focus to itself
 * without anything marking it as one.
 */

/** Whether a controller is driving the menus, for the focus ring and button hints. */
export const usePadNav = create<{ active: boolean; }>(() => ({ active: false }));

function setActive(active: boolean) {
  if (usePadNav.getState().active === active) return;
  usePadNav.setState({ active });
  if (active) document.documentElement.dataset.nav = 'pad';
  else delete document.documentElement.dataset.nav;
}

/**
 * True while input belongs to the menus rather than the board: no duel on
 * (lobby, waiting room, deck builder...), the settings panel open, or the duel
 * over. A replay keeps the board, which browses it.
 */
export function uiOwnsInput(): boolean {
  const game = useGameStore.getState();
  if (game.display) return false;
  if (!game.view) return true;
  if (useUIStore.getState().showControlPanel) return true;
  const replayLook = game.seat < 0 && !!game.view.reveal;
  return game.view.phase !== 'playing' && !replayLook;
}

const FOCUSABLE = [
  'button:not([disabled])', 'a[href]', 'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])',
  'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])', '[role="button"]', '[data-nav]',
].join(',');

type Dir = 'UP' | 'DOWN' | 'LEFT' | 'RIGHT';

/** Where the focus last was, so a control that vanished (a closed dialog) still has a place to move from. */
let lastRect: DOMRect | null = null;

const SCROLLS = /(auto|scroll|hidden|clip)/;

function clipper(el: Element): HTMLElement | null {
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (SCROLLS.test(style.overflowY) || SCROLLS.test(style.overflowX)) return node;
  }
  return null;
}

const inView = (x: number, y: number) => x >= 0 && y >= 0 && x < window.innerWidth && y < window.innerHeight;

/** The visible part of a box, clipped to the window. */
function visibleBox(r: DOMRect) {
  const left = Math.max(0, r.left), top = Math.max(0, r.top);
  const right = Math.min(window.innerWidth, r.right), bottom = Math.min(window.innerHeight, r.bottom);
  return right > left && bottom > top ? { x: (left + right) / 2, y: (top + bottom) / 2, left, top, right, bottom } : null;
}

const hits = (el: Element, x: number, y: number) => {
  const top = document.elementFromPoint(x, y);
  return !!top && (el === top || el.contains(top));
};

/** A control that could be clicked right now: shown, and not under a dialog or overlay. */
function reachable(el: HTMLElement): boolean {
  if (el.closest('[inert], [aria-hidden="true"], [data-nav-skip]')) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const style = getComputedStyle(el);
  if (style.visibility === 'hidden' || style.pointerEvents === 'none') return false;

  const box = visibleBox(r);
  if (box && hits(el, box.x, box.y)) return true;
  // Out of sight inside a scrolling list: reachable if the list itself is on top (it scrolls into view).
  const list = clipper(el);
  if (!list) return false;
  const listBox = visibleBox(list.getBoundingClientRect());
  if (!listBox || !hits(list, listBox.x, listBox.y)) return false;
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const insideList = cx >= listBox.left && cx <= listBox.right && cy >= listBox.top && cy <= listBox.bottom && inView(cx, cy);
  return !insideList; // inside the list's visible part but not hit: something covers it
}

function candidates(): HTMLElement[] {
  const all = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE));
  // An open modal dialog keeps the focus inside, whatever the hit-testing says.
  const modals = all.length ? Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"]')).filter((m) => m.getBoundingClientRect().width > 0) : [];
  const modal = modals[modals.length - 1];
  return all.filter((el) => (!modal || modal.contains(el)) && reachable(el));
}

function current(list: HTMLElement[]): HTMLElement | null {
  const active = document.activeElement as HTMLElement | null;
  return active && active !== document.body && list.includes(active) ? active : null;
}

function focus(el: HTMLElement) {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  lastRect = el.getBoundingClientRect();
  playSfx('blip', 0.2);
}

/** The first control to land on: one marked data-nav-default, else the top-left one. */
function entry(list: HTMLElement[]): HTMLElement | undefined {
  const preferred = list.find((el) => el.hasAttribute('data-nav-default'));
  if (preferred) return preferred;
  if (lastRect) {
    const from = lastRect;
    const d = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return Math.hypot(r.left + r.width / 2 - (from.left + from.width / 2), r.top + r.height / 2 - (from.top + from.height / 2));
    };
    return list.reduce((best, el) => (d(el) < d(best) ? el : best), list[0]);
  }
  return [...list].sort((a, b) => {
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    return Math.abs(ra.top - rb.top) > 8 ? ra.top - rb.top : ra.left - rb.left;
  })[0];
}

/** The nearest control in a direction: close along it, and as little off to the side as can be. */
function nearest(from: DOMRect, dir: Dir, list: HTMLElement[], self: HTMLElement): HTMLElement | null {
  const fx = from.left + from.width / 2, fy = from.top + from.height / 2;
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of list) {
    if (el === self || el.contains(self) || self.contains(el)) continue;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    let along: number, aside: number;
    if (dir === 'LEFT' || dir === 'RIGHT') {
      if (dir === 'RIGHT' ? cx <= fx + 1 || r.right <= from.right : cx >= fx - 1 || r.left >= from.left) continue;
      along = dir === 'RIGHT' ? Math.max(0, r.left - from.right) : Math.max(0, from.left - r.right);
      aside = Math.max(0, r.top - from.bottom, from.top - r.bottom);
    } else {
      if (dir === 'DOWN' ? cy <= fy + 1 || r.bottom <= from.bottom : cy >= fy - 1 || r.top >= from.top) continue;
      along = dir === 'DOWN' ? Math.max(0, r.top - from.bottom) : Math.max(0, from.top - r.bottom);
      aside = Math.max(0, r.left - from.right, from.left - r.right);
    }
    // Overlapping rows/columns win; then the nearest, then the most centred.
    const score = along + aside * 4 + Math.hypot(cx - fx, cy - fy) * 0.05;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  return best;
}

/** Sets a field's value the way typing would, so React sees the change. */
function setValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Left/right on a slider or a drop-down changes its value instead of moving away. */
function adjust(el: HTMLElement, dir: Dir): boolean {
  if (dir !== 'LEFT' && dir !== 'RIGHT') return false;
  const step = dir === 'RIGHT' ? 1 : -1;
  if (el instanceof HTMLInputElement && el.type === 'range') {
    const min = Number(el.min || 0), max = Number(el.max || 100);
    const size = el.step && el.step !== 'any' ? Number(el.step) : (max - min) / 20;
    const next = Math.min(max, Math.max(min, Number(el.value) + step * size));
    setValue(el, String(next));
    return true;
  }
  if (el instanceof HTMLSelectElement) {
    const options = Array.from(el.options);
    let i = el.selectedIndex;
    do { i += step; } while (i >= 0 && i < options.length && options[i].disabled);
    if (i >= 0 && i < options.length) setValue(el, options[i].value);
    return true;
  }
  return false;
}

function move(dir: Dir) {
  const list = candidates();
  if (!list.length) return;
  const here = current(list);
  if (!here) {
    const first = entry(list);
    if (first) focus(first);
    return;
  }
  if (adjust(here, dir)) { playSfx('blip', 0.2); return; }
  const next = nearest(here.getBoundingClientRect(), dir, list, here);
  if (next) focus(next);
}

function press() {
  const list = candidates();
  const here = current(list);
  if (!here) {
    const first = entry(list);
    if (first) focus(first);
    return;
  }
  if (here instanceof HTMLInputElement && here.type === 'range') return;
  if (here instanceof HTMLSelectElement) {
    // Native pickers ignore controllers; step through the options instead.
    adjust(here, 'RIGHT');
    return;
  }
  if ((here instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(here.type)) || here instanceof HTMLTextAreaElement) {
    // A text field: focus is there already; a system keyboard (Steam Deck, consoles) can take over.
    here.select?.();
    return;
  }
  here.click();
  // The click may have closed what held the focus: remember where it was.
  lastRect = here.getBoundingClientRect();
}

/** Back: what Escape does (every dialog listens for it), or the lobby when nothing closed. */
function back() {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  let changed = false;
  const watch = new MutationObserver(() => { changed = true; });
  watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'open'] });
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  requestAnimationFrame(() => requestAnimationFrame(() => {
    watch.disconnect();
    if (changed) { playSfx('cancel', 0.4); return; }
    const menu = useMenuStore.getState();
    const ui = useUIStore.getState();
    if (useGameStore.getState().view) {
      if (ui.showControlPanel) { ui.setShowControlPanel(false); playSfx('cancel', 0.4); }
    } else if (menu.screen !== 'lobby') {
      menu.setScreen('lobby');
      playSfx('cancel', 0.4);
    } else if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }));
}

function tabsIn(root: ParentNode, selector: string): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(reachable);
}

/** Moves along a row of tabs: the menu's (LB/RB), or the page's own (LT/RT) when it has some. */
function switchTab(step: 1 | -1, page: boolean) {
  let tabs: HTMLElement[] = [];
  if (page) {
    const lists = Array.from(document.querySelectorAll<HTMLElement>('[role="tablist"]'));
    for (let i = lists.length - 1; i >= 0 && !tabs.length; i--) tabs = tabsIn(lists[i], '[role="tab"], button');
  }
  if (!tabs.length) {
    for (const nav of Array.from(document.querySelectorAll<HTMLElement>('nav[aria-label="Menu"]'))) {
      tabs = tabsIn(nav, 'button');
      if (tabs.length) break;
    }
  }
  if (!tabs.length) return;
  const at = tabs.findIndex((t) => t.getAttribute('aria-current') === 'page' || t.getAttribute('aria-selected') === 'true');
  const next = tabs[(Math.max(0, at) + step + tabs.length) % tabs.length];
  next.click();
  playSfx('blip', 0.3);
  // Put the focus on the new page's first control.
  lastRect = null;
  requestAnimationFrame(() => {
    if (document.activeElement instanceof HTMLElement && !reachable(document.activeElement)) document.activeElement.blur();
  });
}

/** Handles one input action for the menus. Returns false when it has nothing to do with it. */
export function navigate(action: InputAction, device: InputDevice): boolean {
  if (device === 'gamepad') setActive(true);
  switch (action) {
    case 'UP': case 'DOWN': case 'LEFT': case 'RIGHT': move(action); return true;
    case 'CONFIRM': press(); return true;
    case 'CANCEL': back(); return true;
    case 'POSITION': switchTab(-1, false); return true;
    case 'FLIP': switchTab(1, false); return true;
    case 'PREV': switchTab(-1, true); return true;
    case 'NEXT': switchTab(1, true); return true;
    default: return false;
  }
}

/** The right stick scrolls whatever list holds the focus (or the page). Pixels per call. */
export function scrollBy(dx: number, dy: number) {
  const active = document.activeElement as HTMLElement | null;
  let node: HTMLElement | null = active && active !== document.body ? active.parentElement : null;
  for (; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    const scrollsY = /(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight;
    const scrollsX = /(auto|scroll)/.test(style.overflowX) && node.scrollWidth > node.clientWidth;
    if ((dy && scrollsY) || (dx && scrollsX)) break;
  }
  (node && node !== document.body ? node : document.scrollingElement ?? document.documentElement).scrollBy(dx, dy);
  if (active) lastRect = active.getBoundingClientRect();
}

/** A mouse or finger takes over again: hide the controller's focus ring. */
export function startPadNavReset(): () => void {
  const off = (e: PointerEvent) => { if (e.isTrusted) setActive(false); };
  window.addEventListener('pointerdown', off, true);
  return () => window.removeEventListener('pointerdown', off, true);
}

let started = false;

/** Lets the menus take controller and arrow-key input whenever they own it (see uiOwnsInput). Call once. */
export function startUiNav(): () => void {
  if (started) return () => { };
  started = true;
  setInputFilter((action, device) => {
    if (!uiOwnsInput()) return false;
    // Pause stays with the duel, even with the settings panel open over it.
    if (action === 'PAUSE') return false;
    navigate(action, device);
    return true;
  });
  const stopReset = startPadNavReset();
  return () => { stopReset(); setInputFilter(null); started = false; };
}
