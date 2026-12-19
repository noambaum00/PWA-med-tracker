const STORAGE_KEY = 'merhav-med-tracker-v1';
const MOODS = ['😞', '🙁', '😐', '🙂', '😊'];
const TYPE_LABELS = { regular: 'קבועה', timer: 'לפי הצורך (SOS)', optional: 'לפי הצורך (SOS)' };
const QUANTITY_UNITS = {
  unit: { singular: 'יחידה', plural: 'יחידות' },
  tablet: { singular: 'טבליה', plural: 'טבליות' },
  capsule: { singular: 'כמוסה', plural: 'כמוסות' },
  ml: { singular: 'מ״ל', plural: 'מ״ל' },
  drop: { singular: 'טיפה', plural: 'טיפות' },
  puff: { singular: 'שאיפה', plural: 'שאיפות' }
};
const FEEDBACK_WINDOW_MS = 12 * 60 * 60 * 1000;
const DEFAULT_STATE = { medicines: [], packs: [], alarms: [], events: [], skips: [], packIntakes: [], packSchedules: [], feedback: [], categoryRules: {}, settings: { gender: 'neutral', reminders: false, snoozeMinutes: 15, timerHours: 8, stockSource: 'home', appearance: 'system', accent: 'green', progressCategories: [], alarmSound: 'system', alarmBehavior: 'sound-vibrate', ignoreDnd: false }, snoozes: {}, nativeSnoozes: {} };
const nativeApp = typeof window.MerhavAndroid !== 'undefined' ? window.MerhavAndroid : null;
let nativeRevision = 0;

window.merhavNativeApplyInsets = (top, bottom) => {
  const topPixels = Number(top);
  const bottomPixels = Number(bottom);
  if (![topPixels, bottomPixels].every(pixels => Number.isFinite(pixels) && pixels >= 0)) {
    console.error('Invalid Android system insets:', { top, bottom });
    return;
  }
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--native-safe-top', `${topPixels}px`);
  rootStyle.setProperty('--native-safe-bottom', `${bottomPixels}px`);
};

function migrateLegacyFeedback(data) {
  const legacy = new Set(data.medicines.filter(med => !Object.prototype.hasOwnProperty.call(med, 'feedbackEnabled')).map(med => med.id));
  data.events.forEach(event => { if (legacy.has(event.medId)) event.feedbackDue = null; });
}

function migrateLegacyTimers(data) {
  const legacyTimerIds = new Set();
  for (const medicine of data.medicines) {
    if (medicine.type !== 'timer') continue;
    legacyTimerIds.add(medicine.id);
    medicine.type = 'optional';
    medicine.timerEnabled = true;
  }
  for (const event of data.events) {
    if (event.timer === undefined && (legacyTimerIds.has(event.medId) || event.medType === 'timer')) event.timer = true;
  }
}

function loadState() {
  try {
    let saved;
    if (nativeApp) {
      const envelope = JSON.parse(nativeApp.loadState());
      nativeRevision = envelope.revision;
      saved = envelope.state;
    } else {
      saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    }
    if (!saved || typeof saved !== 'object') return structuredClone(DEFAULT_STATE);
    const result = {
      ...structuredClone(DEFAULT_STATE), ...saved,
      medicines: Array.isArray(saved.medicines) ? saved.medicines : [],
      packs: Array.isArray(saved.packs) ? saved.packs : [],
      alarms: Array.isArray(saved.alarms) ? saved.alarms : [],
      events: Array.isArray(saved.events) ? saved.events : [],
      skips: Array.isArray(saved.skips) ? saved.skips : [],
      packIntakes: Array.isArray(saved.packIntakes) ? saved.packIntakes : [],
      packSchedules: Array.isArray(saved.packSchedules) ? saved.packSchedules : [],
      feedback: Array.isArray(saved.feedback) ? saved.feedback : [],
      categoryRules: saved.categoryRules && typeof saved.categoryRules === 'object' ? saved.categoryRules : {},
      settings: { ...DEFAULT_STATE.settings, ...(saved.settings || {}) },
      snoozes: saved.snoozes && typeof saved.snoozes === 'object' ? saved.snoozes : {},
      nativeSnoozes: saved.nativeSnoozes && typeof saved.nativeSnoozes === 'object' ? saved.nativeSnoozes : {}
    };
    migrateLegacyFeedback(result);
    migrateLegacyTimers(result);
    migratePackIntakes(result);
    result.medicines.forEach(Inventory.ensure);
    return result;
  } catch (error) {
    console.error('Unable to read local data:', error);
    if (nativeApp) throw error;
    return structuredClone(DEFAULT_STATE);
  }
}

let state = loadState();
let hiddenGraphMedicines = graphExclusions('hiddenGraphMedicines');
let hiddenMoodMedicines = graphExclusions('hiddenMoodMedicines');
let activePeriod = 'week';
let currentSource = state.settings.stockSource === 'bag' ? 'bag' : 'home';
let toastTimer;
let feedbackNoteTimer;
let feedbackNoteId = null;
let reminderTimer;
let pendingOverride = null;
let pendingTransfer = null;
let historyExpanded = false;
let displayedDay = localDate();
let historyBoundary = Infinity;
const modal = document.querySelector('#modal');

function save() {
  try {
    syncPackSchedules();
    if (nativeApp) {
      const result = JSON.parse(nativeApp.saveState(JSON.stringify(state), nativeRevision));
      if (!result.ok) {
        state = loadState();
        restoreGraphFilters();
        render();
        showToast(result.conflict ? 'הנתונים עודכנו מהתראה. השינוי לא נשמר; יש לנסות שוב.' : 'השמירה נכשלה. יש לנסות שוב.');
        return false;
      }
      nativeRevision = result.revision;
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  } catch (error) {
    console.error('Unable to save local data:', error);
    showToast('לא ניתן לשמור. כדאי לפנות מקום במכשיר ולנסות שוב.');
    return false;
  }
  return true;
}

function migratePackIntakes(data) {
  for (const event of data.events) {
    if (!event.packId || !event.groupId || data.packIntakes.some(item => item.groupId === event.groupId)) continue;
    const members = data.events.filter(item => item.groupId === event.groupId);
    data.packIntakes.push({
      packId: event.packId, packName: event.packName || '', groupId: event.groupId,
      time: event.time, medIds: members.map(item => item.medId),
      ...(event.alarmId ? { alarmId: event.alarmId, alarmTime: event.alarmTime || '' } : {})
    });
  }
}

function syncPackSchedules() {
  const date = localDate();
  const knownSlots = new Set(state.packSchedules.filter(item => item.alarmId).map(item => item.alarmId));
  for (const alarm of state.alarms) if (alarm.id) knownSlots.add(alarm.id);
  for (const alarmId of knownSlots) {
    const alarm = state.alarms.find(item => item.id === alarmId);
    const pack = alarm && state.packs.find(item => item.id === alarm.packId);
    const previous = state.packSchedules.filter(item => item.alarmId === alarmId)
      .sort((a, b) => b.from.localeCompare(a.from))[0];
    const days = alarm && pack?.medIds?.length && alarm.enabled
      && (alarm.notificationEnabled !== false || alarm.alarmClock !== false)
      ? [...new Set((Array.isArray(alarm.days) ? alarm.days : []).filter(day => Number.isInteger(day) && day >= 0 && day <= 6))].sort()
      : [];
    const next = {
      packId: alarm?.packId || previous?.packId || '',
      alarmId,
      packName: pack?.name || previous?.packName || '',
      time: alarm?.time || previous?.time || '',
      from: date,
      days
    };
    if (previous && previous.packId === next.packId && previous.packName === next.packName
        && previous.time === next.time && JSON.stringify(previous.days) === JSON.stringify(days)) continue;
    if (previous?.from === date) state.packSchedules = state.packSchedules.filter(item => item !== previous);
    state.packSchedules.push(next);
  }
  const legacySchedules = new Map();
  for (const schedule of state.packSchedules.filter(item => !item.alarmId)) {
    const previous = legacySchedules.get(schedule.packId);
    if (!previous || schedule.from > previous.from) legacySchedules.set(schedule.packId, schedule);
  }
  for (const [packId, previous] of legacySchedules) {
    if (previous.from === date) continue;
    const pack = state.packs.find(item => item.id === packId);
    state.packSchedules.push({ packId, packName: pack?.name || previous.packName, from: date, days: [] });
  }
}

function matchesPackSlot(item, alarmId) {
  return alarmId ? item.alarmId === alarmId || !item.alarmId : !item.alarmId;
}

function packTakenToday(packId, alarmId = '', now = Date.now()) {
  const start = startOfDay(new Date(now));
  const tomorrow = new Date(start);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return state.packIntakes.find(item => item.packId === packId && matchesPackSlot(item, alarmId)
    && item.time >= start && item.time < tomorrow.getTime());
}

function packSkippedToday(packId, alarmId = '', date = localDate()) {
  return state.skips.find(item => item.packId === packId && item.date === date && matchesPackSlot(item, alarmId));
}

function alarmsForPackOnDay(packId, day) {
  return state.alarms.filter(alarm => (!packId || alarm.packId === packId) && alarm.enabled
    && (alarm.notificationEnabled !== false || alarm.alarmClock !== false)
    && Array.isArray(alarm.days) && alarm.days.includes(day));
}

function packSlotsTakenToday(packId, now = new Date()) {
  const alarms = alarmsForPackOnDay(packId, now.getDay());
  return alarms.length
    ? alarms.every(alarm => Boolean(packTakenToday(packId, alarm.id, now.getTime())))
    : Boolean(packTakenToday(packId, '', now.getTime()));
}

function nextAvailablePackAlarm(packId, now = new Date()) {
  return alarmsForPackOnDay(packId, now.getDay())
    .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')))
    .find(alarm => !packTakenToday(packId, alarm.id, now.getTime())) || null;
}

function latestIntakeForMedicine(medId) {
  return state.events.reduce((latest, event) =>
    event.medId === medId && (!latest || event.time >= latest.time) ? event : latest, null);
}

function feedbackEligible(event, now = Date.now()) {
  const medicine = event && state.medicines.find(med => med.id === event.medId);
  return Boolean(event && medicine && !medicine.archived && medicine.feedbackEnabled === true
    && !state.feedback.some(item => item.eventId === event.id)
    && event.time <= now && now - event.time <= FEEDBACK_WINDOW_MS
    && latestIntakeForMedicine(event.medId) === event);
}

function intakeQuantity(medicine, pack = null) {
  const overrides = pack?.quantities;
  if (overrides != null && (typeof overrides !== 'object' || Array.isArray(overrides))) return null;
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, medicine.id)) {
    const quantity = overrides[medicine.id];
    return typeof quantity === 'number' && Number.isFinite(quantity) && quantity >= 0.1 && quantity <= 1000
      && Math.abs(quantity * 10 - Math.round(quantity * 10)) < 1e-8 ? quantity : null;
  }
  return Number(medicine.quantity) || 1;
}

function missedPacks() {
  const result = [];
  const bySlot = new Map();
  for (const schedule of state.packSchedules) {
    const key = schedule.alarmId ? `alarm:${schedule.alarmId}` : `legacy:${schedule.packId}`;
    if (!bySlot.has(key)) bySlot.set(key, []);
    bySlot.get(key).push(schedule);
  }
  for (const revisions of bySlot.values()) {
    revisions.sort((a, b) => a.from.localeCompare(b.from));
    const first = revisions[0].from.split('-').map(Number);
    if (first.length !== 3 || first.some(number => !Number.isInteger(number))) continue;
    for (const date = new Date(first[0], first[1] - 1, first[2]); startOfDay(date) < startOfDay(); date.setDate(date.getDate() + 1)) {
      const day = localDate(date);
      const revision = [...revisions].reverse().find(item => item.from <= day);
      if (!revision || !Array.isArray(revision.days) || !revision.days.includes(date.getDay())) continue;
      const taken = state.packIntakes.some(item => item.packId === revision.packId
        && matchesPackSlot(item, revision.alarmId || '')
        && localDate(new Date(item.time)) === day);
      if (taken || state.skips.some(item => item.packId === revision.packId && item.date === day
          && matchesPackSlot(item, revision.alarmId || ''))) continue;
      const missedAt = new Date(date);
      if (revision.time && /^([01]\d|2[0-3]):[0-5]\d$/.test(revision.time)) {
        const [hour, minute] = revision.time.split(':').map(Number);
        missedAt.setHours(hour, minute, 0, 0);
      } else {
        missedAt.setDate(missedAt.getDate() + 1);
        missedAt.setMilliseconds(missedAt.getMilliseconds() - 1);
      }
      result.push({
        missed: true, packName: revision.packName, alarmId: revision.alarmId || '',
        alarmTime: revision.alarmId ? revision.time || '' : '', time: missedAt.getTime()
      });
    }
  }
  return result;
}

function escapeHTML(value = '') {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function quantityText(value, unit = 'unit') {
  const labels = QUANTITY_UNITS[unit] || QUANTITY_UNITS.unit;
  return `${value} ${Number(value) === 1 ? labels.singular : labels.plural}`;
}

function localDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function startOfDay(date = new Date()) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result.getTime();
}

function todayEvents() {
  const start = startOfDay();
  return state.events.filter(event => event.time >= start).sort((a, b) => b.time - a.time);
}

function changeSkip(action, id, alarmId = '') {
  const date = localDate();
  const existing = state.skips.find(item => item.date === date && item.id === id);
  let next;
  if (action === 'undo-skip') {
    if (!existing) return showToast('לא נמצא דילוג להיום.');
    next = state.skips.filter(item => item !== existing);
  } else {
    const pack = action === 'skip-pack' ? state.packs.find(item => item.id === id && item.medIds.length) : null;
    const med = action === 'skip-med' ? state.medicines.find(item => item.id === id && !item.archived && item.type === 'regular' && !state.packs.some(group => group.medIds.includes(id))) : null;
    const alarm = pack && alarmId ? state.alarms.find(item => item.id === alarmId && item.packId === id) : null;
    const duplicateSkip = state.skips.some(item => item.date === date && (pack
      ? item.packId === id && matchesPackSlot(item, alarmId)
      : item.medId === id));
    if ((!pack && !med) || (alarmId && !alarm) || (pack && packTakenToday(id, alarmId))
        || (med && todayEvents().some(event => event.medId === id && event.time <= Date.now()))
        || duplicateSkip) return showToast('אין מנה זמינה לסימון דילוג.');
    const name = pack ? `${pack.name}${alarm ? ` · ${alarm.time}` : ''}` : med.name;
    if (!confirm(`האם באמת התכוונת לדלג היום על „${name}”? לא תירשם נטילה והמלאי לא ישתנה.`)) return;
    if (date !== localDate()) return showToast('היום התחלף. יש לבחור שוב את המנה.');
    next = [...state.skips, {
      id: crypto.randomUUID(), date, time: Date.now(), name,
      ...(pack ? { packId: id, ...(alarm ? { alarmId, alarmTime: alarm.time } : {}) } : { medId: id })
    }];
  }
  const original = state;
  const previous = state.skips;
  state.skips = next;
  if (save()) { render(); showToast(existing ? 'סימון הדילוג בוטל.' : 'הדילוג נרשם ביומן.'); }
  else if (state === original) state.skips = previous;
}

function requiredProgress(day = new Date(), end = Date.now() + 1) {
  const groupedIds = new Set(state.packs.flatMap(pack => pack.medIds));
  const date = localDate(day);
  let scheduledPacks;
  if (date === localDate()) {
    scheduledPacks = alarmsForPackOnDay('', day.getDay()).map(alarm => ({ packId: alarm.packId, alarmId: alarm.id }));
  } else {
    const latestBySlot = new Map();
    for (const schedule of state.packSchedules.filter(item => item.from <= date)) {
      const key = schedule.alarmId ? `alarm:${schedule.alarmId}` : `legacy:${schedule.packId}`;
      const previous = latestBySlot.get(key);
      if (!previous || schedule.from > previous.from) latestBySlot.set(key, schedule);
    }
    scheduledPacks = [...latestBySlot.values()]
      .filter(schedule => Array.isArray(schedule.days) && schedule.days.includes(day.getDay()))
      .map(schedule => ({ packId: schedule.packId, alarmId: schedule.alarmId || '' }));
  }
  const regularIds = new Set(state.medicines.filter(med => !med.archived && med.type === 'regular').map(med => med.id));
  const slots = scheduledPacks.flatMap(scheduled => {
    const pack = state.packs.find(item => item.id === scheduled.packId);
    return pack ? [...new Set(pack.medIds)].filter(id => regularIds.has(id))
      .map(medId => ({ medId, packId: pack.id, alarmId: scheduled.alarmId, taken: false })) : [];
  });
  for (const medId of regularIds) {
    if (!groupedIds.has(medId)) slots.push({ medId, packId: '', taken: false });
  }
  const start = startOfDay(day);
  const events = state.events.filter(event => event.time >= start && event.time < end);
  const counted = new Set();
  for (const event of events.filter(item => item.packId)) {
    const slot = slots.find(item => !item.taken && item.medId === event.medId && item.packId === event.packId
      && (!event.alarmId || !item.alarmId || item.alarmId === event.alarmId));
    if (slot) { slot.taken = true; counted.add(event); }
  }
  for (const event of events.filter(item => !counted.has(item))) {
    const slot = slots.find(item => !item.taken && item.medId === event.medId && (!event.packId || !item.packId));
    if (slot) slot.taken = true;
  }
  return { taken: slots.filter(slot => slot.taken).length, required: slots.length };
}

