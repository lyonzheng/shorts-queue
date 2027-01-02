import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dashboard, easternClock } from '../dashboard.mjs';

// Minimal DOM fixture exercising the dashboard's real rendering and checkbox handlers.
class Element {
  constructor(tag = 'div') {
    this.tag = tag; this.children = []; this.dataset = {}; this.attributes = {};
    this.value = ''; this.hidden = true; this.checked = false; this.disabled = false;
    this.className = ''; this.options = []; this.textContent = '';
    this.classList = {
      contains: name => this.className.split(' ').includes(name),
      add: name => this.classList.toggle(name, true),
      remove: name => this.classList.toggle(name, false),
      toggle: (name, force = !this.classList.contains(name)) => {
        const classes = new Set(this.className.split(' ').filter(Boolean));
        force ? classes.add(name) : classes.delete(name);
        this.className = [...classes].join(' '); return force;
      },
    };
  }
  get childNodes() { return this.children; }
  append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  prepend(node) { node.parent = this; this.children.unshift(node); }
  replaceChildren(...nodes) { for (const node of this.children) node.parent = null; this.children = []; this.append(...nodes); }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  hasAttribute(name) { return name in this.attributes; }
  matches(selector) {
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    if (selector === '[data-selection-key]') return 'selectionKey' in this.dataset;
    if (selector === '[data-selection-day]') return 'selectionDay' in this.dataset;
    return this.tag === selector;
  }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector); }
  querySelectorAll(selector) { return this.children.flatMap(node => [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0]; }
  addEventListener() {}
  focus() {}
  click(shiftKey = false) {
    if (this.disabled) return;
    if (this.type === 'checkbox') this.checked = !this.checked;
    this.onclick?.({ shiftKey });
  }
}

function fixture() {
  const root = new Element();
  const ui = new Proxy({}, {get(target, key) {
    if (!(key in target)) {
      const node = target[key] = new Element();
      root.append(node);
    }
    return target[key];
  }});
  const nav = new Element('nav');
  nav.append(ui.mobileMore);
  const tab = new Element('button');
  tab.dataset.view = 'calendar-view';
  const globals = {
    document: { createElement: tag => new Element(tag), addEventListener() {},
      querySelectorAll: selector => selector === '[data-view]' ? [tab] : root.querySelectorAll(selector) },
    window: { addEventListener() {}, scrollTo() {} },
    location: { hash: '#calendar' },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    localStorage: { getItem: () => null },
  };
  const old = Object.fromEntries(Object.keys(globals).map(key => [key, globalThis[key]]));
  Object.assign(globalThis, globals);
  const month = easternClock(Date.now()).slice(0, 7);
  const lastDay = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
  const days = [1, 8, 15, 22, lastDay];
  const clips = days.map(day => ({ key: String(day), title: 'Video ' + day, release: month + '-' + String(day).padStart(2, '0') + 'T16:00:00Z' }));
  const app = dashboard(ui, { currentClips: () => clips, currentChannel: () => undefined, uploadState: () => ({total: 0}) });
  return { ui, app, clips, boxes: () => ui.calendarGrid.querySelectorAll('[data-selection-key]'),
    cleanup: () => { for (const [key, value] of Object.entries(old)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; } } };
}

test('real calendar checkbox handlers select through the final row in both directions', () => {
  const f = fixture();
  try {
    const boxes = f.boxes();
    assert.equal(boxes.length, 5);
    boxes[0].click();
    boxes.at(-1).click(true);
    assert.ok(boxes.every(box => box.checked));
    assert.equal(f.ui.calendarSelected.textContent, '5 selected');
    f.ui.calendarClear.click();
    boxes.at(-1).click();
    boxes[0].click(true);
    assert.ok(boxes.every(box => box.checked));
  } finally { f.cleanup(); }
});

test('unchanged background render must not detach a checkbox between pointer down and click', () => {
  const f = fixture();
  try {
    f.boxes()[0].click();
    const endpoint = f.boxes().at(-1);
    // Background queue sync calls app.render() while the pointer is over the endpoint.
    f.app.render();
    assert.ok(f.boxes().at(-1) === endpoint, 'last-row checkbox must remain mounted');
    endpoint.click(true);
    assert.equal(f.ui.calendarSelected.textContent, '5 selected');
    assert.ok(f.boxes().every(box => box.checked));
  } finally { f.cleanup(); }
});

test('locked final draft is a usable Shift endpoint but never enters the edit selection', () => {
  const f = fixture();
  try {
    f.clips.at(-1).session = 'started';
    f.app.render();
    const boxes = f.boxes();
    assert.equal(boxes.at(-1).disabled, false);
    boxes[0].click();
    boxes.at(-1).click(true);
    assert.ok(boxes.slice(0, -1).every(box => box.checked));
    assert.equal(boxes.at(-1).checked, false);
    assert.match(f.ui.calendarSelected.textContent, /^4 selected · 1 locked:.*started upload/);
    f.ui.calendarClear.click();
    boxes.at(-1).click();
    assert.match(f.ui.calendarSelected.textContent, /^0 selected · 1 locked:/);
    assert.equal(boxes.at(-1).checked, false);
  } finally { f.cleanup(); }
});
