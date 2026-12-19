const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');

function app(native) {
  const context = vm.createContext({
    window: native ? { MerhavAndroid: native } : {}, crypto, structuredClone, console, Date, Intl, setTimeout, clearTimeout, confirm: () => true,
    localStorage: { getItem: () => null, setItem: () => {} },
    document: {
      documentElement: { style: { values: {}, setProperty(name, value) { this.values[name] = value; } } },
      querySelector: () => ({ open: false, addEventListener() {} })
    }
  });
  const root = path.join(__dirname, '..');
  vm.runInContext(fs.readFileSync(path.join(root, 'inventory.js'), 'utf8'), context);
  const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  vm.runInContext(source.slice(0, source.indexOf("\ndocument.addEventListener('click'")), context);
  vm.runInContext("const realCheckReminders = checkReminders; save = () => true; render = () => {}; checkReminders = () => {}; showToast = () => {}; closeModal = () => {};", context);
  return context;
}

test('native system insets update CSS safe areas for the top bar and bottom navigation', () => {
  const context = app();
  vm.runInContext('window.merhavNativeApplyInsets(28, 48)', context);
  assert.equal(vm.runInContext("document.documentElement.style.values['--native-safe-top']", context), '28px');
  assert.equal(vm.runInContext("document.documentElement.style.values['--native-safe-bottom']", context), '48px');
});

test('new pack alarms default to full-screen while an explicit opt-out is preserved', () => {
  const context = app();
  assert.equal(vm.runInContext('alarmClockChecked()', context), 'checked');
  assert.equal(vm.runInContext('alarmClockChecked({})', context), 'checked');
  assert.equal(vm.runInContext('alarmClockChecked({ alarmClock: false })', context), '');
  assert.equal(vm.runInContext('alarmClockChecked({ alarmClock: true })', context), 'checked');
});

test('missing full-screen alarm permission is included in reminder warnings', () => {
  const context = app();
  assert.equal(vm.runInContext('hasMissingReminderPermission({ notifications: true, exact: true, fullScreen: false })', context), true);
  assert.equal(vm.runInContext('hasMissingReminderPermission({ notifications: true, exact: true, fullScreen: true })', context), false);
  assert.equal(vm.runInContext('hasMissingReminderPermission(null)', context), false);
});

test('default settings panel has a place for missing Android permissions and browser notifications', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const appPanel = html.indexOf('<div data-settings-section="app">');
  const medicinesPanel = html.indexOf('<div data-settings-section="medicines"');
  assert.ok(appPanel >= 0 && medicinesPanel > appPanel);
  const panel = html.slice(appPanel, medicinesPanel);
  assert.ok(panel.includes('id="android-permission-actions"'));
  assert.ok(panel.includes('data-action="notifications"'));
});

test('permission setup presents all missing permissions once and removes approved actions', () => {
  const permissions = { notifications: false, exact: false, fullScreen: false, dnd: false };
  let shown = false;
  const context = app({
    loadState: () => '{"revision":0,"state":{}}',
    permissionStatus: () => JSON.stringify(permissions),
    alarmSettingsStatus: () => JSON.stringify({ dnd: permissions.dnd }),
    claimPermissionSetup: () => { if (shown) return false; shown = true; return true; }
  });
  const actions = {};
  context.document.querySelector = () => actions;
  vm.runInContext('showModal = () => { modal.open = true; };', context);
  vm.runInContext('maybeShowPermissionSetup()', context);
  assert.equal(vm.runInContext('modal.open', context), true);
  const actionNames = () => Array.from(actions.innerHTML.matchAll(/data-action="([^"]+)"/g), match => match[1]);
  assert.deepEqual(actionNames(), ['notification-settings', 'exact-alarm-settings', 'full-screen-settings', 'open-dnd-settings']);
  permissions.notifications = true;
  permissions.dnd = true;
  vm.runInContext('renderPermissionActions(document.querySelector("#android-permission-actions"), androidPermissions())', context);
  assert.deepEqual(actionNames(), ['exact-alarm-settings', 'full-screen-settings']);
  permissions.exact = true;
  permissions.fullScreen = true;
  vm.runInContext('renderPermissionActions(document.querySelector("#android-permission-actions"), androidPermissions())', context);
  assert.deepEqual(actionNames(), []);
  vm.runInContext('modal.open = false; maybeShowPermissionSetup()', context);
  assert.equal(vm.runInContext('modal.open', context), false);
});

