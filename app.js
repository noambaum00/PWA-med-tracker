const STORAGE_KEY = 'merhav-med-tracker-v1';
const MOODS = ['😞', '🙁', '😐', '🙂', '😊'];
const TYPE_LABELS = { regular: 'קבועה', timer: 'טיימר', optional: 'לפי הצורך' };
const DEFAULT_STATE = { medicines: [], packs: [], events: [], feedback: [], categoryRules: {}, settings: { gender: 'neutral', reminders: false }, snoozes: {} };

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!saved || typeof saved !== 'object') return structuredClone(DEFAULT_STATE);
    return {
      ...structuredClone(DEFAULT_STATE), ...saved,
      medicines: Array.isArray(saved.medicines) ? saved.medicines : [],
      packs: Array.isArray(saved.packs) ? saved.packs : [],
      events: Array.isArray(saved.events) ? saved.events : [],
      feedback: Array.isArray(saved.feedback) ? saved.feedback : [],
      categoryRules: saved.categoryRules && typeof saved.categoryRules === 'object' ? saved.categoryRules : {},
      settings: { ...DEFAULT_STATE.settings, ...(saved.settings || {}) },
      snoozes: saved.snoozes && typeof saved.snoozes === 'object' ? saved.snoozes : {}
    };
  } catch (error) {
    console.error('Unable to read local data:', error);
    return structuredClone(DEFAULT_STATE);
  }
}

let state = loadState();
let activePeriod = 'week';
let toastTimer;
let reminderTimer;
let pendingOverride = null;
const modal = document.querySelector('#modal');

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.error('Unable to save local data:', error);
    showToast('לא ניתן לשמור. כדאי לפנות מקום במכשיר ולנסות שוב.');
    return false;
  }
  return true;
}