function categoryName(medicine) {
  return (medicine.category || 'ללא קטגוריה').trim() || 'ללא קטגוריה';
}

function ruleFor(medicine) {
  return state.categoryRules[categoryName(medicine)] || { minHours: Number(medicine.minHours) || 0, maxPerDay: Number(medicine.maxPerDay) || 0 };
}

function blockHours(medicine, rule) {
  return Math.max(0, Number(medicine?.blockHours ?? rule.minHours) || 0);
}

function categoryEvents(category, since = 0) {
  const medicineIds = new Set(state.medicines.filter(medicine => categoryName(medicine) === category).map(medicine => medicine.id));
  const existingIds = new Set(state.medicines.map(medicine => medicine.id));
  return state.events.filter(event => event.time >= since && (medicineIds.has(event.medId)
    || (!existingIds.has(event.medId) && (event.deletedMedSafetyCategory || event.category) === category)));
}

function medicationStatus(medicine) {
  const category = categoryName(medicine);
  const rule = ruleFor(medicine);
  const events = categoryEvents(category);
  const dailyEvents = events.filter(event => event.time >= startOfDay());
  const latest = events.reduce((max, event) => Math.max(max, event.time), 0);
  const waitUntil = events.reduce((max, event) => {
    const med = state.medicines.find(item => item.id === event.medId);
    const hours = med ? blockHours(med, rule) : Math.max(0, Number(event.deletedMedBlockHours ?? rule.minHours) || 0);
    return Math.max(max, event.time + hours * 3600000);
  }, 0);
  const max = Math.max(0, Number(rule.maxPerDay) || 0);
  const reason = max && dailyEvents.length >= max
    ? `המכסה היומית לקטגוריה „${category}” נוצלה (${dailyEvents.length}/${max}).`
    : waitUntil > Date.now()
      ? `אפשר ליטול תרופה נוספת בקטגוריה „${category}” בעוד ${formatDuration(waitUntil - Date.now())}.`
      : '';
  return { allowed: !reason, reason, latest, waitUntil, dailyCount: dailyEvents.length, max };
}

function formatDuration(ms) {
  const minutes = Math.max(0, Math.ceil(ms / 60000));
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return hours ? `${hours} שע׳${remainder ? ` ו־${remainder} דק׳` : ''}` : `${minutes} דקות`;
}

function formatTime(timestamp) {
  return new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit' }).format(new Date(timestamp));
}

function formatDate(timestamp, opts = { day: 'numeric', month: 'short' }) {
  return new Intl.DateTimeFormat('he-IL', opts).format(new Date(timestamp));
}

function showToast(message, groupId = '') {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  if (groupId) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = 'undo-group';
    button.dataset.id = groupId;
    button.textContent = 'ביטול';
    toast.append(' ', button);
  }
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), groupId ? 5000 : 2800);
}

function medicineSearchText(med) {
  return `${med.name || ''} ${med.dose || ''} ${categoryName(med)}`.toLocaleLowerCase();
}

function filterChoices(input, selector, keepSelected = false) {
  const query = (input?.value || '').trim().toLocaleLowerCase();
  if (!document.querySelectorAll) return;
  document.querySelectorAll(selector).forEach(item => {
    item.hidden = !item.dataset.search.includes(query) && !(keepSelected && item.querySelector('input[type="checkbox"]').checked);
  });
}

function filterHomeMedicines(input) {
  filterChoices(input, '#medicines-list [data-search]');
  document.querySelectorAll('#medicines-list .medicine-group').forEach(group => {
    group.hidden = !group.querySelector('[data-search]:not([hidden])');
  });
}