test('app settings offer the affected alarm channels even with all permissions granted', () => {
  const context = app();
  vm.runInContext(`
    state.packs = [{ id: 'p', name: 'Morning & evening' }];
    state.alarms = [{ id: 'a', packId: 'p', time: '08:00' }, { id: 'b', packId: 'p', time: '20:00' }];
    const actions = {};
    const permissions = { notifications: true, exact: true, fullScreen: true, dnd: true,
      fullScreenChannelIssues: [{ id: 'a', blocked: true }, { id: 'b', blocked: false }] };
  `, context);
  assert.equal(vm.runInContext('renderPermissionActions(actions, permissions, true)', context), true);
  const html = vm.runInContext('actions.innerHTML', context);
  assert.match(html, /data-action="alarm-channel-settings" data-id="a">[^<]*Morning &amp; evening · 08:00/);
  assert.match(html, /data-action="alarm-channel-settings" data-id="b">[^<]*20:00/);
  assert.equal(vm.runInContext('permissions.fullScreenChannelIssues = []; renderPermissionActions(actions, permissions, true)', context), false);
});

test('legacy timer medicines migrate to SOS with the timer enabled', () => {
  const context = app();
  vm.runInContext(`
    const data = {
      medicines: [{ id: 'm', type: 'timer' }],
      events: [{ id: 'e', medId: 'm', medType: 'timer', time: Date.now() }]
    };
    migrateLegacyTimers(data);
    state.medicines = data.medicines;
    state.events = data.events;
  `, context);
  assert.equal(vm.runInContext('state.medicines[0].type', context), 'optional');
  assert.equal(vm.runInContext('state.medicines[0].timerEnabled', context), true);
  assert.equal(vm.runInContext('state.events[0].timer', context), true);
});