function escapeHTML(value = '') {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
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

function categoryName(medicine) {
  return (medicine.category || 'ללא קטגוריה').trim() || 'ללא קטגוריה';
}

function ruleFor(medicine) {
  return state.categoryRules[categoryName(medicine)] || { minHours: Number(medicine.minHours) || 0, maxPerDay: Number(medicine.maxPerDay) || 0 };
}

function categoryEvents(category, since = 0) {
  const medicineIds = new Set(state.medicines.filter(medicine => categoryName(medicine) === category).map(medicine => medicine.id));
  return state.events.filter(event => medicineIds.has(event.medId) && event.time >= since);
}

function medicationStatus(medicine) {
  const category = categoryName(medicine);
  const rule = ruleFor(medicine);
  const events = categoryEvents(category);
  const dailyEvents = events.filter(event => event.time >= startOfDay());
  const latest = events.reduce((max, event) => Math.max(max, event.time), 0);
  const waitUntil = latest + Math.max(0, Number(rule.minHours) || 0) * 3600000;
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

function showToast(message) {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2800);
}

function showModal(title, body) {
  document.querySelector('#modal-content').innerHTML = `<div class="modal-inner"><div class="modal-heading"><h2>${title}</h2><button class="close-button" type="button" data-action="close-modal" aria-label="סגירה">×</button></div>${body}</div>`;
  modal.showModal();
}

function closeModal() {
  pendingOverride = null;
  if (modal.open) modal.close();
}

modal.addEventListener('close', () => { pendingOverride = null; });

function renderHome() {
  document.querySelector('#today-label').textContent = new Intl.DateTimeFormat('he-IL', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  const today = todayEvents();
  const regular = state.medicines.filter(medicine => medicine.type === 'regular').length;
  document.querySelector('#progress-value').textContent = `${today.length}/${regular || state.medicines.length}`;

  const packs = document.querySelector('#packs-list');
  packs.innerHTML = state.packs.length
    ? state.packs.map(pack => {
      const members = pack.medIds.map(id => state.medicines.find(med => med.id === id)).filter(Boolean);
      return `<article class="pack-card"><div><div class="pack-name">${escapeHTML(pack.name)}</div><div class="pack-details">${members.length} תרופות · ${members.map(med => escapeHTML(med.name)).join(' · ') || 'אין תרופות בחבילה'}</div></div><button class="primary-button" type="button" data-action="take-pack" data-id="${escapeHTML(pack.id)}" ${members.length ? '' : 'disabled'}>לקיחת החבילה</button></article>`;
    }).join('')
    : `<div class="empty-state"><strong>עוד אין חבילות</strong>אפשר לקבץ תרופות שנלקחות יחד.</div>`;

  const medicines = document.querySelector('#medicines-list');
  medicines.innerHTML = state.medicines.length
    ? state.medicines.map(medicine => {
      const status = medicationStatus(medicine);
      const latest = status.latest ? `נטילה אחרונה: ${formatTime(status.latest)} · ${formatDuration(Date.now() - status.latest)} עברו` : 'עדיין לא נרשמה נטילה';
      const hasStock = medicine.stock !== null && medicine.stock !== undefined && medicine.stock !== '';
      const lowStock = hasStock && medicine.stock <= (Number(medicine.threshold) || 0);
      const stock = hasStock ? `מלאי: ${medicine.stock}` : '';
      return `<article class="medicine-card">
        <div class="medicine-top"><div><div class="medicine-title">${escapeHTML(medicine.name)}</div><div class="medicine-dose">${escapeHTML(medicine.dose || 'מינון לא צוין')}</div></div><span class="tag ${medicine.type === 'optional' ? 'optional' : medicine.type === 'timer' ? 'timer' : ''}">${TYPE_LABELS[medicine.type] || TYPE_LABELS.regular}</span></div>
        <div class="medicine-meta"><span>${escapeHTML(categoryName(medicine))}</span>${stock ? `<span>· ${escapeHTML(stock)}</span>` : ''}<span>· ${escapeHTML(latest)}</span></div>
        <div class="medicine-actions"><button class="primary-button" type="button" data-action="take-med" data-id="${escapeHTML(medicine.id)}">＋ סימון נטילה</button><button class="action-link" type="button" data-action="edit-med" data-id="${escapeHTML(medicine.id)}" aria-label="עריכת ${escapeHTML(medicine.name)}">עריכה</button></div>
        ${status.reason ? `<div class="safety-inline ${status.max && status.dailyCount >= status.max ? 'danger' : ''}">${escapeHTML(status.reason)}</div>` : ''}
        ${lowStock ? `<div class="safety-inline danger">המלאי נמוך (${medicine.stock} יחידות). כדאי לחדש מרשם.</div>` : ''}
      </article>`;
    }).join('')
    : `<div class="empty-state"><strong>נתחיל בקטן</strong>הוסיפו תרופה כדי להתחיל לעקוב.</div>`;
  renderLogs();
  renderFeedbackPrompt();
  const latestGroup = today[0]?.groupId;
  const undo = document.querySelector('#undo-button');
  undo.disabled = !latestGroup;

  const alert = document.querySelector('#safety-notice');
  const blocks = state.medicines.map(medicationStatus).filter(status => !status.allowed);
  alert.hidden = blocks.length === 0;
  alert.classList.toggle('danger', blocks.some(status => status.max && status.dailyCount >= status.max));
  alert.textContent = blocks.length ? `לתשומת לבך: ${blocks[0].reason}` : '';
}

function renderLogs() {
  const today = todayEvents();
  document.querySelector('#today-log').innerHTML = today.length
    ? today.map(renderLogCard).join('')
    : `<div class="empty-state">עדיין אין נטילות היום. כשהן יירשמו, הן יופיעו כאן.</div>`;
  const all = [...state.events].sort((a, b) => b.time - a.time);
  document.querySelector('#history-list').innerHTML = all.length
    ? all.map(renderLogCard).join('')
    : `<div class="empty-state">יומן הנטילות שלך יופיע כאן.</div>`;
}

function renderLogCard(event) {
  const mood = state.feedback.filter(item => item.eventId === event.id).sort((a, b) => b.time - a.time)[0];
  return `<article class="log-card"><div class="log-main"><div class="log-title">${escapeHTML(event.medName)}</div><div class="log-detail">${escapeHTML(event.dose || '')}${event.packName ? ` · ${escapeHTML(event.packName)}` : ''}</div>${event.override ? '<div class="override-note">בוצע למרות אזהרת בטיחות</div>' : ''}${mood ? `<div class="log-feedback">${MOODS[mood.rating - 1]} ${mood.rating}/5${mood.note ? ` · ${escapeHTML(mood.note)}` : ''}</div>` : event.feedbackDue ? `<button class="text-button" type="button" data-action="feedback" data-id="${escapeHTML(event.id)}">＋ הוספת משוב</button>` : ''}</div><div class="log-time">${formatDate(event.time, { day: 'numeric', month: 'short' })}<br>${formatTime(event.time)}</div></article>`;
}

function renderFeedbackPrompt() {
  const pending = state.events.filter(event => event.feedbackDue && !state.feedback.some(item => item.eventId === event.id) && Date.now() >= event.feedbackDue);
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
  const categories = [...new Set(state.medicines.map(categoryName))];
  const list = document.querySelector('#category-rules');
  list.innerHTML = categories.length
    ? categories.map(category => {
      const meds = state.medicines.filter(medicine => categoryName(medicine) === category);
      const rule = ruleFor(meds[0]);
      return `<div class="category-rule"><strong>${escapeHTML(category)}</strong><span>${rule.minHours ? `מרווח ${escapeHTML(rule.minHours)} שע׳` : 'ללא מרווח'} · ${rule.maxPerDay ? `עד ${escapeHTML(rule.maxPerDay)} ביום` : 'ללא מכסה יומית'} · ${meds.length} תרופות</span></div>`;
    }).join('')
    : `<div class="empty-state">הקטגוריות וכללי הבטיחות יופיעו כאן לאחר הוספת תרופות.</div>`;
}

function renderStats() {
  const count = activePeriod === 'week' ? 7 : 30;
  const days = Array.from({ length: count }, (_, index) => {
    const date = new Date();
    date.setDate(date.getDate() - (count - index - 1));
    const start = startOfDay(date);
    return { start, label: activePeriod === 'week' ? new Intl.DateTimeFormat('he-IL', { weekday: 'short' }).format(date) : `${date.getDate()}`, events: state.events.filter(event => event.time >= start && event.time < start + 86400000) };
  });
  const max = Math.max(1, ...days.map(day => day.events.length));
  document.querySelector('#intake-chart').innerHTML = days.map(day => `<div class="chart-column" aria-label="${formatDate(day.start, { day: 'numeric', month: 'long' })}: ${day.events.length} נטילות"><span class="chart-value">${day.events.length || ''}</span><div class="chart-bar" style="height:${Math.max(3, day.events.length / max * 95)}px"></div><span class="chart-label">${escapeHTML(day.label)}</span></div>`).join('');
  const byMed = state.medicines.map(med => ({ name: med.name, count: state.events.filter(event => event.medId === med.id && event.time >= startOfDay(new Date(Date.now() - (count - 1) * 86400000))).length })).sort((a, b) => b.count - a.count);
  const maxMed = Math.max(1, ...byMed.map(item => item.count));
  document.querySelector('#medicine-stats').innerHTML = byMed.length
    ? byMed.map(item => `<div class="bar-row"><span>${escapeHTML(item.name)}</span><div class="bar-track"><div class="bar-fill" style="width:${item.count / maxMed * 100}%"></div></div><strong>${item.count}</strong></div>`).join('')
    : `<div class="empty-state">הנתונים יוצגו כאן לאחר רישום נטילות.</div>`;
  const cutoff = startOfDay(new Date(Date.now() - (count - 1) * 86400000));
  const feedback = state.feedback.filter(item => item.time >= cutoff);
  const average = feedback.length ? feedback.reduce((sum, item) => sum + item.rating, 0) / feedback.length : 0;
  document.querySelector('#mood-stats').textContent = feedback.length ? `ממוצע ${average.toFixed(1)} מתוך 5 · ${feedback.length} דירוגים בתקופה` : 'עדיין אין דירוגי הרגשה לתקופה הזו.';
  document.querySelector('#mood-chart').innerHTML = days.map(day => {
    const ratings = state.feedback.filter(item => item.time >= day.start && item.time < day.start + 86400000);
    const mood = ratings.length ? ratings.reduce((sum, item) => sum + item.rating, 0) / ratings.length : 0;
    return `<div class="chart-column" aria-label="${escapeHTML(day.label)}: ${mood ? `ממוצע ${mood.toFixed(1)}` : 'אין דירוג'}"><span class="chart-value">${mood ? mood.toFixed(1) : ''}</span><div class="chart-bar" style="height:${mood ? mood / 5 * 75 : 3}px"></div><span class="chart-label">${escapeHTML(day.label)}</span></div>`;
  }).join('');
}

function render() {
  renderHome();
  renderSettings();
  renderStats();
}

function showView(name) {
  document.querySelectorAll('.view').forEach(view => view.classList.toggle('active', view.id === `view-${name}`));
  document.querySelectorAll('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.view === name));
  if (name === 'stats') renderStats();
  if (name === 'settings') renderSettings();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function medicationForm(medicine = null) {
  const categories = [...new Set(state.medicines.map(categoryName))];
  const category = medicine ? categoryName(medicine) : '';
  const rule = medicine ? ruleFor(medicine) : { minHours: 0, maxPerDay: 0 };
  showModal(medicine ? 'עריכת תרופה' : 'תרופה חדשה', `<form id="medicine-form" class="form-grid">
    <div class="field"><label for="med-name">שם התרופה *</label><input id="med-name" name="name" required maxlength="70" value="${escapeHTML(medicine?.name || '')}" autocomplete="off"></div>
    <div class="field"><label for="med-dose">מינון קבוע</label><input id="med-dose" name="dose" maxlength="60" placeholder="למשל: כדור אחד" value="${escapeHTML(medicine?.dose || '')}"></div>
    <div class="field"><label for="med-quantity">כמה יחידות מלאי נגרעות בכל נטילה?</label><input id="med-quantity" name="quantity" type="number" min="0.1" max="1000" step="0.1" value="${escapeHTML(medicine?.quantity ?? 1)}"><span class="form-hint">למשל, הזינו 2 אם כל מנה היא שני כדורים.</span></div>
    <div class="field"><label for="med-type">סוג מעקב</label><select id="med-type" name="type"><option value="regular" ${medicine?.type === 'regular' ? 'selected' : ''}>קבועה / חובה</option><option value="timer" ${medicine?.type === 'timer' ? 'selected' : ''}>מעקב טיימר</option><option value="optional" ${medicine?.type === 'optional' ? 'selected' : ''}>לפי הצורך (SOS)</option></select></div>
    <div class="field"><label for="med-category">קטגוריה *</label><input id="med-category" name="category" list="category-suggestions" maxlength="50" required placeholder="למשל: משככי כאבים" value="${escapeHTML(category)}"><datalist id="category-suggestions">${categories.map(item => `<option value="${escapeHTML(item)}">`).join('')}</datalist><span class="form-hint">כללים באותה קטגוריה משותפים לכל התרופות בה.</span></div>
    <div class="field"><label for="med-hours">מרווח מינימלי בקטגוריה (שעות)</label><input id="med-hours" name="minHours" type="number" min="0" max="168" step="0.5" value="${escapeHTML(rule.minHours || 0)}"></div>
    <div class="field"><label for="med-max">מקסימום נטילות ביום בקטגוריה</label><input id="med-max" name="maxPerDay" type="number" min="0" max="100" step="1" value="${escapeHTML(rule.maxPerDay || 0)}"><span class="form-hint">0 = ללא מגבלה. הספירה כוללת את כל התרופות בקטגוריה.</span></div>
    <div class="field"><label for="med-reminder">שעת תזכורת יומית (לתרופה קבועה)</label><input id="med-reminder" name="reminderTime" type="time" value="${escapeHTML(medicine?.reminderTime || '')}"><span class="form-hint">תזכורת בזמן שהאפליקציה פתוחה, בכפוף להרשאת התראות.</span></div>
    <div class="field"><label for="med-stock">מלאי נוכחי (כדורים/מנות)</label><input id="med-stock" name="stock" type="number" min="0" max="100000" step="1" value="${medicine?.stock ?? ''}" placeholder="לא חובה"></div>
    <div class="field"><label for="med-threshold">הצגת התראת חידוש מתחת ל־</label><input id="med-threshold" name="threshold" type="number" min="0" max="100000" step="1" value="${medicine?.threshold ?? 5}"></div>
    ${medicine ? `<button class="small-button danger" type="button" data-action="delete-med" data-id="${escapeHTML(medicine.id)}">מחיקת התרופה</button>` : ''}
    <div class="form-buttons"><button class="primary-button" type="submit">שמירה</button><button class="secondary-button" type="button" data-action="close-modal">ביטול</button></div>
  </form>`);
  document.querySelector('#medicine-form').addEventListener('submit', event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    const newCategory = data.category.trim();
    const oldCategory = medicine ? categoryName(medicine) : null;
    if (oldCategory && oldCategory !== newCategory && state.medicines.some(item => item.id !== medicine.id && categoryName(item) === oldCategory)) {
      const remaining = state.medicines.find(item => item.id !== medicine.id && categoryName(item) === oldCategory);
      state.categoryRules[oldCategory] = { ...ruleFor(remaining) };
    }
    state.categoryRules[newCategory] = { minHours: Number(data.minHours) || 0, maxPerDay: Number(data.maxPerDay) || 0 };
    const result = {
      id: medicine?.id || crypto.randomUUID(), name: data.name.trim(), dose: data.dose.trim(),
      type: data.type, category: newCategory, minHours: Number(data.minHours) || 0,
      maxPerDay: Number(data.maxPerDay) || 0, quantity: Number(data.quantity) || 1,
      reminderTime: data.reminderTime, stock: data.stock === '' ? null : Number(data.stock),
      threshold: Number(data.threshold) || 0
    };
    if (medicine) state.medicines = state.medicines.map(item => item.id === medicine.id ? result : item);
    else state.medicines.push(result);
    if (save()) {
      closeModal();
      render();
      showToast(medicine ? 'התרופה עודכנה.' : 'התרופה נוספה.');
    }
  });
  document.querySelector('#med-category').addEventListener('input', event => {
    const existing = state.categoryRules[event.target.value.trim()];
    if (existing) {
      document.querySelector('#med-hours').value = existing.minHours || 0;
      document.querySelector('#med-max').value = existing.maxPerDay || 0;
    }
  });
}

function packForm() {
  if (!state.medicines.length) {
    showToast('יש להוסיף תרופות לפני יצירת חבילה.');
    return;
  }
  showModal('חבילת נטילה חדשה', `<form id="pack-form" class="form-grid"><div class="field"><label for="pack-name">שם החבילה *</label><input id="pack-name" name="name" required maxlength="50" placeholder="למשל: תרופות בוקר"></div><div class="field"><label>בחירת תרופות</label>${state.medicines.map(med => `<label class="pack-choice"><input type="checkbox" name="medIds" value="${escapeHTML(med.id)}"> ${escapeHTML(med.name)} · ${escapeHTML(med.dose || 'מינון לא צוין')}</label>`).join('')}</div><div class="form-buttons"><button class="primary-button" type="submit">שמירת חבילה</button><button class="secondary-button" type="button" data-action="close-modal">ביטול</button></div></form>`);
  document.querySelector('#pack-form').addEventListener('submit', event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const medIds = form.getAll('medIds');
    if (!medIds.length) return showToast('יש לבחור לפחות תרופה אחת.');
    state.packs.push({ id: crypto.randomUUID(), name: form.get('name').trim(), medIds });
    if (save()) { closeModal(); render(); showToast('החבילה נשמרה.'); }
  });
}

function recordIntakes(medicines, packName = '', allowOverride = false) {
  const now = Date.now();
  const blocked = medicines.map(med => ({ med, status: medicationStatus(med) })).filter(item => !item.status.allowed);
  const grouped = medicines.reduce((groups, med) => {
    const category = categoryName(med);
    groups[category] = [...(groups[category] || []), med];
    return groups;
  }, {});
  for (const [category, group] of Object.entries(grouped)) {
    if (group.length < 2) continue;
    const rule = state.categoryRules[category] || ruleFor(group[0]);
    const latest = categoryEvents(category).reduce((max, event) => Math.max(max, event.time), 0);
    const dailyCount = categoryEvents(category, startOfDay()).length;
    if (Number(rule.minHours) > 0) {
      blocked.push({ med: group[0], status: { reason: `בחבילה יש כמה תרופות מקטגוריית „${category}”, ולכן מרווח הנטילה לא נשמר${latest ? ` (נותרו ${formatDuration(latest + Number(rule.minHours) * 3600000 - now)})` : ''}.` } });
    } else if (Number(rule.maxPerDay) > 0 && dailyCount + group.length > Number(rule.maxPerDay)) {
      blocked.push({ med: group[0], status: { reason: `החבילה תחרוג מהמכסה היומית לקטגוריה „${category}” (${dailyCount + group.length}/${rule.maxPerDay}).` } });
    }
  }
  if (blocked.length && !allowOverride) {
    pendingOverride = { medIds: medicines.map(med => med.id), packName };
    showModal('בדיקת בטיחות', `<div class="form-grid"><div class="form-error">${blocked.map(item => escapeHTML(`${item.med.name}: ${item.status.reason}`)).join('<br>')}</div><p class="subtle">הפעולה חורגת מהמגבלות שהוגדרו. האפליקציה אינה יכולה לקבוע אם חריגה בטוחה — יש להמשיך רק אם כך הונחית על ידי גורם רפואי.</p><div class="form-buttons"><button class="danger-button" type="button" data-action="force-take">עשה בכל זאת</button><button class="secondary-button" type="button" data-action="close-modal">ביטול</button></div></div>`);
    return;
  }
  const wasOverride = blocked.length > 0;
  const groupId = crypto.randomUUID();
  for (const med of medicines) {
    const stockBefore = med.stock;
    if (med.stock !== null && med.stock !== undefined) med.stock = Math.max(0, Number(med.stock) - (Number(med.quantity) || 1));
    state.events.push({
      id: crypto.randomUUID(), groupId, medId: med.id, medName: med.name,
      dose: med.dose || 'מינון לא צוין', time: now, stockBefore,
      packName: packName || '', feedbackDue: med.type === 'optional' ? now + 45 * 60000 : null,
      override: wasOverride
    });
  }
  if (save()) {
    render();
    showToast(`הנטילה${medicines.length > 1 ? 'ות' : ''} נרשמה. ניתן לבטל מהיומן.`);
    checkReminders();
  }
}

function undoLatest() {
  const latest = todayEvents()[0];
  if (!latest) return;
  const group = state.events.filter(event => event.groupId === latest.groupId);
  for (const event of group) {
    const med = state.medicines.find(item => item.id === event.medId);
    if (med && event.stockBefore !== null && event.stockBefore !== undefined) med.stock = event.stockBefore;
  }
  state.events = state.events.filter(event => event.groupId !== latest.groupId);
  state.feedback = state.feedback.filter(item => !group.some(event => event.id === item.eventId));
  if (save()) { render(); showToast('הפעולה האחרונה בוטלה והמלאי שוחזר.'); }
}

function deleteMedicine(id) {
  const med = state.medicines.find(item => item.id === id);
  if (!med || !confirm(`למחוק את ${med.name}? היסטוריית הנטילות תישמר ביומן.`)) return;
  state.medicines = state.medicines.filter(item => item.id !== id);
  state.packs = state.packs.map(pack => ({ ...pack, medIds: pack.medIds.filter(medId => medId !== id) }));
  if (save()) { closeModal(); render(); showToast('התרופה נמחקה.'); }
}

function addFeedback(eventId, rating) {
  state.feedback.push({ id: crypto.randomUUID(), eventId, rating: Number(rating), time: Date.now(), note: '' });
  if (save()) { render(); showToast('תודה, הדירוג נשמר.'); }
}

function promptFeedback(eventId) {
  const event = state.events.find(item => item.id === eventId);
  if (!event) return;
  const question = state.settings.gender === 'feminine' ? 'איך את מרגישה עכשיו?' : state.settings.gender === 'masculine' ? 'איך אתה מרגיש עכשיו?' : 'איך ההרגשה עכשיו?';
  showModal(question, `<form id="feedback-form" class="form-grid"><p class="subtle">${escapeHTML(event.medName)} · ${escapeHTML(event.dose)}</p><div class="mood-buttons">${MOODS.map((mood, index) => `<button class="mood-button" type="button" data-action="rate-modal" data-id="${escapeHTML(event.id)}" data-rating="${index + 1}" aria-label="דירוג ${index + 1} מתוך 5">${mood}</button>`).join('')}</div><div class="field"><label for="feedback-note">הערה קצרה (לא חובה)</label><textarea id="feedback-note" maxlength="240" placeholder="איך ההשפעה?"></textarea></div><button class="secondary-button" type="button" data-action="close-modal">אחר כך</button></form>`);
  document.querySelectorAll('[data-action="rate-modal"]').forEach(button => button.addEventListener('click', () => {
    state.feedback.push({ id: crypto.randomUUID(), eventId, rating: Number(button.dataset.rating), note: document.querySelector('#feedback-note').value.trim(), time: Date.now() });
    if (save()) { closeModal(); render(); showToast('הדירוג נשמר.'); }
  }));
}

function snooze(medId) {
  state.snoozes[medId] = Date.now() + 15 * 60000;
  if (save()) { closeModal(); showToast('נזכיר לך בעוד 15 דקות, כל עוד האפליקציה פעילה.'); }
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
  const now = Date.now();
  for (const event of state.events) {
    if (event.feedbackDue && !event.feedbackNotified && now >= event.feedbackDue && !state.feedback.some(item => item.eventId === event.id)) {
      event.feedbackNotified = true;
      if (state.settings.reminders && 'Notification' in window && Notification.permission === 'granted') {
        const question = state.settings.gender === 'feminine' ? 'איך את מרגישה עכשיו?' : state.settings.gender === 'masculine' ? 'איך אתה מרגיש עכשיו?' : 'איך ההרגשה עכשיו?';
        new Notification(question, { body: `אפשר לדרג את ההשפעה של ${event.medName}` });
      }
    }
  }
  for (const med of state.medicines) {
    const snoozeUntil = state.snoozes[med.id] || 0;
    const due = snoozeUntil && snoozeUntil <= now;
    if (due) {
      delete state.snoozes[med.id];
      remind(med);
      continue;
    }
    if (med.type !== 'regular' || !med.reminderTime || snoozeUntil > now) continue;
    const [hour, minute] = med.reminderTime.split(':').map(Number);
    const scheduled = new Date();
    scheduled.setHours(hour, minute, 0, 0);
    const last = state.events.filter(event => event.medId === med.id && event.time >= startOfDay()).sort((a, b) => b.time - a.time)[0];
    if (now >= scheduled.getTime() && now < scheduled.getTime() + 60000 && !last) {
      remind(med);
      state.snoozes[med.id] = now + 60 * 60000;
    }
  }
  if (save()) renderFeedbackPrompt();
}

function remind(med) {
  const question = state.settings.gender === 'feminine' ? 'הגיע הזמן שלך' : state.settings.gender === 'masculine' ? 'הגיע הזמן שלך' : 'תזכורת לנטילה';
  showModal(question, `<div class="form-grid"><p><strong>${escapeHTML(med.name)}</strong> · ${escapeHTML(med.dose || '')}</p><div class="reminder-actions"><button class="primary-button" type="button" data-action="take-med" data-id="${escapeHTML(med.id)}">סימון נטילה</button><button class="small-button" type="button" data-action="snooze" data-id="${escapeHTML(med.id)}">בעוד 15 דקות</button></div><button class="secondary-button" type="button" data-action="close-modal">סגירה</button></div>`);
  if (state.settings.reminders && 'Notification' in window && Notification.permission === 'granted') new Notification(question, { body: `תזכורת לתרופה ${med.name}` });
}

function exportData() {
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
    if (!confirm('ייבוא הגיבוי יחליף את כל הנתונים הנוכחיים. להמשיך?')) return;
    state = { ...structuredClone(DEFAULT_STATE), ...data, settings: { ...DEFAULT_STATE.settings, ...(data.settings || {}) } };
    if (save()) { render(); showToast('הגיבוי יובא בהצלחה.'); }
  } catch (error) {
    console.error('Unable to import backup:', error);
    showToast('לא ניתן לייבא את הקובץ. יש לבחור גיבוי תקין של האפליקציה.');
  }
}

document.addEventListener('click', event => {
  const target = event.target.closest('button');
  if (!target) return;
  if (target.dataset.view) return showView(target.dataset.view);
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
  if (action === 'add-med') medicationForm();
  else if (action === 'edit-med') medicationForm(state.medicines.find(item => item.id === id));
  else if (action === 'add-pack') packForm();
  else if (action === 'take-med') {
    const med = state.medicines.find(item => item.id === id);
    if (med) recordIntakes([med]);
  } else if (action === 'take-pack') {
    const pack = state.packs.find(item => item.id === id);
    if (pack) recordIntakes(pack.medIds.map(medId => state.medicines.find(item => item.id === medId)).filter(Boolean), pack.name);
  } else if (action === 'force-take') {
    const pending = pendingOverride;
    closeModal();
    if (pending) {
      const medicines = pending.medIds.map(medId => state.medicines.find(item => item.id === medId)).filter(Boolean);
      if (medicines.length) recordIntakes(medicines, pending.packName, true);
    }
  } else if (action === 'undo') undoLatest();
  else if (action === 'delete-med') deleteMedicine(id);
  else if (action === 'rate') addFeedback(id, target.dataset.rating);
  else if (action === 'feedback') promptFeedback(id);
  else if (action === 'snooze') snooze(id);
  else if (action === 'notifications') enableNotifications();
  else if (action === 'export') exportData();
  else if (action === 'import') document.querySelector('#import-file').click();
  else if (action === 'close-modal') closeModal();
});

document.querySelector('#import-file').addEventListener('change', event => {
  if (event.target.files?.[0]) importData(event.target.files[0]);
  event.target.value = '';
});

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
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

render();
checkReminders();
reminderTimer = setInterval(checkReminders, 30000);