function updateSourcePicker() {
  document.querySelectorAll('#intake-source [data-source]').forEach(button => {
    const selected = button.dataset.source === currentSource;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
}

function nextPackAlarm(pack, now = new Date(), alarmId = '') {
  let next = null;
  for (const alarm of state.alarms) {
    if (alarm.packId !== pack.id || (alarmId && alarm.id !== alarmId) || !alarm.enabled
        || (alarm.notificationEnabled === false && alarm.alarmClock === false) || !Array.isArray(alarm.days)) continue;
    const match = /^(\d{2}):(\d{2})$/.exec(alarm.time || '');
    if (!match) continue;
    for (let offset = 0; offset <= 7; offset++) {
      const date = new Date(now);
      date.setDate(date.getDate() + offset);
      date.setHours(Number(match[1]), Number(match[2]), 0, 0);
      if (offset === 0 && packTakenToday(pack.id, alarm.id, now.getTime())) continue;
      const dueToday = offset === 0 && date <= now;
      if ((dueToday || date > now) && alarm.days.includes(date.getDay()) && (!next || date < next)) next = date;
    }
  }
  return next;
}

function showModal(title, body) {
  document.querySelector('#modal-content').innerHTML = `<div class="modal-inner"><div class="modal-heading"><h2>${title}</h2><button class="close-button" type="button" data-action="close-modal" aria-label="סגירה">×</button></div>${body}</div>`;
  if (!modal.open) modal.showModal();
}

function closeModal() {
  pendingOverride = null;
  pendingTransfer = null;
  if (modal.open) modal.close();
}

modal.addEventListener('close', () => { pendingOverride = null; pendingTransfer = null; });

function renderHome() {
  document.querySelector('#today-label').textContent = new Intl.DateTimeFormat('he-IL', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  const today = todayEvents();
  const medForEvent = event => state.medicines.find(med => med.id === event.medId);
  const progress = requiredProgress();
  document.querySelector('#progress-value').textContent = `${progress.taken}/${progress.required}`;
  document.querySelector('.day-progress').hidden = progress.required === 0;
  const selectedCategories = Array.isArray(state.settings.progressCategories) ? state.settings.progressCategories : [];
  const categoryProgress = document.querySelector('#category-progress');
  categoryProgress.hidden = selectedCategories.length === 0;
  categoryProgress.innerHTML = selectedCategories.map(category => {
    const count = today.filter(event => (event.category || (medForEvent(event) && categoryName(medForEvent(event)))) === category).length;
    return `<span>${escapeHTML(category)}: ${count} נטילות</span>`;
  }).join('');

  const active = state.medicines.filter(medicine => !medicine.archived);
  const groupedIds = new Set(state.packs.flatMap(pack => pack.medIds));
  const todaySkips = state.skips.filter(item => item.date === localDate());
  const activeById = new Map(active.map(medicine => [medicine.id, medicine]));
  const packsWithMembers = state.packs.flatMap(pack => {
    const members = pack.medIds.map(id => activeById.get(id)).filter(Boolean);
    const alarms = state.alarms.filter(alarm => alarm.packId === pack.id && alarm.enabled
      && (alarm.notificationEnabled !== false || alarm.alarmClock !== false)
      && Array.isArray(alarm.days) && alarm.days.length);
    const slots = alarms.length ? alarms.map(alarm => ({ alarm, alarmId: alarm.id })) : [{ alarm: null, alarmId: '' }];
    return slots.map(({ alarm, alarmId }) => ({
      pack, members, alarm, alarmId, next: alarm ? nextPackAlarm(pack, new Date(), alarm.id) : null,
      taken: packTakenToday(pack.id, alarmId), skipped: packSkippedToday(pack.id, alarmId)
    }));
  }).sort((a, b) => {
    const timeA = a.taken || !a.members.length ? Infinity : a.next?.getTime() ?? Infinity;
    const timeB = b.taken || !b.members.length ? Infinity : b.next?.getTime() ?? Infinity;
    return timeA - timeB;
  });
  const packs = document.querySelector('#packs-list');
  packs.innerHTML = packsWithMembers.length
    ? packsWithMembers.map(({ pack, members, alarm, alarmId, next, taken, skipped }, index) => {
      const remaining = taken ? state.events.filter(event => event.groupId === taken.groupId).length : 0;
      const status = taken ? (remaining < taken.medIds.length ? 'נלקחה חלקית היום' : 'נלקחה היום') : '';
      const due = members.length > 0 && next && next.getTime() <= Date.now() && !taken;
      const scheduleTag = members.length && next ? `<span class="tag${due ? ' due' : ''}">${due ? 'ממתינה מאז' : `◷ ${escapeHTML(DAY_NAMES[next.getDay()])}`} ${escapeHTML(formatTime(next))}</span>` : '';
      const slotAttribute = alarm ? ` data-alarm-id="${escapeHTML(alarmId)}"` : '';
      return `<article class="pack-card${index === 0 && next && members.length && !taken ? ' next-pack' : ''}"><div class="pack-content"><div class="pack-name">${escapeHTML(pack.name)}${alarm ? ` · ${escapeHTML(alarm.time || '')}` : ''} ${scheduleTag}</div><div class="pack-details">${members.length ? `${members.length} ${members.length === 1 ? 'תרופה' : 'תרופות'}` : 'אין תרופות בחבילה'}${status ? ` · ${status}` : skipped ? ' · סומן דילוג' : ''}</div></div><div class="pack-card-actions"><button class="primary-button" type="button" data-action="take-pack" data-id="${escapeHTML(pack.id)}"${slotAttribute} ${members.length && !taken ? '' : 'disabled'}>${taken ? 'נלקחה היום' : alarm ? 'לקיחת המנה' : 'לקיחת החבילה'}</button>${members.length && !taken && !skipped ? `<button class="text-button" type="button" data-action="skip-pack" data-id="${escapeHTML(pack.id)}"${slotAttribute}>סימון דילוג</button>` : ''}<button class="text-button" type="button" data-action="edit-pack" data-id="${escapeHTML(pack.id)}">הגדרות חבילה</button></div></article>`;
    }).join('')
    : `<div class="empty-state compact">עוד אין חבילות. אפשר להוסיף אחת כשרוצים.</div>`;

  const medicines = document.querySelector('#medicines-list');
  function medicineCard(medicine, pack = null) {
      const status = medicationStatus(medicine);
      const latest = status.latest ? `נטילה אחרונה: ${formatTime(status.latest)} · ${formatDuration(Date.now() - status.latest)} עברו` : 'עדיין לא נרשמה נטילה';
      const home = Inventory.total(medicine, 'home');
      const bag = Inventory.total(medicine, 'bag');
      const stock = [home !== null ? `בית: ${quantityText(home, medicine.unit)}` : '', bag !== null ? `תיק: ${quantityText(bag, medicine.unit)}` : ''].filter(Boolean).join(' · ');
      const skipped = todaySkips.some(item => item.medId === medicine.id);
      const canSkip = !skipped && medicine.type === 'regular' && !groupedIds.has(medicine.id) && !today.some(item => item.medId === medicine.id && item.time <= Date.now());
      const timerEvent = state.events.filter(event => {
        if (event.medId !== medicine.id || event.time > Date.now()) return false;
        const timerEnabled = event.timer === true || (event.timer === undefined && (medicine.timerEnabled === true || medicine.type === 'timer'));
        if (!timerEnabled) return false;
        const fallbackHours = Number(state.settings.timerHours);
        const configuredHours = event.timerHours ?? medicine.timerHours ?? (Number.isFinite(fallbackHours) ? fallbackHours : 8);
        const duration = (configuredHours >= 0.5 && configuredHours <= 168 ? configuredHours : 8) * 3600000;
        return event.time + duration > Date.now();
      }).sort((a, b) => b.time - a.time)[0];
      let timerDuration = 8 * 3600000;
      if (timerEvent) {
        const fallbackHours = Number(state.settings.timerHours);
        const configuredHours = timerEvent.timerHours ?? medicine.timerHours ?? (Number.isFinite(fallbackHours) ? fallbackHours : 8);
        timerDuration = (configuredHours >= 0.5 && configuredHours <= 168 ? configuredHours : 8) * 3600000;
      }
      const blockEvent = categoryEvents(categoryName(medicine)).filter(event => {
        const med = state.medicines.find(item => item.id === event.medId);
        const hours = med ? blockHours(med, ruleFor(medicine)) : Math.max(0, Number(event.deletedMedBlockHours ?? ruleFor(medicine).minHours) || 0);
        return event.time + hours * 3600000 === status.waitUntil;
      })[0];
      return `<article class="medicine-card" data-search="${escapeHTML(medicineSearchText(medicine))}">
        <div class="medicine-top"><div><div class="medicine-title">${escapeHTML(medicine.name)}</div><div class="medicine-dose">${escapeHTML(medicine.dose || 'מינון לא צוין')} · לנטילה: ${escapeHTML(quantityText(medicine.quantity ?? 1, medicine.unit))}</div></div><span class="tag ${medicine.type === 'optional' || medicine.type === 'timer' ? 'optional' : ''}">${TYPE_LABELS[medicine.type] || TYPE_LABELS.regular}</span></div>
        <div class="medicine-meta"><span>${escapeHTML(categoryName(medicine))}</span>${pack ? `<span>· כמות בחבילה: ${escapeHTML(quantityText(intakeQuantity(medicine, pack) ?? '?', medicine.unit))}</span>` : ''}${stock ? `<span>· ${escapeHTML(stock)}</span>` : ''}<span>· ${escapeHTML(latest)}</span></div>
        <div class="medicine-actions"><button class="primary-button" type="button" data-action="take-med" data-id="${escapeHTML(medicine.id)}">＋ ${pack ? 'סימון נטילה נפרדת' : 'סימון נטילה'}</button><button class="action-link" type="button" data-action="edit-med" data-id="${escapeHTML(medicine.id)}" aria-label="עריכת ${escapeHTML(medicine.name)}">עריכה</button></div>
        ${canSkip ? `<button class="text-button" type="button" data-action="skip-med" data-id="${escapeHTML(medicine.id)}">סימון דילוג</button>` : skipped ? '<div class="medicine-meta">סומן דילוג היום</div>' : ''}
        ${status.reason ? `<div class="safety-inline ${status.max && status.dailyCount >= status.max ? 'danger' : ''}">${escapeHTML(status.reason)}</div>` : ''}
        ${['home', 'bag'].filter(source => Inventory.low(medicine, source)).map(source => `<div class="safety-inline danger">מלאי ${source === 'home' ? 'הבית' : 'התיק'} נמוך (${escapeHTML(quantityText(Inventory.total(medicine, source), medicine.unit))}).${source === 'bag' && home > 0 && !Inventory.low(medicine, 'home') ? ` <button type="button" class="secondary-button refill-button" data-action="transfer" data-id="${escapeHTML(medicine.id)}">העברה מהבית לתיק</button>` : ''}</div>`).join('')}
        ${status.waitUntil > Date.now() && blockEvent ? `<div class="card-timer" data-countdown-end="${status.waitUntil}" data-countdown-start="${blockEvent.time}"><span></span><div class="timer-track"><div></div></div></div>` : timerEvent ? `<div class="card-timer" data-timer-end="${timerEvent.time + timerDuration}" data-timer-start="${timerEvent.time}"><span></span><div class="timer-track"><div></div></div></div>` : ''}
      </article>`;
  }
  const openGroups = new Set([...medicines.querySelectorAll('.medicine-group[open]')].map(group => group.dataset.groupId));
  const individual = active.filter(med => med.homeVisibility === 'show' || (med.homeVisibility !== 'hide' && !groupedIds.has(med.id))).map(med => medicineCard(med)).join('');
  const disclosure = (id, name, members, pack = null) => members.length ? `<details class="medicine-group" data-group-id="${escapeHTML(id)}"${openGroups.has(id) ? ' open' : ''}><summary>${escapeHTML(name)} · ${members.length} ${members.length === 1 ? 'תרופה' : 'תרופות'}</summary>${pack ? '<p class="form-hint">סימון נטילה נפרדת משתמש בכמות הרגילה של התרופה.</p>' : ''}<div class="medicine-list">${members.map(med => medicineCard(med, pack)).join('')}</div></details>` : '';
  const groups = state.packs.map(pack => ({
    pack, members: pack.medIds.map(id => activeById.get(id)).filter(Boolean)
  })).map(({ pack, members }) =>
    disclosure(`pack:${pack.id}`, pack.name, members.filter(med => med.homeVisibility !== 'show'), pack)).join('') +
    disclosure('hidden', 'תרופות מוסתרות', active.filter(med => med.homeVisibility === 'hide' && !groupedIds.has(med.id)));
  medicines.innerHTML = active.length
    ? individual + groups
    : `<div class="empty-state"><strong>נתחיל בקטן</strong>הוסיפו תרופה כדי להתחיל לעקוב.</div>`;
  document.querySelector('#home-search-field').hidden = active.length <= 5;
  if (active.length <= 5) document.querySelector('#home-search').value = '';
  filterHomeMedicines(document.querySelector('#home-search'));
  renderLogs();
  renderFeedbackPrompt();
  updateSourcePicker();

  const alert = document.querySelector('#safety-notice');
  const blocks = state.medicines.filter(med => !med.archived).map(medicationStatus).filter(status => !status.allowed);
  const permissions = nativeApp ? JSON.parse(nativeApp.permissionStatus()) : null;
  const missingPermission = hasMissingReminderPermission(permissions);
  const channelIssue = permissions?.fullScreenChannelIssues?.length > 0;
  const notices = [];
  if (missingPermission) notices.push('התראות, שעונים מדויקים או מסך מלא אינם מאושרים. יש להפעיל אותם בהגדרות כדי לקבל תזכורות מלאות.');
  else if (channelIssue) notices.push('ערוץ של שעון חבילה חסום או מוגדר בעדיפות נמוכה מדי למסך מלא. אפשר לפתוח את הגדרות הערוץ דרך הגדרות ← אפליקציה.');
  if (blocks.length) notices.push(`לתשומת לבך: ${blocks[0].reason}`);
  alert.hidden = notices.length === 0;
  alert.classList.toggle('danger', missingPermission || channelIssue || blocks.some(status => status.max && status.dailyCount >= status.max));
  alert.textContent = notices.join(' ');
}

function hasMissingReminderPermission(permissions) {
  return Boolean(permissions && (!permissions.notifications || !permissions.exact || !permissions.fullScreen));
}

function renderLogs() {
  const skips = state.skips.map(item => ({ ...item, skipped: true }));
  const today = [...todayEvents(), ...skips.filter(item => item.date === localDate())].sort((a, b) => b.time - a.time);
  document.querySelector('#today-log').innerHTML = today.length
    ? today.map(renderLogCard).join('')
    : `<div class="empty-state">עדיין אין נטילות היום. כשהן יירשמו, הן יופיעו כאן.</div>`;
  const all = [...state.events, ...skips, ...missedPacks()].sort((a, b) => b.time - a.time);
  const recent = all.filter(item => item.time >= Date.now() - 86400000);
  const pinned = new Map();
  for (const event of recent) {
    if (event.missed || event.skipped || event.time > Date.now()) continue;
    const med = state.medicines.find(item => item.id === event.medId);
    if (!(event.timer === true || (event.timer === undefined && med?.timerEnabled === true) || (event.timer === undefined && med?.type === 'timer'))) continue;
    const category = event.category || (med && categoryName(med)) || 'ללא קטגוריה';
    if (!pinned.has(category)) pinned.set(category, event);
  }
  document.querySelector('#pinned-timers').hidden = pinned.size === 0;
  document.querySelector('#pinned-timer-list').innerHTML = [...pinned.entries()].map(([category, event]) =>
    renderPinnedTimer(category, event)).join('');
  historyBoundary = recent.length ? Math.min(...recent.map(item => item.time + 86400000)) : Infinity;
  const visible = historyExpanded ? all : recent;
  document.querySelector('#history-list').innerHTML = visible.length
    ? visible.map(item => item.missed ? `<article class="log-card"><div class="log-main"><div class="log-title">${escapeHTML(item.packName)}${item.alarmTime ? ` · ${escapeHTML(item.alarmTime)}` : ''}</div><div class="override-note">המשבצת לא נלקחה ביום המתוכנן</div></div><div class="log-time">${formatDate(item.time)}</div></article>` : renderLogCard(item)).join('')
    : `<div class="empty-state">יומן הנטילות שלך יופיע כאן.</div>`;
  document.querySelector('#load-history').hidden = historyExpanded || all.length === recent.length;
  updateLogTimers();
}

function renderPinnedTimer(category, event) {
  return `<article class="timer-summary"><div class="eyebrow">${escapeHTML(category)}</div><div class="timer-summary-main"><strong>${escapeHTML(event.medName)}</strong><span>נלקחה בשעה ${formatTime(event.time)}</span></div><div class="log-timer" data-timer-time="${Number(event.time)}"><small>זמן מאז הנטילה</small><strong dir="ltr"></strong></div></article>`;
}

function renderLogCard(event) {
  if (event.skipped) return `<article class="log-card"><div class="log-main"><div class="log-title">${escapeHTML(event.name)}</div><div class="log-detail">דילוג מכוון · לא נרשמה נטילה</div>${event.date === localDate() ? `<button type="button" class="text-button" data-action="undo-skip" data-id="${escapeHTML(event.id)}">ביטול סימון דילוג</button>` : ''}</div><div class="log-time">${formatDate(event.time)}<br>${formatTime(event.time)}</div></article>`;
  const mood = state.feedback.filter(item => item.eventId === event.id).sort((a, b) => b.time - a.time)[0];
  const medicine = state.medicines.find(med => med.id === event.medId);
  const timer = event.timer === true || (event.timer === undefined && medicine && (medicine.timerEnabled === true || medicine.type === 'timer'));
  const unit = event.unit || medicine?.unit || 'unit';
  const active = timer && event.time <= Date.now() && event.time > Date.now() - 86400000;
  return `<article class="log-card"><div class="log-main"><div class="log-title">${escapeHTML(event.medName)}</div><div class="log-detail">${escapeHTML(event.dose || '')}${event.quantity != null ? ` · ${escapeHTML(quantityText(event.quantity, unit))}` : ''}${event.packName ? ` · ${escapeHTML(event.packName)}${event.alarmTime ? ` · ${escapeHTML(event.alarmTime)}` : ''}` : ''}${event.stockChange ? ` · מלאי ${event.stockChange.source === 'bag' ? 'תיק' : 'בית'}` : ''}</div>${active ? `<div class="log-timer" data-timer-time="${Number(event.time)}"><small>זמן מאז הנטילה</small><strong dir="ltr"></strong></div>` : ''}${event.override ? '<div class="override-note">בוצע למרות אזהרת בטיחות או מלאי</div>' : ''}${event.stockChange?.shortfall ? `<div class="override-note">חסרו ${escapeHTML(quantityText(event.stockChange.shortfall, unit))} במלאי</div>` : ''}${mood ? `<div class="log-feedback">${MOODS[mood.rating - 1]} ${mood.rating}/5${mood.note ? ` · ${escapeHTML(mood.note)}` : ''}</div>` : event.feedbackDue && feedbackEligible(event) ? `<button class="text-button" type="button" data-action="feedback" data-id="${escapeHTML(event.id)}">＋ הוספת משוב</button>` : ''}${event.time >= startOfDay() && event.time <= Date.now() ? `<button class="text-button" type="button" data-action="undo-event" data-id="${escapeHTML(event.id)}">↶ ביטול נטילה</button>` : ''}</div><div class="log-time">${formatDate(event.time, { day: 'numeric', month: 'short' })}<br>${formatTime(event.time)}</div></article>`;
}

function updateLogTimers() {
  const clock = ms => {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return [Math.floor(seconds / 3600), Math.floor(seconds % 3600 / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':');
  };
  document.querySelectorAll('[data-timer-time]').forEach(element => {
    const elapsed = Math.floor((Date.now() - Number(element.dataset.timerTime)) / 1000);
    if (elapsed < 0 || elapsed >= 86400) { element.remove(); return; }
    const hours = Math.floor(elapsed / 3600);
    const minutes = Math.floor(elapsed % 3600 / 60);
    const seconds = elapsed % 60;
    element.querySelector('strong').textContent = [hours, minutes, seconds].map(value => String(value).padStart(2, '0')).join(':');
  });
  document.querySelectorAll('[data-countdown-end], [data-timer-end]').forEach(element => {
    const now = Date.now();
    const end = Number(element.dataset.countdownEnd || element.dataset.timerEnd);
    const start = Number(element.dataset.countdownStart || element.dataset.timerStart);
    if (element.dataset.countdownEnd) {
      element.querySelector('span').textContent = end > now ? `זמן חסימה נותר: ${clock(end - now)}` : 'זמן החסימה הסתיים';
      element.querySelector('.timer-track div').style.width = `${Math.max(0, Math.min(100, (now - start) / (end - start) * 100))}%`;
    } else {
      if (now >= end) { element.remove(); return; }
      element.querySelector('span').textContent = `זמן טיימר נותר: ${clock(end - now)}`;
      element.querySelector('.timer-track div').style.width = `${Math.max(0, Math.min(100, (now - start) / (end - start) * 100))}%`;
    }
  });
}
function renderFeedbackPrompt() {
  if (feedbackNoteId) return;
  const pending = state.events.filter(event => event.feedbackDue && feedbackEligible(event) && state.medicines.some(med => med.id === event.medId && !med.archived && med.feedbackEnabled === true) && !state.feedback.some(item => item.eventId === event.id) && Date.now() >= event.feedbackDue);
  const prompt = document.querySelector('#feedback-prompt');
  if (!pending.length) {
    prompt.hidden = true;
    return;
  }
  const event = pending[0];
  const question = state.settings.gender === 'feminine' ? 'איך את מרגישה עכשיו?' : state.settings.gender === 'masculine' ? 'איך אתה מרגיש עכשיו?' : 'איך ההרגשה עכשיו?';
  prompt.hidden = false;
  prompt.innerHTML = `<strong>${question} <span class="subtle">· ${escapeHTML(event.medName)}</span></strong><div class="mood-buttons">${MOODS.map((mood, index) => `<button class="mood-button" type="button" data-action="rate" data-id="${escapeHTML(event.id)}" data-rating="${index + 1}" aria-label="דירוג ${index + 1} מתוך 5">${mood}</button>`).join('')}</div>`;
}

function renderSettings() {
  document.querySelectorAll('[data-gender]').forEach(button => button.classList.toggle('selected', button.dataset.gender === state.settings.gender));
  document.querySelector('#appearance').value = state.settings.appearance || 'system';
  document.querySelector('#accent-color').value = state.settings.accent || 'green';
  document.querySelector('#default-source').value = state.settings.stockSource || 'home';
  document.querySelector('#snooze-minutes').value = state.settings.snoozeMinutes || 15;
  document.querySelector('#timer-hours').value = state.settings.timerHours ?? 8;
  const alarmBehavior = state.settings.alarmBehavior || 'sound-vibrate';
  document.querySelectorAll('[name="alarm-behavior"]').forEach(option => {
    option.checked = option.value === alarmBehavior;
    option.disabled = !nativeApp;
    option.closest('.alarm-behavior-choice').classList.toggle('selected', option.checked);
  });
  document.querySelector('#ignore-dnd').checked = Boolean(state.settings.ignoreDnd);
  document.querySelector('#ignore-dnd').disabled = !nativeApp;
  const alarmSound = state.settings.alarmSound || 'system';
  document.querySelector('#alarm-sound-label').textContent = alarmSoundLabel(alarmSound);
  document.querySelector('#pick-alarm-sound').disabled = !nativeApp;
  document.querySelector('#reset-alarm-sound').disabled = !nativeApp;
  document.querySelector('#reset-alarm-sound').hidden = alarmSound === 'system';
  document.querySelector('#open-dnd-settings').hidden = !nativeApp;
  document.querySelector('#alarm-audio-note').textContent = nativeApp
    ? 'Android עשוי להעדיף את הגדרות ערוץ ההתראה של המכשיר.'
    : 'בחירת צלילים, רטט וחריגה מ״נא לא להפריע״ זמינה בגרסת Android.';
  const archived = state.medicines.filter(med => med.archived);
  document.querySelector('#archived-medicines').innerHTML = archived.length
    ? archived.map(med => `<div class="category-rule"><strong>${escapeHTML(med.name)}</strong><div class="settings-actions"><button class="secondary-button" type="button" data-action="restore-med" data-id="${escapeHTML(med.id)}">שחזור</button><button class="small-button danger" type="button" data-action="delete-med" data-id="${escapeHTML(med.id)}">מחיקה</button></div></div>`).join('')
    : '<div class="empty-state">אין תרופות בארכיון.</div>';
  document.querySelector('[data-action="notifications"]').hidden = Boolean(nativeApp);
  if (nativeApp) {
    const permissions = androidPermissions();
    const actions = document.querySelector('#android-permission-actions');
    const hasPermissionActions = renderPermissionActions(actions, permissions, true);
    actions.hidden = !hasPermissionActions;
    document.querySelector('#android-permission-hint').hidden = !hasPermissionActions;
    document.querySelector('#open-dnd-settings').hidden = permissions.dnd;
    document.querySelector('#reminder-description').textContent = `התראות: ${permissions.notifications ? 'מאושרות' : 'לא מאושרות'} · תזמון מדויק: ${permissions.exact ? 'מאושר' : 'לא מאושר'} · מסך מלא: ${permissions.fullScreen ? 'מאושר' : 'לא מאושר'} · נא לא להפריע (אופציונלי): ${permissions.dnd ? 'מאושר' : 'לא מאושר'}.`;
    document.querySelector('#dnd-status').textContent = state.settings.ignoreDnd
      ? `עקיפת ״נא לא להפריע״ ${permissions.dnd ? 'מאושרת' : 'לא מאושרת — יש לבחור „מרווח” ברשימת הגישה המיוחדת'}`
      : 'עקיפת ״נא לא להפריע״ כבויה';
    const setup = modal.open && document.querySelector('#first-run-permission-actions');
    if (setup && !renderPermissionActions(setup, permissions)) setup.textContent = 'כל ההרשאות הזמינות מאושרות.';
  } else {
    document.querySelector('#dnd-status').textContent = 'הגדרה זו נתמכת רק בגרסת Android.';
  }
}

function androidPermissions() {
  return { ...JSON.parse(nativeApp.permissionStatus()), ...JSON.parse(nativeApp.alarmSettingsStatus()) };
}

function renderPermissionActions(container, permissions, includeChannels = false) {
  const missing = [
    ['notifications', 'notification-settings', 'אישור התראות'],
    ['exact', 'exact-alarm-settings', 'אישור שעונים מדויקים'],
    ['fullScreen', 'full-screen-settings', 'אישור התראות במסך מלא'],
    ['dnd', 'open-dnd-settings', 'אישור עקיפת ״נא לא להפריע״ (אופציונלי)']
  ].filter(([permission]) => !permissions[permission]);
  const actions = missing.map(([, action, label]) => `<button class="secondary-button" type="button" data-action="${action}">${label}</button>`);
  if (includeChannels) for (const issue of permissions.fullScreenChannelIssues || []) {
    const alarm = state.alarms.find(item => item.id === issue.id);
    const pack = alarm && state.packs.find(item => item.id === alarm.packId);
    if (!pack) continue;
    const reason = issue.blocked ? 'הערוץ חסום' : 'עדיפות נמוכה מדי למסך מלא';
    actions.push(`<button class="secondary-button" type="button" data-action="alarm-channel-settings" data-id="${escapeHTML(alarm.id)}">הגדרות ערוץ: ${escapeHTML(pack.name)} · ${escapeHTML(alarm.time)} (${reason})</button>`);
  }
  container.innerHTML = actions.join('');
  return actions.length > 0;
}

function maybeShowPermissionSetup() {
  if (modal.open || !nativeApp.claimPermissionSetup()) return;
  const permissions = androidPermissions();
  if (!hasMissingReminderPermission(permissions) && permissions.dnd) return;
  showModal('הגדרת הרשאות לתזכורות', `<div class="form-grid">
    <p>כדי לקבל תזכורות גם כשהאפליקציה סגורה, אפשר לאשר כאן את ההרשאות החסרות. עקיפת ״נא לא להפריע״ היא אופציונלית.</p>
    <div class="settings-actions" id="first-run-permission-actions"></div>
    <button class="primary-button" type="button" data-action="close-modal">סיום</button>
    <p class="form-hint">אפשר לסיים ולהשלים הרשאות מאוחר יותר בהגדרות האפליקציה.</p>
  </div>`);
  renderPermissionActions(document.querySelector('#first-run-permission-actions'), permissions);
}

function alarmSoundLabel(sound) {
  if (!sound || sound === 'inherit') return 'לפי הגדרות הצליל הכלליות';
  if (sound === 'system') return 'צליל ברירת המחדל במכשיר';
  if (sound === 'silent') return 'ללא צליל';
  return 'צליל מותאם נבחר';
}

function renderGroupSettings() {
  const categories = [...new Set(state.medicines.map(categoryName))];
  const selected = Array.isArray(state.settings.progressCategories) ? state.settings.progressCategories : [];
  document.querySelector('#category-rules').innerHTML = categories.length
    ? categories.map(category => {
      const meds = state.medicines.filter(medicine => categoryName(medicine) === category);
      const rule = ruleFor(meds[0]);
      return `<div class="category-settings" data-category="${escapeHTML(category)}"><strong>${escapeHTML(category)}</strong><label class="pack-choice"><input type="checkbox" class="progress-category" ${selected.includes(category) ? 'checked' : ''}> הצגת מונה נטילות במסך הבית</label><div class="field"><label>זמן חסימה ברירת מחדל לקטגוריה (שעות)<input class="category-hours" type="number" min="0" max="168" step="0.5" value="${escapeHTML(rule.minHours || 0)}"></label><span class="form-hint">חל על תרופות שלא הוגדר להן זמן חסימה אישי.</span></div><div class="field"><label>מקסימום נטילות ביום<input class="category-max" type="number" min="0" max="100" step="1" value="${escapeHTML(rule.maxPerDay || 0)}"></label><span class="form-hint">0 = ללא מגבלה; הכלל משותף לכל תרופות הקטגוריה.</span></div><button class="secondary-button" type="button" data-action="save-category">שמירת כללי הקטגוריה</button></div>`;
    }).join('')
    : `<div class="empty-state">הקטגוריות וכללי הבטיחות יופיעו כאן לאחר הוספת תרופות.</div>`;
  document.querySelector('#pack-settings').innerHTML = state.packs.length
    ? state.packs.map(pack => `<div class="category-rule"><strong>${escapeHTML(pack.name)}</strong><button class="secondary-button" type="button" data-action="edit-pack" data-id="${escapeHTML(pack.id)}">הגדרות חבילה</button></div>`).join('')
    : '<div class="empty-state">אין חבילות להגדרה.</div>';
}

function graphExclusions(key) {
  const ids = state.settings[key];
  return new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []);
}

function restoreGraphFilters() {
  hiddenGraphMedicines = graphExclusions('hiddenGraphMedicines');
  hiddenMoodMedicines = graphExclusions('hiddenMoodMedicines');
}

function renderStatsSummary(days, now) {
  const periodEvents = days.flatMap(day => day.events);
  const types = new Map(state.medicines.map(med => [med.id, med.type]));
  const sos = event => ['optional', 'timer'].includes(event.medType ?? types.get(event.medId));
  const trackedSince = state.events.reduce((start, event) => event.time <= now ? Math.min(start, event.time) : start, now);
  const trackedDay = startOfDay(new Date(trackedSince));
  // The current day is still in progress.
  const completedDays = days.filter(day => day.start >= trackedDay && day.end <= now);
  const progress = completedDays.reduce((total, day) => {
    const result = requiredProgress(new Date(day.start), day.end);
    return { taken: total.taken + result.taken, required: total.required + result.required };
  }, { taken: 0, required: 0 });
  const hours = new Map();
  for (const event of periodEvents.filter(sos)) {
    const hour = new Date(event.time).getHours();
    hours.set(hour, (hours.get(hour) || 0) + 1);
  }
  const peak = [...hours].sort(([hourA, countA], [hourB, countB]) => countB - countA || hourA - hourB)[0];
  const kpis = [
    ['עמידה במנות חובה (אומדן)', progress.required ? `${Math.round(progress.taken / progress.required * 100)}%` : '—'],
    ['ימים ללא נטילות SOS מתועדות', completedDays.length ? completedDays.filter(day => !day.events.some(sos)).length : '—'],
    ['שעה נפוצה לנטילות SOS', peak ? `${String(peak[0]).padStart(2, '0')}:00` : '—']
  ];
  document.querySelector('#stats-summary').innerHTML = kpis.map(([label, value]) => `<div><dt>${label}</dt><dd><bdi>${value}</bdi></dd></div>`).join('');
  document.querySelector('#stats-summary-hint').textContent = periodEvents.length
    ? '— מציין שאין נתונים רלוונטיים לתקופה, למשל ללא לוח זמנים של מנות חובה או ללא נטילות SOS.'
    : 'אין נטילות מתועדות בתקופה שנבחרה. הגרפים יתמלאו לאחר רישום נטילה.';
  const heatmap = document.querySelector('#mood-heatmap');
  heatmap.hidden = activePeriod !== 'month';
  if (heatmap.hidden) return;
  const eventsById = new Map(state.events.map(event => [event.id, event]));
  const excluded = hiddenMoodMedicines;
  const ratings = new Map();
  for (const feedback of state.feedback) {
    const event = eventsById.get(feedback.eventId);
    if (!event || excluded.has(event.medId) || feedback.time < days[0].start || feedback.time >= days[days.length - 1].end
        || feedback.time > now || !(feedback.rating >= 1 && feedback.rating <= 5)) continue;
    const day = startOfDay(new Date(feedback.time));
    const bucket = ratings.get(day) || { sum: 0, count: 0 };
    bucket.sum += Number(feedback.rating);
    bucket.count++;
    ratings.set(day, bucket);
  }
  if (!ratings.size) {
    heatmap.hidden = true;
    return;
  }
  heatmap.hidden = false;
  heatmap.querySelector('ul').innerHTML = days.map(day => {
    const bucket = ratings.get(day.start);
    const average = bucket ? bucket.sum / bucket.count : null;
    const label = `${formatDate(day.start)} · ${average === null ? 'אין דירוגים' : `ממוצע ${average.toFixed(1)} מתוך 5`}`;
    return `<li data-level="${average === null ? 0 : Math.round(average)}" title="${escapeHTML(label)}"><span aria-hidden="true">${escapeHTML(day.label)}</span><span class="sr-only">${escapeHTML(label)}</span></li>`;
  }).join('');
}

function renderStats() {
  const now = Date.now();
  const count = activePeriod === 'week' ? 7 : 30;
  const days = Array.from({ length: count }, (_, index) => {
    const date = new Date();
    date.setDate(date.getDate() - (count - index - 1));
    const start = startOfDay(date);
    date.setDate(date.getDate() + 1);
    const end = startOfDay(date);
    return { start, end, label: activePeriod === 'week' ? new Intl.DateTimeFormat('he-IL', { weekday: 'short' }).format(new Date(start)) : `${new Date(start).getDate()}`, events: state.events.filter(event => event.time >= start && event.time < end && event.time <= now) };
  });
  renderStatsSummary(days, now);
  const periodEvents = days.flatMap(day => day.events);
  const max = Math.max(1, ...days.map(day => day.events.length));
  document.querySelector('#intake-chart').innerHTML = periodEvents.length
    ? days.map(day => `<div class="chart-column" aria-label="${formatDate(day.start, { day: 'numeric', month: 'long' })}: ${day.events.length} נטילות"><span class="chart-value">${day.events.length || ''}</span><div class="chart-bar" style="height:${Math.max(3, day.events.length / max * 95)}px"></div><span class="chart-label">${escapeHTML(day.label)}</span></div>`).join('')
    : '<div class="empty-state chart-empty">אין נתוני נטילות בתקופה שנבחרה.</div>';
  const graphMedicines = new Map(state.medicines.map(med => [med.id, med.name]));
  for (const event of state.events) if (event.medId && !graphMedicines.has(event.medId)) graphMedicines.set(event.medId, event.medName || 'תרופה שנמחקה');
  document.querySelector('#medicine-filter').innerHTML = [...graphMedicines].map(([id, name]) =>
    `<label data-search="${escapeHTML(medicineSearchText(state.medicines.find(med => med.id === id) || { name }))}"><input type="checkbox" class="graph-medicine" value="${escapeHTML(id)}" ${hiddenGraphMedicines.has(id) ? '' : 'checked'}> ${escapeHTML(name)}</label>`).join('') || '<span class="subtle">אין תרופות לבחירה.</span>';
  const byMed = [...graphMedicines].filter(([id]) => !hiddenGraphMedicines.has(id)).map(([id, name]) => ({ name, count: state.events.filter(event => event.medId === id && event.time >= days[0].start && event.time <= Date.now()).length })).sort((a, b) => b.count - a.count);
  const maxMed = Math.max(1, ...byMed.map(item => item.count));
  document.querySelector('#medicine-stats').innerHTML = byMed.length && byMed.some(item => item.count > 0)
    ? byMed.map(item => `<div class="bar-row"><span>${escapeHTML(item.name)}</span><div class="bar-track"><div class="bar-fill" style="width:${item.count / maxMed * 100}%"></div></div><strong>${item.count}</strong></div>`).join('')
    : `<div class="empty-state">${graphMedicines.size ? byMed.length ? 'אין נתוני נטילות בתקופה שנבחרה.' : 'בחרו תרופות להצגה בגרף.' : 'הנתונים יוצגו כאן לאחר רישום נטילות.'}</div>`;
  const moodMedicines = [...graphMedicines].map(([id, name], index) => ({ id, name, color: `hsl(${Math.round(index * 137.508) % 360} 55% 45%)` }));
  document.querySelector('#mood-filter').innerHTML = moodMedicines.map(med =>
    `<label data-search="${escapeHTML(medicineSearchText(state.medicines.find(item => item.id === med.id) || med))}"><input type="checkbox" class="mood-medicine" value="${escapeHTML(med.id)}" ${hiddenMoodMedicines.has(med.id) ? '' : 'checked'}> ${escapeHTML(med.name)}</label>`).join('') || '<span class="subtle">אין תרופות לבחירה.</span>';
  filterChoices(document.querySelector('#usage-search'), '#medicine-filter [data-search]');
  filterChoices(document.querySelector('#mood-search'), '#mood-filter [data-search]');
  const eventMedicines = new Map(state.events.map(event => [event.id, event.medId]));
  const selectedMoods = moodMedicines.filter(med => !hiddenMoodMedicines.has(med.id));
  const feedback = state.feedback.filter(item => item.time >= days[0].start && item.time <= Date.now() && eventMedicines.has(item.eventId));
  document.querySelector('#mood-stats').innerHTML = selectedMoods.length ? selectedMoods.map(med => {
    const ratings = feedback.filter(item => eventMedicines.get(item.eventId) === med.id);
    const average = ratings.length ? ratings.reduce((sum, item) => sum + Number(item.rating), 0) / ratings.length : 0;
    return `<div class="mood-legend"><span class="mood-swatch" style="background:${med.color}"></span><strong>${escapeHTML(med.name)}</strong><span>${ratings.length ? `ממוצע ${average.toFixed(1)} מתוך 5 · ${ratings.length} דירוגים` : 'אין דירוגים בתקופה'}</span></div>`;
  }).join('') : 'בחרו תרופות להצגה בגרף.';
  const selectedFeedback = feedback.filter(item => selectedMoods.some(med => med.id === eventMedicines.get(item.eventId)));
  document.querySelector('#mood-chart').innerHTML = !selectedMoods.length
    ? '<div class="empty-state chart-empty">בחרו תרופות להצגה בגרף.</div>'
    : !selectedFeedback.length
      ? '<div class="empty-state chart-empty">אין דירוגי הרגשה בתקופה שנבחרה.</div>'
      : days.map(day => {
    const bars = selectedMoods.map(med => {
      const ratings = feedback.filter(item => item.time >= day.start && item.time < day.end && eventMedicines.get(item.eventId) === med.id);
      if (!ratings.length) return '<span class="mood-bar-empty"></span>';
      const average = ratings.reduce((sum, item) => sum + Number(item.rating), 0) / ratings.length;
      const label = `${formatDate(day.start, { day: 'numeric', month: 'long' })} · ${med.name}: ${average.toFixed(1)} מתוך 5`;
      return `<span class="mood-bar" style="height:${average / 5 * 100}%;background:${med.color}" title="${escapeHTML(label)}" aria-label="${escapeHTML(label)}"></span>`;
    }).join('');
    return `<div class="mood-day"><div class="mood-bars">${bars}</div><span class="chart-label">${escapeHTML(day.label)}</span></div>`;
  }).join('');
}

function render() {
  applyAppearance();
  renderHome();
  renderSettings();
  renderGroupSettings();
  renderStats();
  renderInventory();
}

function applyAppearance() {
  const mode = state.settings.appearance || 'system';
  const dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.accent = state.settings.accent || 'green';
  if (window.MerhavAndroid && typeof window.MerhavAndroid.setSystemBarsAppearance === 'function') {
    window.MerhavAndroid.setSystemBarsAppearance(dark);
  }
}

function showView(name) {
  document.querySelectorAll('.view').forEach(view => view.classList.toggle('active', view.id === `view-${name}`));
  document.querySelectorAll('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.view === (name === 'stats' ? 'history' : name)));
  if (name === 'stats') renderStats();
  if (name === 'settings') renderSettings();
  if (name === 'settings') renderGroupSettings();
  if (name === 'inventory') renderInventory();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderInventory() {
  const list = document.querySelector('#inventory-list');
  const active = state.medicines.filter(med => !med.archived);
  list.innerHTML = active.length ? active.map(med => {
    const inventory = Inventory.ensure(med);
    const home = Inventory.total(med, 'home');
    const bag = Inventory.total(med, 'bag');
    const unit = med.unit || 'unit';
    const unitName = QUANTITY_UNITS[unit] || QUANTITY_UNITS.unit;
    const packageBreakdown = inventory.home.packages > 0 && inventory.home.unitsPerPackage > 0
      ? ` · ${inventory.home.packages} ${inventory.home.packages === 1 ? 'חפיסה' : 'חפיסות'} × ${quantityText(inventory.home.unitsPerPackage, unit)} + ${quantityText(inventory.home.open, unit)} פתוחות`
      : '';
    const homeDetail = home === null ? 'לא מנוהל' : `${quantityText(home, unit)}${packageBreakdown}`;
    const bagDetail = bag === null ? 'לא מנוהל' : quantityText(bag, unit);
    const stockRow = (source, label, detail, units) => `<div class="stock-row"><span class="${Inventory.low(med, source) ? 'low' : ''}">${label}: ${escapeHTML(detail)}</span>${units == null ? '' : `<div class="stock-stepper" role="group" aria-label="${label} · ${escapeHTML(med.name)}">${[-1, 1].map(delta => `<button class="secondary-button" type="button" data-action="adjust-stock" data-id="${escapeHTML(med.id)}" data-stock-location="${source}" data-delta="${delta}" aria-label="${delta < 0 ? 'הפחתת' : 'הוספת'} ${escapeHTML(unitName.singular)} · ${label}" ${(delta < 0 ? units < 1 : units > 999999) ? 'disabled' : ''}><bdi>${delta < 0 ? '−1' : '+1'}</bdi></button>`).join('')}</div>`}</div>`;
    return `<article class="medicine-card" data-search="${escapeHTML(medicineSearchText(med))}"><div class="medicine-title">${escapeHTML(med.name)}</div><div class="inventory-values">${stockRow('home', 'בית', homeDetail, inventory.home.open)}${stockRow('bag', 'תיק', bagDetail, inventory.bag.quantity)}</div><div class="inventory-actions"><button class="secondary-button" type="button" data-action="edit-inventory" data-id="${escapeHTML(med.id)}">עדכון מלאי וספים</button><button class="secondary-button" type="button" data-action="transfer" data-id="${escapeHTML(med.id)}">העברה בין בית לתיק</button></div></article>`;
  }).join('') : `<div class="empty-state">לאחר הוספת תרופות אפשר לנהל כאן מלאי לבית ולתיק.</div>`;
  filterChoices(document.querySelector('#inventory-search'), '#inventory-list [data-search]');
}

function adjustStock(id, source, delta) {
  const med = state.medicines.find(item => item.id === id && !item.archived);
  if (!med || !['home', 'bag'].includes(source) || ![-1, 1].includes(delta)) return showToast('לא ניתן לעדכן את המלאי.');
  const stock = Inventory.ensure(med)[source];
  const key = source === 'home' ? 'open' : 'quantity';
  const previous = stock[key];
  const next = Inventory.round(Number(previous) + delta);
  if (previous == null || next < 0 || next > 1000000) return showToast('לא ניתן לבצע את התיקון בכמות הנוכחית.');
  stock[key] = next;
  if (save()) { renderHome(); renderInventory(); showToast('המלאי עודכן.'); }
  else stock[key] = previous;
}

function inventoryForm(med) {
  if (!med) return;
  const inventory = Inventory.ensure(med);
  const unit = QUANTITY_UNITS[med.unit] || QUANTITY_UNITS.unit;
  showModal(`מלאי · ${escapeHTML(med.name)}`, `<form id="inventory-form" class="form-grid">
    <strong>מלאי בבית</strong>
    <div class="field"><label for="home-packages">חפיסות סגורות</label><input id="home-packages" name="packages" type="number" min="0" max="100000" step="1" value="${escapeHTML(inventory.home.packages)}" required></div>
    <div class="field"><label for="home-size">כמות ${escapeHTML(unit.plural)} בכל חפיסה</label><input id="home-size" name="size" type="number" min="0" max="100000" step="0.001" value="${escapeHTML(inventory.home.unitsPerPackage)}" required></div>
    <div class="field"><label for="home-open">כמות ${escapeHTML(unit.plural)} פתוחות בבית</label><input id="home-open" name="open" type="number" min="0" max="1000000" step="0.001" value="${inventory.home.open ?? ''}" placeholder="ריק = מלאי בית לא מנוהל"><span class="form-hint">מלאי הבית מחושב כחפיסות סגורות כפול הכמות בחפיסה, ועוד הכמות הפתוחה. הספירה ביחידת המידה שנבחרה לתרופה.</span></div>
    <div class="field"><label for="home-threshold">התראה כשהמלאי בבית (ב${escapeHTML(unit.plural)}) שווה או קטן מ־</label><input id="home-threshold" name="homeThreshold" type="number" min="0" max="1000000" step="0.001" value="${escapeHTML(inventory.home.threshold)}" required></div>
    <strong>מלאי בתיק</strong>
    <div class="field"><label for="bag-stock">כמות ${escapeHTML(unit.plural)} בתיק</label><input id="bag-stock" name="bag" type="number" min="0" max="1000000" step="0.001" value="${inventory.bag.quantity ?? ''}" placeholder="ריק = מלאי תיק לא מנוהל"></div>
    <div class="field"><label for="bag-threshold">התראה כשהמלאי בתיק (ב${escapeHTML(unit.plural)}) שווה או קטן מ־</label><input id="bag-threshold" name="bagThreshold" type="number" min="0" max="1000000" step="0.001" value="${escapeHTML(inventory.bag.threshold)}" required></div>
    <div class="form-buttons"><button class="primary-button" type="submit">שמירה</button><button class="secondary-button" type="button" data-action="close-modal">ביטול</button></div>
  </form>`);
  document.querySelector('#inventory-form').addEventListener('submit', event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    if (Number(data.packages) > 0 && (Number(data.size) <= 0 || data.open === '')) return showToast('לחפיסות סגורות יש להגדיר כמות בחפיסה וכמות פתוחה (גם אם היא אפס).');
    med.inventory = {
      home: { packages: Number(data.packages), unitsPerPackage: Number(data.size), open: data.open === '' ? null : Number(data.open), threshold: Number(data.homeThreshold) },
      bag: { quantity: data.bag === '' ? null : Number(data.bag), threshold: Number(data.bagThreshold) }
    };
    if (save()) { closeModal(); render(); showToast('המלאי עודכן.'); }
  });
}

function transferForm(med) {
  if (!med) return;
  const unit = QUANTITY_UNITS[med.unit] || QUANTITY_UNITS.unit;
  showModal(`העברת מלאי · ${escapeHTML(med.name)}`, `<form id="transfer-form" class="form-grid">
    <div class="field"><label for="transfer-from">כיוון ההעברה</label><select id="transfer-from" name="from"><option value="home">מהבית לתיק</option><option value="bag">מהתיק לבית</option></select></div>
    <div class="field"><label for="transfer-amount">כמות (${escapeHTML(unit.plural)})</label><input id="transfer-amount" name="amount" type="number" min="0.001" max="1000000" step="0.001" required></div>
    <p class="form-hint">אם צריך, חפיסה סגורה בבית תיפתח אוטומטית.</p>
    <div class="form-buttons"><button class="primary-button" type="submit">העברה</button><button class="secondary-button" type="button" data-action="close-modal">ביטול</button></div>
  </form>`);
  document.querySelector('#transfer-form').addEventListener('submit', event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    transferStock(med, form.get('from'), Number(form.get('amount')));
  });
}

function transferStock(med, from, amount, partial = false) {
  const to = from === 'home' ? 'bag' : 'home';
  const available = Inventory.total(med, from);
  if (available === null || Inventory.total(med, to) === null) return showToast('יש להגדיר מלאי מנוהל בבית ובתיק לפני העברה.');
  if (available <= 0) return showToast(`אין מלאי זמין להעברה (${QUANTITY_UNITS[med.unit]?.plural || QUANTITY_UNITS.unit.plural}).`);
  if (amount > available && !partial) {
    pendingTransfer = { medId: med.id, from, amount };
    showModal('אין די מלאי להעברה', `<div class="form-grid"><div class="form-error">התבקשו ${escapeHTML(quantityText(amount, med.unit))}, אבל זמינות רק ${escapeHTML(quantityText(available, med.unit))}. הבחירה „עשה בכל זאת” תעביר רק את הכמות הקיימת.</div><div class="form-buttons"><button class="danger-button" type="button" data-action="force-transfer">עשה בכל זאת</button><button class="secondary-button" type="button" data-action="close-modal">ביטול</button></div></div>`);
    return;
  }
  const adjustment = Inventory.debit(med, from, amount);
  Inventory.credit(med, to, adjustment.amount);
  if (save()) { closeModal(); render(); showToast(`הועברו ${quantityText(adjustment.amount, med.unit)}.`); }
}

function medicationForm(medicine = null) {
  const categories = [...new Set(state.medicines.map(categoryName))];
  const category = medicine ? categoryName(medicine) : '';
  const unit = medicine?.unit || 'unit';
  const unitLabels = QUANTITY_UNITS[unit] || QUANTITY_UNITS.unit;
  const inPack = Boolean(medicine && state.packs.some(pack => pack.medIds.includes(medicine.id)));
  showModal(medicine ? 'עריכת תרופה' : 'תרופה חדשה', `<form id="medicine-form" class="form-grid">
    <div class="field"><label for="med-name">שם התרופה *</label><input id="med-name" name="name" required maxlength="70" value="${escapeHTML(medicine?.name || '')}" autocomplete="off"></div>
    <div class="field"><label for="med-dose">תיאור התרופה או המינון</label><input id="med-dose" name="dose" maxlength="60" placeholder="למשל: 10 מ״ג לכדור" value="${escapeHTML(medicine?.dose || '')}"></div>
    <div class="field"><label for="med-visibility">תצוגה במסך היום</label><select id="med-visibility" name="homeVisibility"><option value="">ברירת מחדל · תרופות בחבילות מוסתרות</option><option value="show"${medicine?.homeVisibility === 'show' ? ' selected' : ''}>הצגה ברשימה הראשית</option><option value="hide"${medicine?.homeVisibility === 'hide' ? ' selected' : ''}>הסתרה בקבוצה מתקפלת</option></select></div>
    <div class="field"><label for="med-unit">יחידת ספירה</label><select id="med-unit" name="unit">${Object.entries(QUANTITY_UNITS).map(([key, labels]) => `<option value="${key}"${key === unit ? ' selected' : ''}>${escapeHTML(labels.singular === labels.plural ? labels.singular : `${labels.singular} / ${labels.plural}`)}</option>`).join('')}</select><span class="form-hint">היחידה תופיע לצד הכמות ביומן ובמלאי.</span></div>
    <div class="field"><label id="med-quantity-label" for="med-quantity">כמות רגילה לנטילה (${escapeHTML(unitLabels.plural)})</label><input id="med-quantity" name="quantity" type="number" min="0.1" max="1000" step="0.1" value="${escapeHTML(medicine?.quantity ?? 1)}" required><span class="form-hint">בחבילה ניתן להגדיר כמות אחרת.</span></div>
    <div class="field"><label for="med-type">סוג מעקב</label><select id="med-type" name="type"><option value="regular" ${medicine?.type === 'regular' ? 'selected' : ''}>קבועה / חובה</option><option value="optional" ${medicine?.type === 'optional' || medicine?.type === 'timer' ? 'selected' : ''}>לפי הצורך (SOS)</option></select><span class="form-hint">קבועה נספרת במנות החובה היומיות; SOS נלקחת לפי הצורך. טיימר הוא אפשרות נפרדת.</span></div>
    <label class="pack-choice"><input type="checkbox" name="timerEnabled" ${medicine?.timerEnabled || medicine?.type === 'timer' ? 'checked' : ''}> להציג טיימר לאחר נטילה</label>
    <div class="field"><label for="med-timer-hours">משך התראת טיימר לתרופה (שעות)</label><input id="med-timer-hours" name="timerHours" type="number" min="0.5" max="168" step="0.5" value="${escapeHTML(medicine?.timerHours ?? '')}" placeholder="ריק = ברירת המחדל בהגדרות"><span class="form-hint">רלוונטי כשהטיימר מופעל; התצוגה ביומן נמשכת עד 24 שעות.</span></div>
    <div class="field"><label for="med-category">קטגוריה *</label><select id="med-category" name="categoryChoice" required><option value="" ${category ? '' : 'selected'} disabled>בחירת קטגוריה</option>${categories.map((item, index) => `<option value="existing:${index}" ${item === category ? 'selected' : ''}>${escapeHTML(item)}</option>`).join('')}<option value="new">＋ קטגוריה נוספת</option></select><span class="form-hint">כללים באותה קטגוריה משותפים לכל התרופות בה.</span></div>
    <div class="field" id="new-category-field" hidden><label for="med-new-category">שם הקטגוריה החדשה *</label><input id="med-new-category" name="newCategory" maxlength="50" placeholder="למשל: משככי כאבים" disabled></div>
    <div class="field"><label for="med-block-hours">זמן חסימת הקטגוריה אחרי נטילת התרופה (שעות)</label><input id="med-block-hours" name="blockHours" type="number" min="0" max="168" step="0.5" value="${escapeHTML(medicine?.blockHours ?? '')}" placeholder="ריק = ברירת המחדל של הקטגוריה"><span class="form-hint">0 = ללא חסימה מתרופה זו. שינוי ההגדרה משפיע גם על נטילות קודמות.</span></div>
    <p class="form-hint">ברירת המחדל לחסימה והמכסה היומית מוגדרות בהגדרות תרופות.</p>
    ${inPack ? `<label id="med-pack-reminder" class="pack-choice"><input type="checkbox" name="remindInPack"${medicine?.remindInPack ? ' checked' : ''}> תזכורת נפרדת גם כשהתרופה בחבילה</label>` : ''}
    <div class="field"><label for="med-reminder">שעת תזכורת יומית לתרופה</label><input id="med-reminder" name="reminderTime" type="time" value="${escapeHTML(medicine?.reminderTime || '')}"><span class="form-hint">ב-Android התזכורת מתוזמנת גם כשהאפליקציה סגורה, בכפוף להרשאות.</span></div>
    <label class="pack-choice"><input type="checkbox" name="feedbackEnabled" ${medicine?.feedbackEnabled ? 'checked' : ''}> לשאול על ההרגשה 45 דקות לאחר נטילה</label>
    ${medicine ? '<p class="form-hint">מלאי הבית והתיק מוגדרים במסך „מלאי”.</p>' : `<details><summary>מלאי התחלתי (לא חובה)</summary><div class="form-grid"><div class="field"><label id="initial-home-label" for="initial-home">כמות בבית (${escapeHTML(unitLabels.plural)})</label><input id="initial-home" name="initialHome" type="number" min="0" max="1000000" step="0.001" placeholder="ריק = לא מנוהל"></div><div class="field"><label id="initial-bag-label" for="initial-bag">כמות בתיק (${escapeHTML(unitLabels.plural)})</label><input id="initial-bag" name="initialBag" type="number" min="0" max="1000000" step="0.001" placeholder="ריק = לא מנוהל"></div></div></details>`}
    ${medicine ? `<div class="settings-actions"><button class="secondary-button" type="button" data-action="archive-med" data-id="${escapeHTML(medicine.id)}">העברה לארכיון</button><button class="small-button danger" type="button" data-action="delete-med" data-id="${escapeHTML(medicine.id)}">מחיקת התרופה</button></div>` : ''}
    <div class="form-buttons"><button class="primary-button" type="submit">שמירה</button><button class="secondary-button" type="button" data-action="close-modal">ביטול</button></div>
  </form>`);
  const form = document.querySelector('#medicine-form');
  const type = form.elements.namedItem('type');
  const unitSelect = form.elements.namedItem('unit');
  const timer = form.elements.namedItem('timerEnabled');
  const packReminder = form.elements.namedItem('remindInPack');
  function updateUnitLabels() {
    const labels = QUANTITY_UNITS[unitSelect.value] || QUANTITY_UNITS.unit;
    document.querySelector('#med-quantity-label').textContent = `כמות רגילה לנטילה (${labels.plural})`;
    const homeLabel = document.querySelector('#initial-home-label');
    const bagLabel = document.querySelector('#initial-bag-label');
    if (homeLabel) homeLabel.textContent = `כמות בבית (${labels.plural})`;
    if (bagLabel) bagLabel.textContent = `כמות בתיק (${labels.plural})`;
  }
  function updateRelevantFields() {
    const regular = type.value === 'regular';
    if (packReminder) {
      packReminder.closest('label').hidden = !regular;
      packReminder.disabled = !regular;
    }
    for (const [name, visible] of [['timerHours', timer.checked], ['reminderTime', regular && (!inPack || packReminder.checked)]]) {
      const field = form.elements.namedItem(name);
      field.closest('.field').hidden = !visible;
      field.disabled = !visible;
    }
  }
  for (const control of [type, timer, packReminder]) control?.addEventListener('change', updateRelevantFields);
  unitSelect.addEventListener('change', updateUnitLabels);
  updateUnitLabels();
  updateRelevantFields();
  form.addEventListener('submit', event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    const newCategory = (data.categoryChoice === 'new' ? data.newCategory : categories[Number(data.categoryChoice.slice(9))]).trim();
    if (!newCategory) {
      const input = document.querySelector('#med-new-category');
      input.setCustomValidity('יש להזין שם לקטגוריה.');
      input.reportValidity();
      return;
    }
    const oldCategory = medicine ? categoryName(medicine) : null;
    if (oldCategory && oldCategory !== newCategory && state.medicines.some(item => item.id !== medicine.id && categoryName(item) === oldCategory)) {
      const remaining = state.medicines.find(item => item.id !== medicine.id && categoryName(item) === oldCategory);
      state.categoryRules[oldCategory] = { ...ruleFor(remaining) };
    }
    const matchingMedicine = state.medicines.find(item => categoryName(item) === newCategory);
    const rule = state.categoryRules[newCategory] || (matchingMedicine ? ruleFor(matchingMedicine) : { minHours: 0, maxPerDay: 0 });
    state.categoryRules[newCategory] = { ...rule };
    const result = {
      id: medicine?.id || crypto.randomUUID(), name: data.name.trim(), dose: data.dose.trim(),
      type: data.type, timerEnabled: data.timerEnabled === 'on', category: newCategory, minHours: Number(rule.minHours) || 0,
      maxPerDay: Number(rule.maxPerDay) || 0, quantity: Number(data.quantity) || 1,
      unit: QUANTITY_UNITS[data.unit] ? data.unit : 'unit',
      homeVisibility: data.homeVisibility,
      remindInPack: inPack && data.type === 'regular' ? data.remindInPack === 'on' : medicine?.remindInPack === true,
      reminderTime: data.reminderTime ?? medicine?.reminderTime ?? '', feedbackEnabled: data.feedbackEnabled === 'on',
      blockHours: data.blockHours === '' ? null : Number(data.blockHours),
      timerHours: data.timerHours === undefined ? (medicine?.timerHours ?? null) : data.timerHours === '' ? null : Number(data.timerHours),
      inventory: medicine ? Inventory.ensure(medicine) : undefined,
      stock: medicine?.stock, threshold: medicine?.threshold
    };
    Inventory.ensure(result);
    if (!medicine) {
      result.inventory.home.open = data.initialHome === '' ? null : Number(data.initialHome);
      result.inventory.bag.quantity = data.initialBag === '' ? null : Number(data.initialBag);
    }
    if (medicine) state.medicines = state.medicines.map(item => item.id === medicine.id ? result : item);
    else state.medicines.push(result);
    if (save()) {
      closeModal();
      render();
      showToast(medicine ? 'התרופה עודכנה.' : 'התרופה נוספה.');
    }
  });
  const categorySelect = document.querySelector('#med-category');
  const newCategoryInput = document.querySelector('#med-new-category');
  categorySelect.addEventListener('change', () => {
    const isNew = categorySelect.value === 'new';
    document.querySelector('#new-category-field').hidden = !isNew;
    newCategoryInput.disabled = !isNew;
    newCategoryInput.required = isNew;
    newCategoryInput.setCustomValidity('');
    if (isNew) newCategoryInput.focus();
  });
  newCategoryInput.addEventListener('input', () => newCategoryInput.setCustomValidity(''));
}

const DAY_NAMES = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];

function alarmClockChecked(alarm = null) {
  return !alarm || alarm.alarmClock !== false ? 'checked' : '';
}

function alarmForm(alarm = null, forPackId = '') {
  if (!state.packs.length) return showToast('יש ליצור חבילה לפני הוספת שעון.');
  const days = alarm?.days || [0, 1, 2, 3, 4, 5, 6];
  const sound = alarm?.sound || 'inherit';
  showModal(alarm ? 'עריכת שעון' : 'שעון לחבילה', `<form id="alarm-form" class="form-grid">
    <div class="field"><label for="alarm-pack">חבילה</label><select id="alarm-pack" name="packId">${state.packs.map(pack => `<option value="${escapeHTML(pack.id)}" ${(alarm?.packId || forPackId) === pack.id ? 'selected' : ''}>${escapeHTML(pack.name)}</option>`).join('')}</select></div>
    <div class="field"><label for="alarm-time">שעה</label><input id="alarm-time" name="time" type="time" required value="${escapeHTML(alarm?.time || '08:00')}"></div>
    <div class="field"><label>ימים</label><div class="alarm-days">${DAY_NAMES.map((day, index) => `<label><input type="checkbox" name="days" value="${index}" ${days.includes(index) ? 'checked' : ''}> ${day}</label>`).join('')}</div></div>
    <label class="pack-choice"><input type="checkbox" name="notificationEnabled" ${alarm?.notificationEnabled !== false ? 'checked' : ''}> התראה רגילה</label>
    <label class="pack-choice"><input type="checkbox" name="alarmClock" ${alarmClockChecked(alarm)}> שעון מעורר במסך מלא</label>
    <span class="form-hint">המסך המלא מופיע כשהמכשיר נעול, ודורש הרשאת מסך מלא ב־Android 14 ומעלה.</span>
    <input id="alarm-sound-value" name="sound" type="hidden" value="${escapeHTML(sound)}">
    <div class="field alarm-specific-sound"><strong>צליל להתראה הזו</strong><div class="alarm-sound-panel"><div class="alarm-sound-summary"><span class="alarm-sound-icon" aria-hidden="true">♫</span><div><strong>צליל נבחר</strong><span id="alarm-specific-sound-label">${escapeHTML(alarmSoundLabel(sound))}</span></div></div><div class="settings-actions alarm-sound-actions"><button class="primary-button compact" type="button" data-action="pick-alarm-sound" ${nativeApp ? '' : 'disabled'}>בחירת צליל</button><button class="secondary-button" type="button" data-action="reset-alarm-sound" ${nativeApp ? '' : 'disabled'}>צליל כללי</button></div></div>${nativeApp ? '' : '<span class="form-hint">בחירת צליל זמינה בגרסת Android.</span>'}</div>
    <div class="form-buttons"><button class="primary-button" type="submit">שמירה</button><button class="secondary-button" type="button" data-action="close-modal">ביטול</button></div>
  </form>`);
  document.querySelector('#alarm-form').addEventListener('submit', event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const selected = form.getAll('days').map(Number);
    if (!selected.length) return showToast('יש לבחור לפחות יום אחד.');
    const result = { id: alarm?.id || crypto.randomUUID(), packId: form.get('packId'), time: form.get('time'), days: selected, enabled: alarm?.enabled ?? true, notificationEnabled: form.has('notificationEnabled'), alarmClock: form.has('alarmClock'), sound: form.get('sound') === 'inherit' ? '' : form.get('sound') };
    if (alarm) state.alarms = state.alarms.map(item => item.id === alarm.id ? result : item);
    else state.alarms.push(result);
    if (save()) { closeModal(); render(); packForm(state.packs.find(item => item.id === result.packId)); showToast('השעון נשמר.'); }
  });
}