test('timer is an independent opt-in for regular and SOS medicines', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [
      { id: 'regular', name: 'קבועה', type: 'regular', category: 'א', timerEnabled: true },
      { id: 'sos', name: 'SOS', type: 'optional', category: 'ב', timerEnabled: false }
    ];
    recordIntakes([state.medicines[0]]);
    recordIntakes([state.medicines[1]]);
  `, context);
  assert.equal(vm.runInContext('state.events[0].timer', context), true);
  assert.equal(vm.runInContext('state.events[1].timer', context), false);
  assert.equal(vm.runInContext('state.events[0].medType', context), 'regular');
  assert.equal(vm.runInContext('state.events[1].medType', context), 'optional');
});

test('intake log preserves and formats medication units', () => {
  const context = app();
  const output = vm.runInContext(`
    state.medicines = [{ id: 'm', unit: 'capsule' }, { id: 'legacy' }];
    [
      renderLogCard({ medId: 'm', medName: 'תרופה', quantity: 1, unit: 'tablet', time: Date.now() - 2 * 86400000 }),
      renderLogCard({ medId: 'm', medName: 'תרופה', quantity: 2, unit: 'tablet', time: Date.now() - 2 * 86400000 }),
      renderLogCard({ medId: 'legacy', medName: 'ישנה', quantity: 3, time: Date.now() - 2 * 86400000 })
    ].join('\\n');
  `, context);
  assert.match(output, /1 טבליה/);
  assert.match(output, /2 טבליות/);
  assert.match(output, /3 יחידות/);
});

test('feedback is prompted only for the latest intake and stops after 12 hours', () => {
  const context = app();
  vm.runInContext(`
    const prompt = { hidden: true, innerHTML: '' };
    document.querySelector = selector => selector === '#feedback-prompt' ? prompt : { open: false };
    state.medicines = [{ id: 'm', feedbackEnabled: true }];
    const now = Date.now();
    const older = { id: 'older', medId: 'm', time: now - 60 * 60000, feedbackDue: now - 1 };
    const latest = { id: 'latest', medId: 'm', time: now - 50 * 60000, feedbackDue: now - 1 };
    state.events = [older, latest];
    renderFeedbackPrompt();
    const latestPrompt = !prompt.hidden && prompt.innerHTML.includes('data-id="latest"')
      && !prompt.innerHTML.includes('data-id="older"');
    older.time = now - 14 * 60 * 60000;
    latest.time = now - 12 * 60 * 60000 - 1;
    renderFeedbackPrompt();
    const expiredPromptHidden = prompt.hidden;
  `, context);
  assert.equal(vm.runInContext('latestPrompt', context), true);
  assert.equal(vm.runInContext('expiredPromptHidden', context), true);
});

test('web feedback notification is reserved for the latest intake', () => {
  const context = app();
  vm.runInContext(`
    const now = Date.now();
    state.medicines = [{ id: 'm', type: 'optional', feedbackEnabled: true }];
    state.events = [
      { id: 'older', medId: 'm', time: now - 60 * 60000, feedbackDue: now - 1 },
      { id: 'latest', medId: 'm', time: now - 50 * 60000, feedbackDue: now - 1 }
    ];
    realCheckReminders();
  `, context);
  assert.equal(vm.runInContext('state.events[0].feedbackNotified', context), undefined);
  assert.equal(vm.runInContext('state.events[1].feedbackNotified', context), true);
});

test('a stale response action cannot rate an older or expired intake', () => {
  const context = app();
  vm.runInContext(`
    const now = Date.now();
    state.medicines = [{ id: 'm', feedbackEnabled: true }];
    state.events = [
      { id: 'older', medId: 'm', time: now - 60 * 60000 },
      { id: 'latest', medId: 'm', time: now - 50 * 60000 }
    ];
    addFeedback('older', 5);
    state.events[1].time = now - 12 * 60 * 60000 - 1;
    addFeedback('latest', 5);
  `, context);
  assert.equal(vm.runInContext('state.feedback.length', context), 0);
});

test('group undo restores actual debits and feedback while keeping the pack locked', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [
      { id: 'a', name: 'A', category: 'A', quantity: 3, stock: 1 },
      { id: 'b', name: 'B', category: 'B', quantity: 2, stock: 5 }
    ];
    state.packs = [{ id: 'p', name: 'Pack', medIds: ['a', 'b'] }];
    recordIntakes(state.medicines, 'Pack', true, '', 'p');
    const group = state.events[0].groupId;
    state.feedback.push({ eventId: state.events[0].id, rating: 5 });
    Inventory.credit(state.medicines[1], 'home', 4);
    undoGroup(group);
  `, context);
  assert.equal(vm.runInContext("Inventory.total(state.medicines[0], 'home')", context), 1);
  assert.equal(vm.runInContext("Inventory.total(state.medicines[1], 'home')", context), 9);
  assert.equal(vm.runInContext('state.events.length', context), 0);
  assert.equal(vm.runInContext('state.feedback.length', context), 0);
  assert.ok(vm.runInContext("packTakenToday('p')", context));
});

