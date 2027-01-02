import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dashboard, draftEditBlock, easternClock } from '../dashboard.mjs';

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
  showModal() { this.open = true; }
  close() { this.open = false; }
  get valueAsNumber() { return Number(this.value); }
  click(shiftKey = false) {
    if (this.disabled) return;
    if (this.type === 'checkbox') this.checked = !this.checked;
    return this.onclick?.({ shiftKey });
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

test('a locked final draft is selectable normally and by Shift-click, but excluded from edits', async () => {
  const f = fixture();
  try {
    f.clips.at(-1).session = 'started';
    f.app.render();
    const boxes = f.boxes();
    assert.equal(boxes.at(-1).disabled, false);
    boxes[0].click();
    boxes.at(-1).click(true);
    assert.ok(boxes.every(box => box.checked));
    assert.equal(f.ui.calendarSelected.textContent, '5 selected (1 not editable)');
    await f.ui.calendarReschedule.click();
    assert.match(f.ui.bulkBlocked.children[0].textContent, /started upload/);
    assert.equal(f.ui.bulkScheduleTitle.textContent, 'Bulk edit 5 selected video(s)');
    f.ui.bulkTitleAppend.value = ' updated';
    f.ui.bulkTitleAppend.oninput();
    assert.equal(f.ui.bulkSchedulePreview.children.length, 4);
    assert.equal(f.ui.bulkScheduleApply.textContent, 'Apply 4 change(s)');
    f.ui.bulkScheduleDialog.close();
    f.ui.calendarClear.click();
    boxes.at(-1).click();
    assert.equal(boxes.at(-1).checked, true);
    assert.equal(f.ui.calendarSelected.textContent, '1 selected (1 not editable)');
    await f.ui.calendarReschedule.click();
    assert.equal(f.ui.bulkScheduleApply.disabled, true);
    assert.match(f.ui.bulkScheduleStatus.textContent, /None of the selected videos/);
  } finally { f.cleanup(); }
});

test('a local-only draft assigned to a disconnected channel remains editable', async () => {
  const f = fixture();
  try {
    f.clips.at(-1).channelId = 'previous-channel';
    f.app.render();
    assert.equal(draftEditBlock(f.clips.at(-1)), '');
    f.boxes().at(-1).click();
    assert.equal(f.ui.calendarSelected.textContent, '1 selected');
    await f.ui.calendarReschedule.click();
    assert.equal(f.ui.bulkBlocked.hidden, true);
    f.ui.bulkTitleAppend.value = ' updated';
    f.ui.bulkTitleAppend.oninput();
    assert.equal(f.ui.bulkScheduleApply.textContent, 'Apply 1 change(s)');
  } finally { f.cleanup(); }
});

test('selection persists when an upload begins, but the draft becomes blocked in bulk edit', async () => {
  const f = fixture();
  try {
    f.boxes().at(-1).click();
    f.clips.at(-1).session = 'started';
    f.app.render();
    assert.equal(f.boxes().at(-1).checked, true);
    assert.equal(f.ui.calendarSelected.textContent, '1 selected (1 not editable)');
    await f.ui.calendarReschedule.click();
    assert.equal(f.ui.bulkScheduleApply.disabled, true);
  } finally { f.cleanup(); }
});

test('unconfirmed final upload is selectable and shows the exact recovery instruction', async () => {
  const f = fixture();
  try {
    f.clips.at(-1).finalSent = true;
    f.app.render();
    f.boxes().at(-1).click();
    assert.equal(f.boxes().at(-1).checked, true);
    await f.ui.calendarReschedule.click();
    assert.match(f.ui.bulkBlocked.children[0].textContent, /final upload request.*Prepare reupload/);
    assert.equal(f.ui.bulkReviewQueue.hidden, false);
    assert.equal(f.ui.bulkScheduleApply.disabled, true);
  } finally { f.cleanup(); }
});