function packForm(pack = null) {
  const active = state.medicines.filter(med => !med.archived);
  if (!active.length && !pack) {
    showToast('יש להוסיף תרופות לפני יצירת חבילה.');
    return;
  }
  const schedules = pack ? state.alarms.filter(alarm => alarm.packId === pack.id) : [];
  const scheduleFields = pack
    ? `<div class="field"><strong>שעות והתראות</strong>${schedules.map(alarm => `<div class="alarm-setting"><span>${escapeHTML(alarm.time)} · ${alarm.enabled ? 'פעיל' : 'כבוי'} · ${alarm.days.map(day => DAY_NAMES[day]).join(' ')} · ${alarm.alarmClock !== false ? 'מסך מלא' : 'התראה רגילה'}</span><div class="settings-actions"><button class="secondary-button" type="button" data-action="toggle-alarm" data-id="${escapeHTML(alarm.id)}">${alarm.enabled ? 'כיבוי' : 'הפעלה'}</button><button class="secondary-button" type="button" data-action="edit-alarm" data-id="${escapeHTML(alarm.id)}">עריכה</button><button class="small-button danger" type="button" data-action="delete-alarm" data-id="${escapeHTML(alarm.id)}">מחיקה</button></div></div>`).join('') || '<span class="form-hint">אין שעונים לחבילה; לא תישלח עבורה תזכורת.</span>'}<button class="secondary-button" type="button" data-action="add-pack-alarm" data-id="${escapeHTML(pack.id)}">＋ שעת נטילה נוספת</button><span class="form-hint">לפני עריכת השעות יש לשמור שינויים בשם או בתרופות.</span></div>`
    : `<div class="field"><label for="pack-time">שעת נטילה *</label><input id="pack-time" name="time" type="time" required value="08:00"></div><div class="field"><label>ימי נטילה</label><div class="alarm-days">${DAY_NAMES.map((day, index) => `<label><input type="checkbox" name="days" value="${index}" checked> ${day}</label>`).join('')}</div></div><label class="pack-choice"><input type="checkbox" name="notificationEnabled" checked> התראה רגילה</label><label class="pack-choice"><input type="checkbox" name="alarmClock" ${alarmClockChecked()}> שעון מעורר במסך מלא</label><span class="form-hint">המסך המלא מופיע כשהמכשיר נעול, ודורש הרשאת מסך מלא ב־Android 14 ומעלה.</span>`;
  showModal(pack ? 'הגדרות חבילה' : 'חבילת נטילה חדשה', `<form id="pack-form" class="form-grid"><div class="field"><label for="pack-name">שם החבילה *</label><input id="pack-name" name="name" required maxlength="50" placeholder="למשל: תרופות בוקר" value="${escapeHTML(pack?.name || '')}"></div><div class="field"><label for="pack-search">בחירת תרופות</label><input id="pack-search" type="search" placeholder="חיפוש לפי שם, מינון או קטגוריה"><span class="form-hint">שדה כמות ריק משתמש בכמות הרגילה המעודכנת של התרופה.</span>${active.map((med, index) => `<div class="pack-medicine" data-search="${escapeHTML(medicineSearchText(med))}"><label class="pack-choice"><input type="checkbox" name="medIds" value="${escapeHTML(med.id)}" data-quantity-index="${index}" ${pack?.medIds.includes(med.id) ? 'checked' : ''}> ${escapeHTML(med.name)} · כמות רגילה: ${escapeHTML(Number(med.quantity) || 1)}</label><div class="field"><label for="pack-quantity-${index}">כמות בחבילה עבור ${escapeHTML(med.name)}</label><input id="pack-quantity-${index}" name="quantity:${escapeHTML(med.id)}" type="number" min="0.1" max="1000" step="0.1" placeholder="כמות רגילה" value="${escapeHTML(pack?.quantities?.[med.id] ?? '')}" ${pack?.medIds.includes(med.id) ? '' : 'disabled'}></div></div>`).join('')}</div>${scheduleFields}${pack ? `<button class="small-button danger" type="button" data-action="delete-pack" data-id="${escapeHTML(pack.id)}">מחיקת החבילה</button>` : ''}<div class="form-buttons"><button class="primary-button" type="submit">שמירת חבילה</button><button class="secondary-button" type="button" data-action="close-modal">ביטול</button></div></form>`);
  const packFormElement = document.querySelector('#pack-form');
  packFormElement.dataset.initial = JSON.stringify([...new FormData(packFormElement).entries()]);
  document.querySelectorAll('#pack-form input[name="medIds"]').forEach(input => {
    input.addEventListener('change', () => {
      document.querySelector(`#pack-quantity-${input.dataset.quantityIndex}`).disabled = !input.checked;
      filterChoices(document.querySelector('#pack-search'), '#pack-form .pack-medicine', true);
    });
  });
  document.querySelector('#pack-form').addEventListener('submit', event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const medIds = form.getAll('medIds');
    if (!medIds.length) return showToast('יש לבחור לפחות תרופה אחת.');
    const name = form.get('name').trim();
    if (!name) return showToast('יש להזין שם לחבילה.');
    const days = form.getAll('days').map(Number);
    if (!pack && !days.length) return showToast('יש לבחור לפחות יום אחד.');
    const id = pack?.id || crypto.randomUUID();
    const quantities = Object.fromEntries(medIds.map(medId => [medId, form.get(`quantity:${medId}`)]).filter(([, value]) => value !== '').map(([medId, value]) => [medId, Number(value)]));
    if (pack) state.packs = state.packs.map(item => item.id === id ? { ...item, name, medIds, quantities } : item);
    else state.packs.push({ id, name, medIds, quantities });
    for (const medId of medIds) { delete state.snoozes[medId]; delete state.nativeSnoozes[`med:${medId}`]; }
    if (!pack) state.alarms.push({ id: crypto.randomUUID(), packId: id, time: form.get('time'), days, enabled: true, notificationEnabled: form.has('notificationEnabled'), alarmClock: form.has('alarmClock') });
    if (save()) { closeModal(); render(); showToast('החבילה נשמרה.'); }
  });
}