test('group undo retains data when stock restoration is declined or saving fails', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [{ id: 'a', name: 'A', category: 'A', stock: 2 }];
    recordIntakes(state.medicines);
    const group = state.events[0].groupId;
    Inventory.ensure(state.medicines[0]).home.open = null;
    confirm = () => false;
    undoGroup(group);
    const declined = state.events.length;
    Inventory.ensure(state.medicines[0]).home.open = 1;
    save = () => false;
    undoGroup(group);
  `, context);
  assert.equal(vm.runInContext('declined', context), 1);
  assert.equal(vm.runInContext('state.events.length', context), 1);
  assert.equal(vm.runInContext("Inventory.total(state.medicines[0], 'home')", context), 1);
});

test('search retains selected pack medicines and next alarm ignores inactive reminders', () => {
  const context = app();
  vm.runInContext(`
    const selected = { dataset: { search: 'alpha 5 category' }, querySelector: () => ({ checked: true }) };
    const other = { dataset: { search: 'beta 10 category' }, querySelector: () => ({ checked: false }) };
    document.querySelectorAll = () => [selected, other];
    filterChoices({ value: 'beta' }, '.pack-medicine', true);
    state.alarms = [
      { packId: 'p', time: '10:00', days: [1], enabled: true, notificationEnabled: false, alarmClock: false },
      { packId: 'p', time: '11:00', days: [1], enabled: true }
    ];
    const next = nextPackAlarm({ id: 'p' }, new Date(2026, 0, 5, 9));
  `, context);
  assert.equal(vm.runInContext('selected.hidden', context), false);
  assert.equal(vm.runInContext('other.hidden', context), false);
  assert.equal(vm.runInContext('next.getHours()', context), 11);
});

test('next scheduled pack surfaces an overdue alarm before later reminders', () => {
  const context = app();
  vm.runInContext(`
    state.alarms = [
      { packId: 'p', time: '09:00', days: [1], enabled: true },
      { packId: 'p', time: '18:00', days: [1], enabled: true }
    ];
    const next = nextPackAlarm({ id: 'p' }, new Date(2026, 0, 5, 12));
  `, context);
  assert.equal(vm.runInContext('next.getHours()', context), 9);
});

test('each alarm for one pack has an independent intake lock and undo history', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [{ id: 'm', name: 'בדיקה', type: 'regular', category: 'ק', stock: 4 }];
    state.packs = [{ id: 'p', name: 'בוקר וערב', medIds: ['m'] }];
    state.alarms = [
      { id: 'morning', packId: 'p', enabled: true, days: [new Date().getDay()], time: '08:00' },
      { id: 'evening', packId: 'p', enabled: true, days: [new Date().getDay()], time: '20:00' }
    ];
    recordIntakes(state.medicines, 'בוקר וערב', false, 'morning', 'p');
    const firstIntakeRecorded = Boolean(packTakenToday('p', 'morning'));
    const secondSlotStillOpen = !packTakenToday('p', 'evening');
    recordIntakes(state.medicines, 'בוקר וערב', false, 'evening', 'p');
    const secondIntakeRecorded = Boolean(packTakenToday('p', 'evening'));
    const slotIds = state.packIntakes.map(item => item.alarmId);
    undoEvent(state.events.find(event => event.alarmId === 'morning').id);
  `, context);
  assert.equal(vm.runInContext('firstIntakeRecorded', context), true);
  assert.equal(vm.runInContext('secondSlotStillOpen', context), true);
  assert.equal(vm.runInContext('secondIntakeRecorded', context), true);
  assert.deepEqual(Array.from(vm.runInContext('slotIds', context)), ['morning', 'evening']);
  assert.equal(vm.runInContext("Boolean(packTakenToday('p', 'morning'))", context), true);
  assert.equal(vm.runInContext('state.events.length', context), 1);
});

