const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');

function app() {
  const context = vm.createContext({
    window: {}, crypto, structuredClone, console, Date, Intl, setTimeout, clearTimeout,
    localStorage: { getItem: () => null, setItem: () => {} },
    document: { querySelector: () => ({ open: false, addEventListener() {} }) }
  });
  const root = path.join(__dirname, '..');
  vm.runInContext(fs.readFileSync(path.join(root, 'inventory.js'), 'utf8'), context);
  const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  vm.runInContext(source.slice(0, source.indexOf("\ndocument.addEventListener('click'")), context);
  vm.runInContext("save = () => true; render = () => {}; checkReminders = () => {}; showToast = () => {};", context);
  return context;
}

test('pack can be taken once per day even if all its events are undone', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [{ id: 'm', name: 'בדיקה', type: 'regular', category: 'ק', quantity: 1 }];
    state.packs = [{ id: 'p', name: 'בוקר', medIds: ['m'] }];
    recordIntakes(state.medicines, 'בוקר', false, '', 'p');
    state.events = [];
    recordIntakes(state.medicines, 'בוקר', false, '', 'p');
  `, context);
  assert.equal(vm.runInContext('state.packIntakes.length', context), 1);
  assert.equal(vm.runInContext('state.events.length', context), 0);
  assert.equal(vm.runInContext("Boolean(packTakenToday('p'))", context), true);
});

test('undo restores only the selected medicine and keeps the pack locked', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [
      { id: 'a', name: 'א', type: 'regular', category: 'א', quantity: 2, stock: 5 },
      { id: 'b', name: 'ב', type: 'timer', category: 'ב', quantity: 1, stock: 5 }
    ];
    state.packs = [{ id: 'p', name: 'בוקר', medIds: ['a', 'b'] }];
    recordIntakes(state.medicines, 'בוקר', false, '', 'p');
    undoEvent(state.events.find(event => event.medId === 'a').id);
  `, context);
  assert.equal(vm.runInContext("Inventory.total(state.medicines[0], 'home')", context), 5);
  assert.equal(vm.runInContext("Inventory.total(state.medicines[1], 'home')", context), 4);
  assert.equal(vm.runInContext('state.events.length', context), 1);
  assert.equal(vm.runInContext("Boolean(packTakenToday('p'))", context), true);
});

test('missed days use schedule history and never mark the current day', () => {
  const context = app();
  const result = vm.runInContext(`
    const first = new Date(); first.setDate(first.getDate() - 3);
    state.packSchedules = [{ packId: 'p', packName: 'בוקר', from: localDate(first), days: [0,1,2,3,4,5,6] }];
    const taken = new Date(); taken.setDate(taken.getDate() - 2);
    state.packIntakes = [{ packId: 'p', time: taken.getTime() }];
    missedPacks().map(item => localDate(new Date(item.time)));
  `, context);
  const expected = [];
  for (const days of [3, 1]) {
    const d = new Date(); d.setDate(d.getDate() - days);
    expected.push([d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'));
  }
  assert.deepEqual(Array.from(result), expected);
});

test('schedule revisions retain earlier days when a schedule changes', () => {
  const context = app();
  const result = vm.runInContext(`
    const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
    state.packs = [{ id: 'p', name: 'בוקר', medIds: [] }];
    state.alarms = [{ packId: 'p', enabled: false, days: [0,1,2,3,4,5,6] }];
    state.packSchedules = [{ packId: 'p', packName: 'בוקר', from: localDate(yesterday), days: [0,1,2,3,4,5,6] }];
    syncPackSchedules();
    missedPacks().length;
  `, context);
  assert.equal(result, 1);
});

test('journal pins only the most recent active timer in each category', () => {
  const context = app();
  vm.runInContext(`
    const nodes = {};
    document.querySelector = selector => nodes[selector] ||= { innerHTML: '', hidden: false };
    updateLogTimers = () => {};
    const now = Date.now();
    state.medicines = [{ id: 'm', category: 'כאב', type: 'timer' }];
    state.events = [
      { id: 'old', medId: 'm', medName: 'קודם', time: now - 10000, timer: true },
      { id: 'new', medId: 'm', medName: 'אחרון', time: now - 1000, timer: true },
      { id: 'other', medId: 'deleted', medName: 'שני', category: 'אחר', time: now - 5000, timer: true },
      { id: 'expired', medId: 'm', medName: 'ישן', category: 'ישן', time: now - 86401000, timer: true },
      { id: 'regular', medId: 'm', medName: 'רגיל', time: now - 500, timer: false }
    ];
    renderLogs();
  `, context);
  const pinned = vm.runInContext("nodes['#pinned-timer-list'].innerHTML", context);
  assert.match(pinned, /אחרון/);
  assert.match(pinned, /שני/);
  assert.doesNotMatch(pinned, /קודם|ישן|רגיל/);
  vm.runInContext("state.events = state.events.filter(event => event.id !== 'new'); renderLogs();", context);
  assert.match(vm.runInContext("nodes['#pinned-timer-list'].innerHTML", context), /קודם/);
});