function recordIntakes(medicines, packName = '', allowOverride = false, alarmId = '', packId = '', source = currentSource) {
  if (!medicines.length) { showToast('אין תרופות בחבילה.'); return; }
  if (medicines.some(med => med.archived)) { showToast('לא ניתן לרשום נטילה של תרופה בארכיון.'); return; }
  const pack = packId ? state.packs.find(item => item.id === packId) : null;
  if (packId && !pack) { showToast('החבילה אינה זמינה.'); return; }
  if (alarmId && !state.alarms.some(item => item.id === alarmId && item.packId === packId)) {
    showToast('משבצת הנטילה אינה זמינה.');
    return;
  }
  if (packId && !alarmId) {
    const nowDate = new Date();
    const availableAlarm = nextAvailablePackAlarm(packId, nowDate);
    if (availableAlarm) alarmId = availableAlarm.id;
    else if (alarmsForPackOnDay(packId, nowDate.getDay()).length) {
      showToast('כל משבצות הנטילה של החבילה כבר נרשמו היום.');
      return;
    }
  }
  const intakeAlarm = alarmId ? state.alarms.find(item => item.id === alarmId && item.packId === packId) : null;
  if (packId && packTakenToday(packId, alarmId)) {
    showToast(alarmId ? 'משבצת הנטילה כבר נרשמה היום.' : 'החבילה כבר נלקחה היום. אפשר לרשום תרופה בנפרד.');
    return;
  }
  const quantities = new Map(medicines.map(med => [med.id, intakeQuantity(med, pack)]));
  if ([...quantities.values()].some(quantity => quantity === null)) { showToast('כמות התרופה בחבילה אינה תקינה. יש לעדכן את הגדרות החבילה.'); return; }
  const now = Date.now();
  const blocked = medicines.map(med => ({ med, status: medicationStatus(med) })).filter(item => !item.status.allowed);
  for (const med of medicines) {
    if (packId && !alarmId && todayEvents().some(event => event.medId === med.id)) blocked.push({ med, status: { reason: 'כבר נרשמה לתרופה נטילה היום. נטילת החבילה תוסיף מנה נוספת.' } });
    const available = Inventory.total(med, source);
    const requested = quantities.get(med.id);
    if (available !== null && available < requested) blocked.push({ med, status: { reason: `ב${source === 'home' ? 'בית' : 'תיק'} זמינות ${quantityText(available, med.unit)} בלבד מתוך ${quantityText(requested, med.unit)}. רישום בכל זאת יגרע רק את המלאי הקיים.` } });
    else if (available === null && Inventory.total(med, source === 'home' ? 'bag' : 'home') !== null) blocked.push({ med, status: { reason: `מלאי ה${source === 'home' ? 'בית' : 'תיק'} לא מנוהל. רישום בכל זאת לא יפחית ממנו כמות.` } });
  }
  const grouped = medicines.reduce((groups, med) => {
    const category = categoryName(med);
    groups[category] = [...(groups[category] || []), med];
    return groups;
  }, {});
  for (const [category, group] of Object.entries(grouped)) {
    if (group.length < 2) continue;
    const rule = state.categoryRules[category] || ruleFor(group[0]);
    const dailyCount = categoryEvents(category, startOfDay()).length;
    if (group.some(med => blockHours(med, rule) > 0)) {
      blocked.push({ med: group[0], status: { reason: `בחבילה יש כמה תרופות מקטגוריית „${category}”, ולפחות אחת מהן חוסמת את הקטגוריה לאחר נטילתה.` } });
    } else if (Number(rule.maxPerDay) > 0 && dailyCount + group.length > Number(rule.maxPerDay)) {
      blocked.push({ med: group[0], status: { reason: `החבילה תחרוג מהמכסה היומית לקטגוריה „${category}” (${dailyCount + group.length}/${rule.maxPerDay}).` } });
    }
  }
  if (blocked.length && !allowOverride) {
    pendingOverride = { medIds: medicines.map(med => med.id), packName, alarmId, packId, source };
    showModal('בדיקת בטיחות', `<div class="form-grid"><div class="form-error">${blocked.map(item => escapeHTML(`${item.med.name}: ${item.status.reason}`)).join('<br>')}</div><p class="subtle">הפעולה חורגת מהמגבלות שהוגדרו. האפליקציה אינה יכולה לקבוע אם חריגה בטוחה — יש להמשיך רק אם כך הונחית על ידי גורם רפואי.</p><div class="form-buttons"><button class="danger-button" type="button" data-action="force-take">עשה בכל זאת</button><button class="secondary-button" type="button" data-action="close-modal">ביטול</button></div></div>`);
    return;
  }
  const wasOverride = blocked.length > 0;
  const groupId = crypto.randomUUID();
  for (const med of medicines) {
    const quantity = quantities.get(med.id);
    const adjustment = Inventory.debit(med, source, quantity);
    state.events.push({
      id: crypto.randomUUID(), groupId, medId: med.id, medName: med.name,
      dose: med.dose || 'מינון לא צוין', quantity, unit: med.unit || 'unit', time: now,
      medType: med.type, category: categoryName(med),
      stockChange: adjustment.tracked ? { source, amount: adjustment.amount, shortfall: adjustment.shortfall } : null,
      packName: packName || '', packId, alarmId: alarmId || null, alarmTime: intakeAlarm?.time || '',
      feedbackDue: med.feedbackEnabled === true ? now + 45 * 60000 : null,
      override: wasOverride, timer: med.timerEnabled === true || med.type === 'timer', timerHours: med.timerHours ?? null
    });
  }
  if (packId) state.packIntakes.push({
    packId, packName, groupId, time: now, medIds: medicines.map(med => med.id),
    ...(alarmId ? { alarmId, alarmTime: intakeAlarm?.time || '' } : {})
  });
  if (packId) state.skips = state.skips.filter(item => !(item.packId === packId
    && item.date === localDate() && matchesPackSlot(item, alarmId)));
  for (const med of medicines) delete state.nativeSnoozes[`med:${med.id}`];
  if (alarmId) delete state.nativeSnoozes[`pack:${alarmId}`];
  if (alarmId) { delete state.snoozes[`pack:${alarmId}`]; }
  if (save()) {
    closeModal();
    render();
    checkReminders();
    showToast(`הנטילה${medicines.length > 1 ? 'ות' : ''} נרשמה.`, groupId);
  }
}