test('skipping one pack time does not skip its other time', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [{ id: 'm', name: 'בדיקה', type: 'regular' }];
    state.packs = [{ id: 'p', name: 'בוקר וערב', medIds: ['m'] }];
    state.alarms = [
      { id: 'morning', packId: 'p', enabled: true, days: [new Date().getDay()], time: '08:00' },
      { id: 'evening', packId: 'p', enabled: true, days: [new Date().getDay()], time: '20:00' }
    ];
    changeSkip('skip-pack', 'p', 'morning');
    changeSkip('skip-pack', 'p', 'evening');
    const skippedSlots = state.skips.map(item => item.alarmId);
    changeSkip('undo-skip', state.skips.find(item => item.alarmId === 'morning').id);
  `, context);
  assert.deepEqual(Array.from(vm.runInContext('skippedSlots', context)), ['morning', 'evening']);
  assert.equal(vm.runInContext("Boolean(packSkippedToday('p', 'morning'))", context), false);
  assert.equal(vm.runInContext("Boolean(packSkippedToday('p', 'evening'))", context), true);
});

test('required progress counts scheduled pack slots and independent regular medicines without double counting', () => {
  const context = app();
  vm.runInContext(`
    const day = new Date().getDay();
    state.medicines = [
      { id: 'a', type: 'regular' }, { id: 'b', type: 'regular' },
      { id: 'solo', type: 'regular' }, { id: 'optional', type: 'optional' },
      { id: 'archived', type: 'regular', archived: true }
    ];
    state.packs = [
      { id: 'p1', medIds: ['a', 'b', 'optional'] },
      { id: 'p2', medIds: ['a'] },
      { id: 'later', medIds: ['b'] }
    ];
    state.alarms = [
      { packId: 'p1', enabled: true, days: [day] },
      { packId: 'p1', enabled: true, days: [day] },
      { packId: 'p2', enabled: true, days: [day] },
      { packId: 'later', enabled: true, days: [(day + 1) % 7] }
    ];
    state.events = [
      { id: 'single', medId: 'a', time: Date.now() - 3 },
      { id: 'packed', medId: 'a', packId: 'p1', time: Date.now() - 2 },
      { id: 'repeat', medId: 'a', packId: 'p1', time: Date.now() - 1 },
      { id: 'sos', medId: 'optional', time: Date.now() },
      { id: 'future', medId: 'solo', time: Date.now() + 86400000 }
    ];
  `, context);
  assert.equal(vm.runInContext('requiredProgress().required', context), 6);
  assert.equal(vm.runInContext('requiredProgress().taken', context), 3);
  vm.runInContext("state.events = state.events.filter(event => event.id !== 'single');", context);
  assert.equal(vm.runInContext('requiredProgress().taken', context), 2);
});

test('web package reminder works without independent medicines and only fires once', () => {
  const context = app();
  vm.runInContext(`
    const now = new Date();
    state.medicines = [{ id: 'a', type: 'regular' }];
    state.packs = [{ id: 'p', name: 'בדיקה', medIds: ['a'] }];
    state.alarms = [{ id: 'alarm', packId: 'p', enabled: true, days: [now.getDay()],
      time: String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0'),
      notificationEnabled: true, alarmClock: false }];
    let messages = 0;
    showModal = () => { messages++; };
    renderFeedbackPrompt = () => {};
    realCheckReminders(); realCheckReminders();
  `, context);
  assert.equal(vm.runInContext('messages', context), 1);
});

test('a taken time slot does not suppress another reminder in the same pack', () => {
  const context = app();
  vm.runInContext(`
    const now = new Date();
    const time = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    state.medicines = [{ id: 'a', type: 'regular' }];
    state.packs = [{ id: 'p', name: 'בדיקה', medIds: ['a'] }];
    state.packIntakes = [{ packId: 'p', alarmId: 'morning', time: Date.now(), medIds: ['a'] }];
    state.alarms = [
      { id: 'morning', packId: 'p', enabled: true, days: [now.getDay()], time, notificationEnabled: true },
      { id: 'evening', packId: 'p', enabled: true, days: [now.getDay()], time, notificationEnabled: true }
    ];
    let reminderBody = '';
    showModal = (title, body) => { reminderBody = body; };
    renderFeedbackPrompt = () => {};
    realCheckReminders();
  `, context);
  assert.match(vm.runInContext('reminderBody', context), /data-id="evening"/);
  assert.equal(vm.runInContext("Boolean(state.snoozes['pack:morning'])", context), false);
  assert.equal(vm.runInContext("Boolean(state.snoozes['pack:evening'])", context), true);
});

test('archiving removes medicine from packs, preserves history and allows independent restoration', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [{ id: 'a', name: 'בדיקה', type: 'regular', stock: 5 }];
    state.packs = [{ id: 'p', name: 'בדיקה', medIds: ['a'] }];
    state.alarms = [{ id: 'alarm', packId: 'p', enabled: true, days: [new Date().getDay()] }];
    state.events = [{ id: 'event', medId: 'a', time: Date.now() }];
    state.snoozes = { a: 10, 'pack:alarm': 10 };
    state.nativeSnoozes = { 'med:a': 10, 'pack:alarm': 10 };
    archiveMedicine('a');
    syncPackSchedules();
  `, context);
  assert.equal(vm.runInContext('state.medicines[0].archived', context), true);
  assert.equal(vm.runInContext('state.packs[0].medIds.length', context), 0);
  assert.equal(vm.runInContext('state.events.length', context), 1);
  assert.equal(vm.runInContext('state.packSchedules[0].days.length', context), 0);
  assert.equal(vm.runInContext('Object.keys(state.snoozes).length + Object.keys(state.nativeSnoozes).length', context), 0);
  vm.runInContext("restoreMedicine('a');", context);
  assert.equal(vm.runInContext('state.medicines[0].archived', context), false);
  assert.equal(vm.runInContext('state.packs[0].medIds.length', context), 0);
});