function undoGroup(groupId) {
  const events = state.events.filter(event => event.groupId === groupId && event.time <= Date.now());
  if (!events.length) return showToast('הנטילה כבר אינה זמינה לביטול.');
  const unrestorable = events.some(event => {
    const med = state.medicines.find(item => item.id === event.medId);
    return event.stockChange?.amount > 0 && (!med || Inventory.total(med, event.stockChange.source) === null);
  });
  if (unrestorable && !confirm('חלק מהמלאי כבר לא מנוהל ולא ניתן לשחזרו אוטומטית. לבטל בכל זאת?')) return;
  const original = state;
  const snapshot = structuredClone(state);
  for (const event of events) {
    const med = state.medicines.find(item => item.id === event.medId);
    if (med && event.stockChange) Inventory.credit(med, event.stockChange.source, event.stockChange.amount);
  }
  const ids = new Set(events.map(event => event.id));
  state.events = state.events.filter(event => !ids.has(event.id));
  state.feedback = state.feedback.filter(item => !ids.has(item.eventId));
  if (save()) { render(); showToast(unrestorable ? 'הנטילה בוטלה; יש לבדוק מלאי ידנית.' : 'הנטילה בוטלה והמלאי שוחזר.'); }
  else if (state === original) { state = snapshot; render(); }
}