test('deleting a pack preserves past history but stops future missed-pack entries', () => {
  const context = app();
  vm.runInContext(`
    const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
    state.medicines = [{ id: 'a', name: 'בדיקה', type: 'regular' }];
    state.packs = [{ id: 'p', name: 'בדיקה', medIds: ['a'] }];
    state.alarms = [{ id: 'alarm', packId: 'p', enabled: true, days: [0,1,2,3,4,5,6] }];
    state.packSchedules = [{ packId: 'p', packName: 'בדיקה', from: localDate(yesterday), days: [0,1,2,3,4,5,6] }];
    state.events = [{ id: 'event', medId: 'a', packId: 'p', time: Date.now() }];
    state.nativeSnoozes['pack:alarm'] = Date.now();
    deletePack('p');
  `, context);
  assert.equal(vm.runInContext('state.packs.length + state.alarms.length', context), 0);
  assert.equal(vm.runInContext('state.medicines.length + state.events.length', context), 2);
  assert.equal(vm.runInContext('missedPacks().length', context), 1);
  assert.equal(vm.runInContext("state.packSchedules.find(item => item.from === localDate()).days.length", context), 0);
  assert.equal(vm.runInContext("Object.keys(state.nativeSnoozes).length", context), 0);
  assert.equal(vm.runInContext('requiredProgress().taken', context), 1);
});

test('deleted medicines still count toward category safety rules', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [
      { id: 'a', name: 'בדיקה', type: 'regular', category: 'ק' },
      { id: 'b', name: 'אחרת', type: 'regular', category: 'ק' }
    ];
    state.categoryRules['ק'] = { minHours: 0, maxPerDay: 1 };
    state.events = [{ id: 'event', medId: 'a', time: Date.now() }];
    deleteMedicine('a');
  `, context);
  assert.equal(vm.runInContext("medicationStatus(state.medicines[0]).allowed", context), false);
});

test('category blocking uses the longest remaining interval of the medicines taken', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [
      { id: 'a', type: 'regular', category: 'ק', blockHours: 6 },
      { id: 'b', type: 'regular', category: 'ק', blockHours: 4 }
    ];
    state.categoryRules['ק'] = { minHours: 2, maxPerDay: 0 };
    const now = Date.now();
    state.events = [
      { medId: 'a', time: now - 2 * 3600000 },
      { medId: 'b', time: now - 1 * 3600000 }
    ];
  `, context);
  assert.equal(vm.runInContext("medicationStatus(state.medicines[1]).waitUntil - state.events[0].time", context), 6 * 3600000);
  vm.runInContext('state.medicines[0].blockHours = 2;', context);
  assert.equal(vm.runInContext("medicationStatus(state.medicines[0]).waitUntil - state.events[1].time", context), 4 * 3600000);
  vm.runInContext('state.medicines[1].blockHours = 0;', context);
  assert.equal(vm.runInContext("medicationStatus(state.medicines[0]).allowed", context), true);
  vm.runInContext('state.medicines[1].blockHours = null;', context);
  assert.equal(vm.runInContext("medicationStatus(state.medicines[0]).allowed", context), false);
});

test('deleting a medicine preserves its individual category blocking duration', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [
      { id: 'a', name: 'בדיקה', category: 'ק', blockHours: 6 },
      { id: 'b', name: 'אחרת', category: 'ק', blockHours: 0 }
    ];
    state.categoryRules['ק'] = { minHours: 1, maxPerDay: 0 };
    state.events = [{ id: 'event', medId: 'a', time: Date.now() - 2 * 3600000 }];
    deleteMedicine('a');
  `, context);
  assert.equal(vm.runInContext('state.events[0].deletedMedBlockHours', context), 6);
  assert.equal(vm.runInContext('medicationStatus(state.medicines[0]).allowed', context), false);
});

test('a package checks individual blocking overrides instead of only the category default', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [
      { id: 'a', name: 'א', type: 'regular', category: 'ק', blockHours: 0 },
      { id: 'b', name: 'ב', type: 'regular', category: 'ק', blockHours: 6 }
    ];
    state.categoryRules['ק'] = { minHours: 0, maxPerDay: 0 };
    let safetyWarnings = 0;
    showModal = () => { safetyWarnings++; };
    recordIntakes(state.medicines);
  `, context);
  assert.equal(vm.runInContext('safetyWarnings', context), 1);
  assert.equal(vm.runInContext('state.events.length', context), 0);
  vm.runInContext("state.medicines[1].blockHours = 0; state.categoryRules['ק'].minHours = 4; recordIntakes(state.medicines);", context);
  assert.equal(vm.runInContext('state.events.length', context), 2);
});

test('combined mood chart separates ratings and permits independent medicine selection', () => {
  const context = app();
  vm.runInContext(`
    const nodes = {};
    document.querySelector = selector => nodes[selector] ||= { innerHTML: '', textContent: '' };
    state.medicines = [{ id: 'a', name: 'בדיקה א' }, { id: 'b', name: 'בדיקה ב' }];
    state.events = [{ id: 'ea', medId: 'a', time: Date.now() }, { id: 'eb', medId: 'b', time: Date.now() }];
    state.feedback = [{ eventId: 'ea', rating: 1, time: Date.now() }, { eventId: 'eb', rating: 5, time: Date.now() }];
    renderStats();
  `, context);
  let summary = vm.runInContext("nodes['#mood-stats'].innerHTML", context);
  assert.match(summary, /בדיקה א.*1\.0/);
  assert.match(summary, /בדיקה ב.*5\.0/);
  let chart = vm.runInContext("nodes['#mood-chart'].innerHTML", context);
  assert.match(chart, /בדיקה א: 1\.0/);
  assert.match(chart, /בדיקה ב: 5\.0/);
  vm.runInContext("hiddenMoodMedicines.add('b'); renderStats();", context);
  summary = vm.runInContext("nodes['#mood-stats'].innerHTML", context);
  chart = vm.runInContext("nodes['#mood-chart'].innerHTML", context);
  assert.match(summary, /בדיקה א/);
  assert.doesNotMatch(summary, /בדיקה ב/);
  assert.doesNotMatch(chart, /בדיקה ב/);
});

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

test('packs use independent quantities, inherit updated defaults, and undo the actual stock debit', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [{ id: 'a', name: 'א', type: 'regular', category: 'א', quantity: 1, stock: 10 }];
    state.packs = [
      { id: 'morning', name: 'בוקר', medIds: ['a'], quantities: { a: 2 } },
      { id: 'evening', name: 'ערב', medIds: ['a'], quantities: { a: 3 } },
      { id: 'legacy', name: 'רגילה', medIds: ['a'] }
    ];
    state.medicines[0].quantity = 4;
    recordIntakes(state.medicines, 'בוקר', false, '', 'morning');
  `, context);
  assert.equal(vm.runInContext("intakeQuantity(state.medicines[0], state.packs[1])", context), 3);
  assert.equal(vm.runInContext("intakeQuantity(state.medicines[0], state.packs[2])", context), 4);
  assert.equal(vm.runInContext('state.events[0].quantity', context), 2);
  assert.equal(vm.runInContext("Inventory.total(state.medicines[0], 'home')", context), 8);
  vm.runInContext("state.packs[0].quantities.a = 5; undoEvent(state.events[0].id);", context);
  assert.equal(vm.runInContext("Inventory.total(state.medicines[0], 'home')", context), 10);
});

test('the same medicine can be recorded in two packs with different quantities', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [{ id: 'a', name: 'א', type: 'regular', category: 'א', quantity: 1, stock: 10 }];
    state.packs = [
      { id: 'morning', name: 'בוקר', medIds: ['a'], quantities: { a: 2 } },
      { id: 'evening', name: 'ערב', medIds: ['a'], quantities: { a: 3 } }
    ];
    let warning = '';
    showModal = (title, body) => { warning = body; };
    recordIntakes(state.medicines, 'בוקר', false, '', 'morning');
    recordIntakes(state.medicines, 'ערב', false, '', 'evening');
  `, context);
  assert.equal(vm.runInContext('state.events.length', context), 1);
  assert.match(vm.runInContext('warning', context), /נטילה היום/);
  vm.runInContext("recordIntakes(state.medicines, 'ערב', true, '', 'evening');", context);
  assert.deepEqual(Array.from(vm.runInContext('state.events.map(event => event.quantity)', context)), [2, 3]);
  assert.equal(vm.runInContext("Inventory.total(state.medicines[0], 'home')", context), 5);
  vm.runInContext("undoEvent(state.events.find(event => event.packId === 'evening').id);", context);
  assert.equal(vm.runInContext("Inventory.total(state.medicines[0], 'home')", context), 8);
});