function undoEvent(id) {
  const event = todayEvents().find(item => item.id === id && item.time <= Date.now());
  if (!event) return;
  const med = state.medicines.find(item => item.id === event.medId);
  const unrestorable = event.stockChange?.amount > 0 && (!med || Inventory.total(med, event.stockChange.source) === null);
  if (unrestorable && !confirm('המלאי כבר לא מנוהל, ולכן לא ניתן לשחזר אותו אוטומטית. לבטל את הנטילה בכל זאת?')) return;
  if (med && event.stockChange) Inventory.credit(med, event.stockChange.source, event.stockChange.amount);
  else if (med && event.stockBefore !== null && event.stockBefore !== undefined) {
    const home = Inventory.ensure(med).home;
    if (home.open !== null) home.open = Inventory.round(home.open + Math.max(0, event.stockBefore - (Number(med.stock) || 0)));
    med.stock = event.stockBefore;
  }
  state.events = state.events.filter(item => item.id !== id);
  state.feedback = state.feedback.filter(item => item.eventId !== id);
  if (save()) { render(); showToast(unrestorable ? 'הנטילה בוטלה; יש לבדוק את המלאי ידנית.' : 'נטילת התרופה בוטלה והמלאי שוחזר.'); }
}

function deleteMedicine(id) {
  const med = state.medicines.find(item => item.id === id);
  if (!med || !confirm(`למחוק את ${med.name}? הגדרות התרופה והמלאי יימחקו, אך היסטוריית הנטילות תישמר ביומן.`)) return;
  for (const event of state.events.filter(item => item.medId === id)) {
    event.deletedMedSafetyCategory = categoryName(med);
    event.deletedMedBlockHours = med.blockHours ?? null;
  }
  state.medicines = state.medicines.filter(item => item.id !== id);
  removeMedicineFromPacks(id);
  if (save()) { closeModal(); render(); showToast('התרופה נמחקה.'); }
}

function removeMedicineFromPacks(id) {
  state.packs = state.packs.map(pack => {
    const quantities = { ...pack.quantities };
    delete quantities[id];
    return { ...pack, medIds: pack.medIds.filter(medId => medId !== id), quantities };
  });
  delete state.snoozes[id];
  delete state.nativeSnoozes[`med:${id}`];
  for (const alarm of state.alarms) {
    const pack = state.packs.find(item => item.id === alarm.packId);
    if (pack && !pack.medIds.length) {
      delete state.snoozes[`pack:${alarm.id}`];
      delete state.nativeSnoozes[`pack:${alarm.id}`];
    }
  }
}

function archiveMedicine(id) {
  const med = state.medicines.find(item => item.id === id && !item.archived);
  if (!med || !confirm(`להעביר את ${med.name} לארכיון? התרופה תוסר מהחבילות והתזכורות יופסקו. שחזור לא יחזיר אותה לחבילות.`)) return;
  med.archived = true;
  removeMedicineFromPacks(id);
  if (save()) { closeModal(); render(); showToast('התרופה הועברה לארכיון.'); }
}

function restoreMedicine(id) {
  const med = state.medicines.find(item => item.id === id && item.archived);
  if (!med) return;
  med.archived = false;
  if (save()) { render(); showToast('התרופה שוחזרה; יש להוסיף אותה מחדש לחבילות לפי הצורך.'); }
}

function deletePack(id) {
  const pack = state.packs.find(item => item.id === id);
  if (!pack || !confirm(`למחוק את החבילה ${pack.name} ואת השעונים שלה? התרופות וההיסטוריה יישמרו, ותזכורות עצמאיות שהוגדרו לתרופות עשויות להתחדש.`)) return;
  for (const alarm of state.alarms.filter(item => item.packId === id)) {
    delete state.snoozes[`pack:${alarm.id}`];
    delete state.nativeSnoozes[`pack:${alarm.id}`];
  }
  state.alarms = state.alarms.filter(item => item.packId !== id);
  state.packs = state.packs.filter(item => item.id !== id);
  syncPackSchedules();
  if (save()) { closeModal(); render(); showToast('החבילה נמחקה.'); }
}

function addFeedback(eventId, rating) {
  const event = state.events.find(item => item.id === eventId);
  if (!feedbackEligible(event)) {
    showToast('אפשר לבקש משוב רק על הנטילה האחרונה, ועד 12 שעות אחריה.');
    return;
  }
  const feedback = { id: crypto.randomUUID(), eventId, rating: Number(rating), time: Date.now(), note: '' };
  state.feedback.push(feedback);
  if (save()) {
    feedbackNoteId = feedback.id;
    render();
    const prompt = document.querySelector('#feedback-prompt');
    prompt.hidden = false;
    prompt.innerHTML = `<form id="quick-feedback-note" class="quick-note"><div class="field"><label for="quick-note">הערה קצרה? (לא חובה)</label><input id="quick-note" maxlength="240" autocomplete="off"></div><button type="submit" class="secondary-button">שמירה</button></form>`;
    clearTimeout(feedbackNoteTimer);
    feedbackNoteTimer = setTimeout(() => { feedbackNoteId = null; renderFeedbackPrompt(); }, 4000);
  }
}

function promptFeedback(eventId) {
  const event = state.events.find(item => item.id === eventId);
  if (!event) return;
  if (!feedbackEligible(event)) {
    showToast('אפשר לבקש משוב רק על הנטילה האחרונה, ועד 12 שעות אחריה.');
    return;
  }
  const question = state.settings.gender === 'feminine' ? 'איך את מרגישה עכשיו?' : state.settings.gender === 'masculine' ? 'איך אתה מרגיש עכשיו?' : 'איך ההרגשה עכשיו?';
  showModal(question, `<form id="feedback-form" class="form-grid"><p class="subtle">${escapeHTML(event.medName)} · ${escapeHTML(event.dose)}</p><div class="mood-buttons">${MOODS.map((mood, index) => `<button class="mood-button" type="button" data-action="rate-modal" data-id="${escapeHTML(event.id)}" data-rating="${index + 1}" aria-label="דירוג ${index + 1} מתוך 5">${mood}</button>`).join('')}</div><div class="field"><label for="feedback-note">הערה קצרה (לא חובה)</label><textarea id="feedback-note" maxlength="240" placeholder="איך ההשפעה?"></textarea></div><button class="secondary-button" type="button" data-action="close-modal">אחר כך</button></form>`);
  document.querySelectorAll('[data-action="rate-modal"]').forEach(button => button.addEventListener('click', () => {
    state.feedback.push({ id: crypto.randomUUID(), eventId, rating: Number(button.dataset.rating), note: document.querySelector('#feedback-note').value.trim(), time: Date.now() });
    if (save()) { closeModal(); render(); showToast('הדירוג נשמר.'); }
  }));
}

function snooze(medId) {
  const minutes = Number(state.settings.snoozeMinutes) || 15;
  if (nativeApp) state.nativeSnoozes[`med:${medId}`] = Date.now() + minutes * 60000;
  else state.snoozes[medId] = Date.now() + minutes * 60000;
  if (save()) { closeModal(); showToast(`התזכורת נדחתה ב־${minutes} דקות${nativeApp ? '' : ', כל עוד האפליקציה פתוחה'}.`); }
}

async function enableNotifications() {
  if (!('Notification' in window)) {
    showToast('הדפדפן הזה לא תומך בהתראות.');
    return;
  }
  const permission = await Notification.requestPermission();
  state.settings.reminders = permission === 'granted';
  save();
  renderSettings();
  showToast(permission === 'granted' ? 'ההתראות הופעלו.' : 'ההתראות לא אושרו בדפדפן.');
}

function checkReminders() {
  if (nativeApp) { renderFeedbackPrompt(); return; }
  const now = Date.now();
  for (const event of state.events) {
    if (event.feedbackDue && feedbackEligible(event, now) && state.medicines.some(med => med.id === event.medId && !med.archived && med.feedbackEnabled === true) && !event.feedbackNotified && now >= event.feedbackDue && !state.feedback.some(item => item.eventId === event.id)) {
      event.feedbackNotified = true;
      if (state.settings.reminders && 'Notification' in window && Notification.permission === 'granted') {
        const question = state.settings.gender === 'feminine' ? 'איך את מרגישה עכשיו?' : state.settings.gender === 'masculine' ? 'איך אתה מרגיש עכשיו?' : 'איך ההרגשה עכשיו?';
        new Notification(question, { body: `אפשר לדרג את ההשפעה של ${event.medName}` });
      }
    }
  }
  for (const alarm of state.alarms) {
    const pack = state.packs.find(item => item.id === alarm.packId);
    if (!pack || !pack.medIds.length || !alarm.enabled || packTakenToday(pack.id, alarm.id)
        || (alarm.notificationEnabled === false && alarm.alarmClock === false)) continue;
    const snoozeKey = `pack:${alarm.id}`;
    const snoozeUntil = state.snoozes[snoozeKey] || 0;
    const nowDate = new Date();
    const [hour, minute] = (alarm.time || '').split(':').map(Number);
    const scheduled = new Date();
    scheduled.setHours(hour, minute, 0, 0);
    const due = snoozeUntil && snoozeUntil <= now;
    const onTime = !snoozeUntil && alarm.days.includes(nowDate.getDay()) && now >= scheduled.getTime() && now < scheduled.getTime() + 60000;
    if (due || onTime) {
      state.snoozes[snoozeKey] = now + 60 * 60000;
      if (!modal.open) showModal('תזכורת לחבילה', `<div class="form-grid"><p><strong>${escapeHTML(pack.name)}</strong></p><div class="form-buttons"><button class="primary-button" type="button" data-action="take-alarm" data-id="${escapeHTML(alarm.id)}">לקחתי</button><button class="secondary-button" type="button" data-action="snooze-alarm" data-id="${escapeHTML(alarm.id)}">תזכורת בעוד ${Number(state.settings.snoozeMinutes) || 15} דקות</button></div></div>`);
      if (state.settings.reminders && 'Notification' in window && Notification.permission === 'granted') new Notification('תזכורת לחבילה', { body: pack.name });
    }
  }
  for (const med of state.medicines) {
    if (med.archived || med.type !== 'regular') continue;
    if (!med.remindInPack && state.packs.some(pack => pack.medIds.includes(med.id))) continue;
    if (!med.reminderTime) continue;
    const taken = state.events.some(event => event.medId === med.id && event.time >= startOfDay() && event.time <= now);
    const snoozeUntil = state.snoozes[med.id] || 0;
    const due = snoozeUntil && snoozeUntil <= now;
    if (due) {
      delete state.snoozes[med.id];
      if (!taken) remind(med);
      continue;
    }
    if (snoozeUntil > now) continue;
    const [hour, minute] = med.reminderTime.split(':').map(Number);
    const scheduled = new Date();
    scheduled.setHours(hour, minute, 0, 0);
    if (now >= scheduled.getTime() && now < scheduled.getTime() + 60000 && !taken) {
      remind(med);
      state.snoozes[med.id] = now + 60 * 60000;
    }
  }
  if (save()) renderFeedbackPrompt();
}

function remind(med) {
  const question = state.settings.gender === 'feminine' ? 'הגיע הזמן שלך' : state.settings.gender === 'masculine' ? 'הגיע הזמן שלך' : 'תזכורת לנטילה';
  if (!modal.open) showModal(question, `<div class="form-grid"><p><strong>${escapeHTML(med.name)}</strong> · ${escapeHTML(med.dose || '')}</p><div class="reminder-actions"><button class="primary-button" type="button" data-action="take-med" data-id="${escapeHTML(med.id)}">סימון נטילה</button><button class="small-button" type="button" data-action="snooze" data-id="${escapeHTML(med.id)}">בעוד 15 דקות</button></div><button class="secondary-button" type="button" data-action="close-modal">סגירה</button></div>`);
  if (state.settings.reminders && 'Notification' in window && Notification.permission === 'granted') new Notification(question, { body: `תזכורת לתרופה ${med.name}` });
}

function exportData() {
  if (nativeApp) {
    nativeApp.exportBackup(JSON.stringify(state, null, 2), `merhav-backup-${localDate()}.json`);
    return;
  }
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `merhav-backup-${localDate()}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}

async function importData(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.medicines) || !Array.isArray(data.events) || !Array.isArray(data.packs)) throw new Error('Invalid backup shape');
    if (data.packs.some(pack => !pack || !Array.isArray(pack.medIds) || (pack.quantities != null && (typeof pack.quantities !== 'object' || Array.isArray(pack.quantities) || Object.entries(pack.quantities).some(([id, quantity]) => !pack.medIds.includes(id) || intakeQuantity({ id }, { quantities: { [id]: quantity } }) === null))))) throw new Error('Invalid pack quantities');
    if (!confirm('ייבוא הגיבוי יחליף את כל הנתונים הנוכחיים. להמשיך?')) return;
    state = { ...structuredClone(DEFAULT_STATE), ...data, settings: { ...DEFAULT_STATE.settings, ...(data.settings || {}) } };
    restoreGraphFilters();
    if (!Array.isArray(state.alarms)) state.alarms = [];
    if (!Array.isArray(state.skips)) state.skips = [];
    if (!Array.isArray(state.packIntakes)) state.packIntakes = [];
    if (!Array.isArray(state.packSchedules)) state.packSchedules = [];
    migrateLegacyFeedback(state);
    migrateLegacyTimers(state);
    migratePackIntakes(state);
    state.medicines.forEach(Inventory.ensure);
    currentSource = state.settings.stockSource === 'bag' ? 'bag' : 'home';
    if (save()) { render(); showToast('הגיבוי יובא בהצלחה.'); }
  } catch (error) {
    console.error('Unable to import backup:', error);
    showToast('לא ניתן לייבא את הקובץ. יש לבחור גיבוי תקין של האפליקציה.');
  }
}

document.addEventListener('click', event => {
  const target = event.target.closest('button');
  if (!target) return;
  if (target.dataset.source) {
    currentSource = target.dataset.source === 'bag' ? 'bag' : 'home';
    updateSourcePicker();
    return;
  }
  if (target.dataset.view) return showView(target.dataset.view);
  if (target.dataset.settingsPanel) {
    document.querySelectorAll('[data-settings-panel]').forEach(button => {
      const selected = button === target;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    document.querySelectorAll('[data-settings-section]').forEach(section => {
      section.hidden = section.dataset.settingsSection !== target.dataset.settingsPanel;
    });
    return;
  }
  if (target.dataset.period) {
    activePeriod = target.dataset.period;
    document.querySelectorAll('[data-period]').forEach(button => button.classList.toggle('selected', button === target));
    return renderStats();
  }
  if (target.dataset.gender) {
    state.settings.gender = target.dataset.gender;
    if (save()) { render(); showToast('העדפת הפנייה נשמרה.'); }
    return;
  }
  const { action, id } = target.dataset;
  if (['add-pack-alarm', 'edit-alarm', 'toggle-alarm', 'delete-alarm'].includes(action)) {
    const form = document.querySelector('#pack-form');
    if (form && form.dataset.initial !== JSON.stringify([...new FormData(form).entries()]) &&
        !confirm('יש שינויים שלא נשמרו בחבילה. להמשיך ולוותר עליהם?')) return;
  }
  if (action === 'add-med') medicationForm();
  else if (['skip-med', 'skip-pack', 'undo-skip'].includes(action)) changeSkip(action, id, target.dataset.alarmId || '');
  else if (action === 'edit-med') medicationForm(state.medicines.find(item => item.id === id));
  else if (action === 'edit-inventory') inventoryForm(state.medicines.find(item => item.id === id));
  else if (action === 'adjust-stock') {
    const { stockLocation, delta } = target.dataset;
    adjustStock(id, stockLocation, Number(delta));
    const controls = [...document.querySelectorAll('[data-action="adjust-stock"]')].filter(button => button.dataset.id === id && button.dataset.stockLocation === stockLocation && !button.disabled);
    if (!target.isConnected) (controls.find(button => button.dataset.delta === delta) || controls[0])?.focus();
  }
  else if (action === 'transfer') transferForm(state.medicines.find(item => item.id === id));
  else if (action === 'force-transfer') {
    const pending = pendingTransfer;
    closeModal();
    const med = pending && state.medicines.find(item => item.id === pending.medId);
    if (med) transferStock(med, pending.from, pending.amount, true);
  }
  else if (action === 'add-pack') packForm();
  else if (action === 'edit-pack') packForm(state.packs.find(item => item.id === id));
  else if (action === 'save-category') {
    const section = target.closest('.category-settings');
    const hours = section.querySelector('.category-hours');
    const max = section.querySelector('.category-max');
    if (!hours.checkValidity() || !max.checkValidity() || hours.value === '' || max.value === '') return showToast('יש להזין מרווח ומכסה תקינים.');
    state.categoryRules[section.dataset.category] = { minHours: Number(hours.value), maxPerDay: Number(max.value) };
    if (save()) { render(); showToast('כללי הקטגוריה נשמרו.'); }
  }
  else if (action === 'take-alarm') {
    const alarm = state.alarms.find(item => item.id === id);
    const pack = alarm && state.packs.find(item => item.id === alarm.packId);
    if (pack) { closeModal(); recordIntakes(pack.medIds.map(medId => state.medicines.find(item => item.id === medId)).filter(Boolean), pack.name, false, alarm.id, pack.id); }
  } else if (action === 'snooze-alarm') {
    const alarm = state.alarms.find(item => item.id === id);
    if (alarm) {
      (nativeApp ? state.nativeSnoozes : state.snoozes)[`pack:${id}`] = Date.now() + (Number(state.settings.snoozeMinutes) || 15) * 60000;
      if (save()) { closeModal(); showToast('התזכורת נדחתה.'); }
    }
  }
  else if (action === 'add-alarm') alarmForm();
  else if (action === 'add-pack-alarm') alarmForm(null, id);
  else if (action === 'edit-alarm') alarmForm(state.alarms.find(item => item.id === id));
  else if (action === 'toggle-alarm') {
    const alarm = state.alarms.find(item => item.id === id);
    if (alarm) { alarm.enabled = !alarm.enabled; delete state.nativeSnoozes[`pack:${id}`]; delete state.snoozes[`pack:${id}`]; if (save()) { render(); packForm(state.packs.find(item => item.id === alarm.packId)); } }
  } else if (action === 'delete-alarm') {
    const alarm = state.alarms.find(item => item.id === id);
    if (alarm && confirm('למחוק את השעון?')) { state.alarms = state.alarms.filter(item => item.id !== id); delete state.nativeSnoozes[`pack:${id}`]; delete state.snoozes[`pack:${id}`]; if (save()) { render(); packForm(state.packs.find(item => item.id === alarm.packId)); } }
  } else if (action === 'save-snooze') {
    const input = document.querySelector('#snooze-minutes');
    const minutes = Number(input.value);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return showToast('יש להזין מספר שלם בין 1 ל־1440 דקות.');
    state.settings.snoozeMinutes = minutes;
    if (save()) { renderSettings(); showToast('משך הדחייה נשמר.'); }
  }
  else if (action === 'save-timer-hours') {
    const input = document.querySelector('#timer-hours');
    if (!input.value || !input.checkValidity()) return showToast('יש להזין זמן בין חצי שעה ל־168 שעות.');
    state.settings.timerHours = Number(input.value);
    if (save()) { renderSettings(); showToast('משך התראת הטיימר נשמר.'); }
  }
  else if (action === 'pick-alarm-sound') {
    if (!nativeApp) return showToast('בחירת צליל זמינה בגרסת Android.');
    const form = document.querySelector('#alarm-form');
    const value = form ? document.querySelector('#alarm-sound-value').value : state.settings.alarmSound || 'system';
    nativeApp.pickAlarmSound(form ? 'alarm' : 'global', value);
  }
  else if (action === 'reset-alarm-sound') {
    const field = document.querySelector('#alarm-sound-value');
    if (field) {
      field.value = 'inherit';
      document.querySelector('#alarm-specific-sound-label').textContent = alarmSoundLabel(field.value);
    } else {
      state.settings.alarmSound = 'system';
      if (save()) { renderSettings(); showToast('צליל ברירת המחדל נשמר.'); }
    }
  }
  else if (action === 'open-dnd-settings') {
    if (nativeApp) nativeApp.openDndSettings();
  }
  else if (action === 'take-med') {
    const med = state.medicines.find(item => item.id === id);
    if (med) recordIntakes([med]);
  } else if (action === 'take-pack') {
    const pack = state.packs.find(item => item.id === id);
    if (pack) recordIntakes(pack.medIds.map(medId => state.medicines.find(item => item.id === medId)).filter(Boolean), pack.name, false, target.dataset.alarmId || '', pack.id);
  } else if (action === 'force-take') {
    const pending = pendingOverride;
    closeModal();
    if (pending) {
      const medicines = pending.medIds.map(medId => state.medicines.find(item => item.id === medId)).filter(Boolean);
      if (medicines.length) recordIntakes(medicines, pending.packName, true, pending.alarmId, pending.packId, pending.source);
    }
  } else if (action === 'undo-event') undoEvent(id);
  else if (action === 'undo-group') undoGroup(id);
  else if (action === 'load-history') { historyExpanded = true; renderLogs(); }
  else if (action === 'delete-med') deleteMedicine(id);
  else if (action === 'archive-med') archiveMedicine(id);
  else if (action === 'restore-med') restoreMedicine(id);
  else if (action === 'delete-pack') deletePack(id);
  else if (action === 'rate') addFeedback(id, target.dataset.rating);
  else if (action === 'feedback') promptFeedback(id);
  else if (action === 'snooze') snooze(id);
  else if (action === 'notifications') enableNotifications();
  else if (action === 'notification-settings' && nativeApp) nativeApp.requestNotificationPermission();
  else if (action === 'exact-alarm-settings' && nativeApp) nativeApp.openExactAlarmSettings();
  else if (action === 'full-screen-settings' && nativeApp) nativeApp.openFullScreenSettings();
  else if (action === 'alarm-channel-settings' && nativeApp) nativeApp.openAlarmChannelSettings(id);
  else if (action === 'export') exportData();
  else if (action === 'import') document.querySelector('#import-file').click();
  else if (action === 'close-modal') closeModal();
});

document.addEventListener('input', event => {
  if (event.target.id === 'home-search') return filterHomeMedicines(event.target);
  const filters = {
    'inventory-search': '#inventory-list [data-search]',
    'usage-search': '#medicine-filter [data-search]',
    'mood-search': '#mood-filter [data-search]',
    'pack-search': '#pack-form .pack-medicine'
  };
  const selector = filters[event.target.id];
  if (selector) filterChoices(event.target, selector, event.target.id === 'pack-search');
});

document.addEventListener('submit', event => {
  if (event.target.id !== 'quick-feedback-note') return;
  event.preventDefault();
  const feedback = state.feedback.find(item => item.id === feedbackNoteId);
  if (!feedback) return showToast('הדירוג כבר אינו זמין לעריכה.');
  const previous = feedback.note;
  feedback.note = document.querySelector('#quick-note').value.trim();
  if (save()) {
    clearTimeout(feedbackNoteTimer);
    feedbackNoteId = null;
    render();
    showToast('ההערה נשמרה.');
  } else if (state.feedback.includes(feedback)) feedback.note = previous;
});

document.addEventListener('change', event => {
  const target = event.target;
  if (target.classList.contains('graph-medicine') || target.classList.contains('mood-medicine')) {
    const key = target.classList.contains('graph-medicine') ? 'hiddenGraphMedicines' : 'hiddenMoodMedicines';
    const settings = state.settings;
    const previous = settings[key];
    const excluded = key === 'hiddenGraphMedicines' ? hiddenGraphMedicines : hiddenMoodMedicines;
    if (target.checked) excluded.delete(target.value); else excluded.add(target.value);
    settings[key] = [...excluded];
    if (!save() && state.settings === settings) {
      settings[key] = previous;
      restoreGraphFilters();
    }
    renderStats();
    const selector = key === 'hiddenGraphMedicines' ? '.graph-medicine' : '.mood-medicine';
    [...document.querySelectorAll(selector)].find(input => input.value === target.value)?.focus();
  } else if (target.classList.contains('progress-category')) {
    const category = target.closest('.category-settings').dataset.category;
    const selected = new Set(Array.isArray(state.settings.progressCategories) ? state.settings.progressCategories : []);
    if (target.checked) selected.add(category); else selected.delete(category);
    state.settings.progressCategories = [...selected];
    if (save()) renderHome();
  } else if (target.classList.contains('modal-source')) {
    currentSource = target.value === 'bag' ? 'bag' : 'home';
    updateSourcePicker();
  } else if (target.id === 'default-source') {
    state.settings.stockSource = target.value === 'bag' ? 'bag' : 'home';
    currentSource = state.settings.stockSource;
    if (save()) render();
  } else if (target.id === 'appearance' || target.id === 'accent-color') {
    if (target.id === 'appearance') state.settings.appearance = target.value;
    else state.settings.accent = target.value;
    if (save()) render();
  } else if (target.name === 'alarm-behavior') {
    state.settings.alarmBehavior = target.value;
    const saved = save();
    renderSettings();
    if (saved) showToast('התנהגות השעון נשמרה.');
  } else if (target.id === 'ignore-dnd') {
    state.settings.ignoreDnd = target.checked;
    if (save()) { renderSettings(); showToast('העדפת ״נא לא להפריע״ נשמרה.'); }
  }
});

window.merhavAlarmSoundPicked = (target, uri, cancelled) => {
  if (cancelled) return;
  if (target === 'global') {
    state.settings.alarmSound = uri || 'silent';
    if (save()) { renderSettings(); showToast('צליל השעון נשמר.'); }
    return;
  }
  const field = document.querySelector('#alarm-sound-value');
  if (!field) return;
  field.value = uri || 'silent';
  document.querySelector('#alarm-specific-sound-label').textContent = alarmSoundLabel(field.value);
};
window.merhavNativeSettingsResumed = () => { renderSettings(); renderHome(); };
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyAppearance);

document.querySelector('#import-file').addEventListener('change', event => {
  if (event.target.files?.[0]) importData(event.target.files[0]);
  event.target.value = '';
});

if (!nativeApp && 'serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(error => console.error('Service worker registration failed:', error)));
}

let installPrompt;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  document.querySelector('#install-button').hidden = false;
});
document.querySelector('#install-button').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  document.querySelector('#install-button').hidden = true;
});

const priorSchedules = JSON.stringify(state.packSchedules);
syncPackSchedules();
if (JSON.stringify(state.packSchedules) !== priorSchedules) save();
render();
checkReminders();
reminderTimer = setInterval(checkReminders, 30000);
setInterval(() => {
  if (localDate() !== displayedDay) { displayedDay = localDate(); render(); }
  else if (!historyExpanded && Date.now() >= historyBoundary) renderLogs();
  else updateLogTimers();
}, 1000);

window.merhavNativeResume = function (kind, id) {
  if (!nativeApp) return;
  if (kind) closeModal();
  if (!modal.open) { state = loadState(); restoreGraphFilters(); render(); }
  if (kind) currentSource = state.settings.stockSource === 'bag' ? 'bag' : 'home';
  const sourceSelect = `<div class="field"><label for="modal-source">מלאי לנטילה</label><select class="modal-source" id="modal-source"><option value="home" ${currentSource === 'home' ? 'selected' : ''}>בית</option><option value="bag" ${currentSource === 'bag' ? 'selected' : ''}>תיק</option></select></div>`;
  if ((kind === 'med' || kind === 'widget-med') && id) {
    const med = state.medicines.find(item => item.id === id && !item.archived);
    if (med) {
      closeModal();
      showModal('תזכורת לנטילה', `<div class="form-grid"><p><strong>${escapeHTML(med.name)}</strong> · ${escapeHTML(med.dose || '')}</p>${sourceSelect}<div class="form-buttons"><button class="primary-button" type="button" data-action="take-med" data-id="${escapeHTML(med.id)}">לקחתי</button>${kind === 'med' ? `<button class="secondary-button" type="button" data-action="snooze" data-id="${escapeHTML(med.id)}">תזכורת בעוד ${Number(state.settings.snoozeMinutes) || 15} דקות</button>` : ''}</div></div>`);
    }
  } else if (kind === 'pack' && id) {
    const alarm = state.alarms.find(item => item.id === id);
    const pack = alarm && state.packs.find(item => item.id === alarm.packId);
    if (pack) {
      closeModal();
      showModal('תזכורת לחבילה', `<div class="form-grid"><p><strong>${escapeHTML(pack.name)} · ${escapeHTML(alarm.time || '')}</strong></p>${packTakenToday(pack.id, alarm.id) ? '<p>משבצת הנטילה כבר נרשמה היום.</p>' : `${sourceSelect}<div class="form-buttons"><button class="primary-button" type="button" data-action="take-alarm" data-id="${escapeHTML(alarm.id)}">לקחתי</button><button class="secondary-button" type="button" data-action="snooze-alarm" data-id="${escapeHTML(alarm.id)}">תזכורת בעוד ${Number(state.settings.snoozeMinutes) || 15} דקות</button></div>`}</div>`);
    }
  } else if (kind === 'widget-pack' && id) {
    const pack = state.packs.find(item => item.id === id);
    if (pack) showModal('נטילת חבילה', `<div class="form-grid"><p><strong>${escapeHTML(pack.name)}</strong></p>${packSlotsTakenToday(pack.id) ? '<p>כל משבצות הנטילה של היום כבר נרשמו.</p>' : `${sourceSelect}<button class="primary-button" type="button" data-action="take-pack" data-id="${escapeHTML(pack.id)}">לקחתי</button>`}</div>`);
  } else if (!kind) { maybeShowPermissionSetup(); }
  else if (kind === 'inventory') { showView('inventory'); }
  else if (kind === 'history') { showView('history'); }
  else if (kind === 'feedback' && id) {
    const event = state.events.find(item => item.id === id);
    if (event && feedbackEligible(event) && state.medicines.some(med => med.id === event.medId && !med.archived && med.feedbackEnabled === true) && !state.feedback.some(item => item.eventId === id)) promptFeedback(id);
    else showToast('תזכורת המשוב כבר אינה פעילה.');
  }
};