test('pack quantity drives stock warning and override records the actual shortfall', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [{ id: 'a', name: 'א', type: 'regular', quantity: 1, stock: 2 }];
    state.packs = [{ id: 'p', name: 'בוקר', medIds: ['a'], quantities: { a: 3 } }];
    let warning = '';
    showModal = (title, body) => { warning = body; };
    recordIntakes(state.medicines, 'בוקר', false, '', 'p');
  `, context);
  assert.match(vm.runInContext('warning', context), /3/);
  assert.equal(vm.runInContext('state.events.length', context), 0);
  vm.runInContext("recordIntakes(state.medicines, 'בוקר', true, '', 'p');", context);
  assert.equal(vm.runInContext('state.events[0].quantity', context), 3);
  assert.equal(vm.runInContext('state.events[0].stockChange.shortfall', context), 1);
  assert.equal(vm.runInContext('state.events[0].stockChange.amount', context), 2);
});

test('invalid overrides cannot record a medication intake', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [{ id: 'a', name: 'א', quantity: 1, stock: 5 }];
    state.packs = [{ id: 'p', medIds: ['a'], quantities: { a: 0 } }];
    let message = '';
    showToast = text => { message = text; };
    recordIntakes(state.medicines, '', false, '', 'p');
  `, context);
  assert.equal(vm.runInContext('state.events.length', context), 0);
  assert.match(vm.runInContext('message', context), /אינה תקינה/);
});

test('import accepts old backups and rejects invalid pack quantities without replacing state', async () => {
  const context = app();
  await vm.runInContext(`importData({ text: async () => JSON.stringify({
    medicines: [{ id: 'a', quantity: 2 }], events: [], packs: [{ id: 'p', medIds: ['a'] }]
  }) })`, context);
  assert.equal(vm.runInContext("intakeQuantity(state.medicines[0], state.packs[0])", context), 2);
  await vm.runInContext(`importData({ text: async () => JSON.stringify({
    medicines: [{ id: 'b' }], events: [], packs: [{ id: 'p', medIds: ['b'], quantities: { b: -1 } }]
  }) })`, context);
  assert.equal(vm.runInContext("state.medicines[0].id", context), 'a');
});

test('archiving removes the override so re-adding a medicine inherits its default', () => {
  const context = app();
  vm.runInContext(`
    state.medicines = [{ id: 'a', name: 'א', quantity: 1 }];
    state.packs = [{ id: 'p', medIds: ['a'], quantities: { a: 2 } }];
    archiveMedicine('a');
  `, context);
  assert.equal(vm.runInContext("Object.hasOwn(state.packs[0].quantities, 'a')", context), false);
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

test('missed-pack history tracks each scheduled time independently', () => {
  const context = app();
  const result = vm.runInContext(`
    const first = new Date(); first.setDate(first.getDate() - 2); first.setHours(8, 0, 0, 0);
    const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1); yesterday.setHours(12, 0, 0, 0);
    const start = localDate(first);
    state.packSchedules = [
      { packId: 'p', alarmId: 'morning', packName: 'בוקר וערב', time: '08:00', from: start, days: [0,1,2,3,4,5,6] },
      { packId: 'p', alarmId: 'evening', packName: 'בוקר וערב', time: '20:00', from: start, days: [0,1,2,3,4,5,6] }
    ];
    state.packIntakes = [{ packId: 'p', alarmId: 'morning', time: first.getTime() }];
    state.skips = [{ packId: 'p', alarmId: 'evening', date: localDate(yesterday), time: yesterday.getTime() }];
    missedPacks().map(item => item.alarmId + ':' + localDate(new Date(item.time)));
  `, context);
  assert.equal(result.length, 2);
  assert.equal(result.filter(item => item.startsWith('morning:')).length, 1);
  assert.equal(result.filter(item => item.startsWith('evening:')).length, 1);
});

test('schedule history stores each alarm time as its own pack slot', () => {
  const context = app();
  vm.runInContext(`
    const day = new Date().getDay();
    state.packs = [{ id: 'p', name: 'בוקר וערב', medIds: ['m'] }];
    state.alarms = [
      { id: 'morning', packId: 'p', enabled: true, days: [day], time: '08:00' },
      { id: 'evening', packId: 'p', enabled: true, days: [day], time: '20:00' }
    ];
    syncPackSchedules();
  `, context);
  assert.deepEqual(Array.from(vm.runInContext('state.packSchedules.map(item => item.alarmId + ":" + item.time)', context)), [
    'morning:08:00', 'evening:20:00'
  ]);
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
