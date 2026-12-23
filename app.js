const $ = id => document.getElementById(id);
const RESULT_SECONDS = 10, QUICK_MINUTES = 15, QUICK_SECONDS = 20, CARD = /^SC-\d{6}$/;
// The decoder can miss a clear code at one size and read it at another, so sizes rotate.
const SCALES = [1, 0.75, 0.55];
const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
let stream = null, starting = false, holding = false, loopId = 0, frame = 0;
let registering = false, quick = null, dialogToken = 0;
let recent = [], selected = null, cancelHits = 0, resultTimer, checkTimer;
const lastSeen = {}; // card -> last time it was in view, so a held card counts once
const byId = id => db.events.find(e => e.rowId === id);

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k.startsWith('on') ? n.addEventListener(k.slice(2), v) : n.setAttribute(k, v);
  n.append(...kids.filter(k => k !== null && k !== false));
  return n;
}
const button = (text, onclick, cls = '') => el('button', { onclick, class: cls, type: 'button' }, text);
function alertBar(msg) { $('alert').textContent = msg; $('alert').hidden = !msg; }

// ---------- camera: on only while the spacebar is held ----------
const idleText = () => registering ? 'Hold Spacebar and show the card to register it' : 'Hold Spacebar to scan';
function updateBanner() {
  $('regBanner').hidden = !(registering && !$('scanView').hidden);
  if (!stream && !starting) $('idle').textContent = idleText();
  document.querySelectorAll('nav button').forEach(b => b.classList.remove('active'));
  $(!$('closeView').hidden ? 'navClose' : registering ? 'navReg' : 'navScan').classList.add('active');
}
async function startCamera() {
  if (stream || starting) return;
  starting = true;
  $('check').hidden = true;
  $('idle').textContent = 'Starting camera…';
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } } });
    if (!holding) { s.getTracks().forEach(t => t.stop()); return; } // released before the camera was ready
    stream = s;
    $('video').srcObject = s;
    await $('video').play();
    if (!holding) return stopCamera();
    $('video').hidden = false; $('idle').hidden = true;
    alertBar('');
    tick(++loopId);
  } catch (err) {
    stopCamera();
    alertBar(`Camera did not start (${err.name}). Check that this page is allowed to use the camera.`);
  } finally { starting = false; updateBanner(); }
}
function stopCamera() {
  loopId++;
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  $('video').srcObject = null;
  $('video').hidden = true; $('idle').hidden = false;
  for (const k in lastSeen) delete lastSeen[k];
  updateBanner();
}
function tick(id) {
  if (!stream || id !== loopId) return;
  const v = $('video');
  if (v.videoWidth && !$('dlg').open && !$('scanView').hidden) {
    const k = SCALES[frame++ % SCALES.length];
    canvas.width = Math.round(v.videoWidth * k); canvas.height = Math.round(v.videoHeight * k);
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    const code = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
    if (code && CARD.test(code.data)) {
      const fresh = Date.now() - (lastSeen[code.data] || 0) > 2500;
      lastSeen[code.data] = Date.now();
      if (fresh) handleCode(code.data);
    }
  }
  setTimeout(() => tick(id), 150);
}

// ---------- what a scanned card does ----------
function handleCode(cardId) {
  if (registering) { registering = false; updateBanner(); return registerFlow(cardId); }
  const card = db.cards[cardId];
  if (!card) return notRegisteredDialog(cardId);
  if (!card.active) return oldCardDialog(cardId);
  const open = openIn(card.studentId, today());
  const mins = open ? (now() - new Date(open.time)) / 60000 : null;
  if (open && mins < QUICK_MINUTES) return quickWarning(cardId, card.studentId, open);
  record(card.studentId, cardId, open ? 'out' : 'in');
}
function record(studentId, cardId, type) {
  const e = addEvent(studentId, cardId, type, 'scan');
  remember(e); select(e);
  showCheck(type, type === 'in' ? 'Clocked in' : 'Clocked out', e.name);
}
const remember = e => { recent = [e.rowId, ...recent.filter(id => id !== e.rowId)].slice(0, 8); };
function select(e) { selected = e.rowId; cancelHits = 0; showResult(e); }

const CHECK_COLORS = { in: '#16a34a', out: '#2563eb', reg: '#d97706' };
const TICK = '<polyline points="26,52 44,70 76,32" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>';
const BANG = '<path d="M50 24V58M50 74V75" stroke="#fff" stroke-width="12" stroke-linecap="round"/>';
function showCheck(type, label, name, note, ms = 2500) {
  clearTimeout(checkTimer);
  const box = $('check');
  box.innerHTML = `<svg viewBox="0 0 100 100" class="tick"><circle cx="50" cy="50" r="46" fill="${CHECK_COLORS[type]}"/>${type === 'reg' ? BANG : TICK}</svg>`;
  box.append(el('div', { class: 'cname' }, name), el('div', { class: 'clabel' }, label), note ? el('div', { class: 'cnote' }, note) : '');
  box.hidden = false;
  checkTimer = setTimeout(() => { box.hidden = true; }, ms);
}
function showResult(e) {
  clearTimeout(resultTimer);
  const what = e.type === 'in' ? 'clock in' : 'clock out';
  const kids = e.voided
    ? [el('div', { class: 'big' }, e.name), el('div', {}, `Cancelled: ${what} at ${fmtTime(e.time)}`),
       el('div', { class: 'row' }, button('Undo cancel (Enter)', () => undoCancel(e), 'primary'))]
    : [el('div', { class: 'big' }, e.name), el('div', {}, `Clocked ${e.type === 'in' ? 'IN' : 'OUT'} at ${fmtTime(e.time)}`),
       el('div', {}, `Not right? Press Backspace ${cancelHits ? `${3 - cancelHits} more` : '3 times'} to cancel.`),
       el('div', { class: 'bar' }, el('i', { style: `width:${cancelHits / 3 * 100}%` }))];
  $('result').replaceChildren(el('div', { class: `card ${e.voided ? 'bad' : e.type}` }, ...kids));
  resultTimer = setTimeout(clearResult, RESULT_SECONDS * 1000);
  drawRecent();
}
function showMessage(lines, cls) {
  clearTimeout(resultTimer); selected = null; cancelHits = 0;
  $('result').replaceChildren(el('div', { class: `card ${cls}` }, ...lines.map((t, i) => el('div', { class: i ? '' : 'big' }, t))));
  resultTimer = setTimeout(clearResult, RESULT_SECONDS * 1000);
  drawRecent();
}
function clearResult() { $('result').replaceChildren(); selected = null; cancelHits = 0; drawRecent(); }
function drawRecent() {
  $('recentHead').hidden = !recent.length;
  $('hint').textContent = recent.length
    ? 'Earlier scan wrong? Click it in the list, then press Backspace 3 times. To undo a cancel, click it and press Enter.' : '';
  $('recent').replaceChildren(...recent.map(id => {
    const e = byId(id);
    return el('li', { class: `${id === selected ? 'sel' : ''} ${e.voided ? 'voided' : ''}`, onclick: () => select(e) },
      `${fmtTime(e.time)}  ${e.name}: ${e.type.toUpperCase()}${e.voided ? ' (cancelled)' : ''}`);
  }));
}
function cancelHit() {
  const e = byId(selected);
  if (!e || e.voided) return;
  if (++cancelHits >= 3) { voidEvent(e); cancelHits = 0; }
  showResult(e);
}
function voidEvent(e) { e.voided = true; e.editedAt = new Date().toISOString(); delete db.closedDays[dayOf(e.time)]; save(); }
function undoCancel(e) {
  e.voided = false; e.editedAt = new Date().toISOString(); delete db.closedDays[dayOf(e.time)]; save();
  remember(e); select(e);
}
function quickWarning(cardId, studentId, open) {
  const name = fullName(db.students[studentId]);
  const out = () => { closeDialog(); record(studentId, cardId, 'out'); };
  const stay = () => {
    closeDialog();
    showMessage([name, `Still clocked IN since ${fmtTime(open.time)}. Nothing changed.`], 'in');
    showCheck('in', 'Still clocked in', name);
  };
  let left = QUICK_SECONDS;
  const count = el('p', { class: 'countdown' });
  const words = () => { count.textContent = `If you do nothing, you STAY clocked in (${left}).`; };
  words();
  openDialog(
    el('h2', {}, name),
    el('p', {}, `You clocked in at ${fmtTime(open.time)}, less than ${QUICK_MINUTES} minutes ago. Clock out now?`),
    el('div', { class: 'row' },
      button('Clock out (Enter)', out, 'primary'),
      button('Stay clocked in (Backspace or Esc)', stay),
      button('Cancel my clock in', () => { closeDialog(); voidEvent(open); remember(open); select(open); })),
    count);
  quick = { out, stay };
  // A walk-away must not block the line.
  const token = dialogToken, timer = setInterval(() => {
    if (token !== dialogToken) return clearInterval(timer);
    if (--left > 0) return words();
    clearInterval(timer); stay();
  }, 1000);
}

// ---------- dialogs ----------
function openDialog(...nodes) { quick = null; dialogToken++; $('dlg').replaceChildren(...nodes); if (!$('dlg').open) $('dlg').showModal(); }
function closeDialog() { quick = null; dialogToken++; if ($('dlg').open) $('dlg').close(); $('dlg').replaceChildren(); }
function autoClose(ms) { const t = dialogToken; setTimeout(() => { if (t === dialogToken && $('dlg').open) closeDialog(); }, ms); }
$('dlg').addEventListener('cancel', ev => { if (quick) { ev.preventDefault(); quick.stay(); } });
$('dlg').addEventListener('close', () => {
  if ($('dlg').open) return;
  const pending = quick; quick = null; $('dlg').replaceChildren();
  pending?.stay();
});

function studentSelect() {
  const list = Object.values(db.students).sort((a, b) => a.last.localeCompare(b.last));
  return el('select', {}, el('option', { value: '' }, 'Choose a student'),
    ...list.map(s => el('option', { value: s.id }, `${s.last}, ${s.preferred || s.first} (${s.gradYear})`)));
}
function notRegisteredDialog(cardId) {
  openDialog(el('h2', {}, 'Card not registered'),
    el('p', {}, `${cardId} is not registered to anyone yet. Nothing was clocked.`),
    el('div', { class: 'row' }, button('Register this card', () => registrationDialog(cardId), 'primary'), button('Close', closeDialog)));
  autoClose(30000);
}
function oldCardDialog(cardId) {
  const s = db.students[db.cards[cardId].studentId], now = activeCard(s.id);
  openDialog(el('h2', {}, 'Old card: not clocked'),
    el('p', {}, `This card belonged to ${fullName(s)}. Their current card is ${now || 'none'}.`),
    el('div', { class: 'row' },
      button('Make this their card again', () => { assignCard(cardId, s.id); closeDialog(); }),
      button('Return to unused cards', () => { delete db.cards[cardId]; save(); closeDialog(); }),
      button('Do nothing', closeDialog, 'primary')));
  autoClose(30000);
}
// Registration is its own action. It never clocks anyone in.
function registerFlow(cardId) {
  const card = db.cards[cardId];
  if (!card) return registrationDialog(cardId);
  const s = db.students[card.studentId];
  openDialog(el('h2', {}, `Card ${cardId}`),
    el('p', {}, card.active ? `This card belongs to ${fullName(s)}.` : `This is an old card of ${fullName(s)}.`),
    el('div', { class: 'row' },
      button('Give it to someone else', () => registrationDialog(cardId, `This card currently belongs to ${fullName(s)}. Registering it again moves it.`)),
      button('Return to unused cards', () => { delete db.cards[cardId]; save(); closeDialog(); showMessage([`Card ${cardId} is unused`], 'reg'); }),
      button('Cancel', closeDialog, 'primary')));
  autoClose(30000);
}
function registrationDialog(cardId, note) {
  const input = (name, extra = {}) => el('input', { name, autocomplete: 'off', ...extra });
  const form = el('form', {},
    el('label', {}, 'First name ', input('first', { required: '' })),
    el('label', {}, 'Last name ', input('last', { required: '' })),
    el('label', {}, 'Preferred name (optional) ', input('preferred')),
    el('label', {}, 'Graduation year ', input('gradYear', { required: '', type: 'number', min: '1900', max: '2100' })),
    el('label', {}, input('usePreferred', { type: 'checkbox' }), ' Use preferred name as first name in show programs'),
    el('div', { class: 'row' }, el('button', { class: 'primary' }, 'Register card'), button('Cancel', closeDialog)));
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    const f = form.elements, first = f.first.value.trim(), last = f.last.value.trim();
    if (!first || !last) return;
    form.querySelector('button.primary').disabled = true;
    const id = await newStudent({ first, last, preferred: f.preferred.value.trim(), gradYear: f.gradYear.value, usePreferred: f.usePreferred.checked });
    assignCard(cardId, id); closeDialog();
    registered(db.students[id], `Card ${cardId} is registered. Scan it again to clock in.`);
  });
  let rereg = null;
  if (Object.keys(db.students).length) {
    const sel = studentSelect();
    rereg = el('div', { class: 'rereg' }, 'Re-register this card for a student who is already registered:',
      el('div', { class: 'row' }, sel, button('Re-register', () => {
        if (!sel.value) return;
        const s = db.students[sel.value], had = activeCard(s.id);
        assignCard(cardId, s.id); closeDialog();
        registered(s, `Card ${cardId} is now their card.${had && had !== cardId ? ` Their old card ${had} no longer works.` : ''} Scan it again to clock in.`);
      })));
  }
  openDialog(el('h2', {}, `Register card ${cardId}`), note ? el('p', {}, note) : null, form, rereg);
}
function registered(student, text) {
  showMessage([fullName(student), 'NOT clocked in yet', text], 'warn');
  showCheck('reg', 'NOT clocked in yet', fullName(student), 'Registered. Scan your card again to clock in.', 6000);
}

// ---------- close out ----------
const toLocalTime = t => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const at = (day, hhmm) => new Date(`${day}T${hhmm}:00`);

function renderClose(day = today()) {
  const days = [...new Set([today(), ...db.events.map(e => dayOf(e.time))])].sort().reverse();
  const picker = el('select', { onchange: ev => renderClose(ev.target.value) },
    ...days.map(d => el('option', { value: d }, `${d}${db.closedDays[d] ? ' (closed)' : dayEvents(d).length ? ' (open)' : ' (no scans)'}`)));
  picker.value = day;
  const events = dayEvents(day), ids = [...new Set(events.map(e => e.studentId))];
  const here = ids.filter(id => openIn(id, day));
  const allTime = el('input', { type: 'time', value: day === today() ? toLocalTime(now()) : '' });

  const rows = ids.map(id => {
    const name = fullName(db.students[id]);
    const times = events.filter(e => e.studentId === id).map(e => el('div', { class: 'row' },
      `${e.type.toUpperCase()} ${fmtTime(e.time)} (${e.source})`,
      button('Edit', () => timeDialog(`Change ${e.type.toUpperCase()} time for ${name}`, day, toLocalTime(e.time), t => {
        e.time = t.toISOString(); e.source = 'manual'; e.editedAt = new Date().toISOString(); save();
      })),
      button('Remove', () => confirmDialog(`Remove ${e.type.toUpperCase()} ${fmtTime(e.time)} for ${name}?`, () => {
        e.voided = true; e.editedAt = new Date().toISOString(); delete db.closedDays[day]; save(); renderClose(day);
      }))));
    const open = openIn(id, day);
    const next = open ? 'out' : 'in';
    return el('tr', {}, el('td', {}, name), el('td', {}, open ? 'STILL HERE' : 'Left'), el('td', {}, ...times),
      el('td', {}, button(open ? 'Set leave time' : 'Add arrival', () =>
        timeDialog(`${open ? 'Leave' : 'Arrival'} time for ${name}`, day, '', t => addEvent(id, null, next, 'manual', t)))));
  });

  const pairProblem = ids.some(id => events.filter(e => e.studentId === id).some((e, i) => e.type !== (i % 2 ? 'out' : 'in')));
  const addSel = studentSelect();
  $('closeView').replaceChildren(
    el('div', { class: 'row' }, button('← Back to scanning', () => { registering = false; show('scan'); }, 'primary'), el('h2', {}, 'Close out'), picker, sessionChip(day)),
    el('div', { class: 'row' }, `${here.length} still here.`, 'Clock all of them out at', allTime,
      button('Clock all out', () => {
        if (!allTime.value || !here.length) return;
        const t = at(day, allTime.value);
        const late = here.filter(id => t < new Date(openIn(id, day).time).setSeconds(0, 0));
        if (late.length) return alertBar(`That time is before these arrivals: ${late.map(id => fullName(db.students[id])).join(', ')}`);
        alertBar('');
        here.forEach(id => addEvent(id, null, 'out', 'closeout', new Date(Math.max(t, Date.parse(openIn(id, day).time) + 1000)))); renderClose(day);
      })),
    el('table', {}, el('tr', {}, ...['Student', 'Status', 'Times', ''].map(h => el('th', {}, h))), ...rows),
    el('div', { class: 'row' }, 'Someone missing?', addSel, button('Add arrival', () => {
      const id = addSel.value;
      if (id) timeDialog(`Arrival time for ${fullName(db.students[id])}`, day, '', t => addEvent(id, null, openIn(id, day) ? 'out' : 'in', 'manual', t));
    })),
    pairProblem ? el('p', { class: 'card warn' }, 'Some times are out of order (two INs or two OUTs in a row). Fix them before closing.') : '',
    el('div', { class: 'row' }, button(db.closedDays[day] ? 'Day is closed' : 'Close this day', () => {
      if (here.length || pairProblem) return alertBar('Cannot close yet: someone is still here or times are out of order.');
      alertBar(''); db.closedDays[day] = new Date().toISOString(); save(); renderClose(day);
    }, 'primary')),
    el('div', { class: 'row' }, button('Download CSV (all events)', downloadCsv), button('Download full backup', async () =>
      download(`stagecraft-backup-${today()}.json`, JSON.stringify({ appVersion: VERSION, printedCards: await getPrinted(), ...db }, null, 2), 'application/json'))));
}
function timeDialog(title, day, value, done) {
  const input = el('input', { type: 'time', value });
  openDialog(el('h2', {}, title), el('p', {}, day), input, el('div', { class: 'row' },
    button('Save', () => { if (!input.value) return; done(at(day, input.value)); delete db.closedDays[day]; save(); closeDialog(); renderClose(day); }, 'primary'),
    button('Cancel', closeDialog)));
}
function confirmDialog(title, yes) {
  openDialog(el('h2', {}, title), el('div', { class: 'row' }, button('Yes', () => { closeDialog(); yes(); }), button('No', closeDialog, 'primary')));
}
function download(name, text, type) {
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function downloadCsv() {
  const cols = ['rowId', 'machineId', 'studentId', 'cardId', 'name', 'type', 'date', 'localTime', 'time', 'source', 'voided', 'editedAt', 'test'];
  const cell = v => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return `"${s.replaceAll('"', '""')}"`; };
  const lines = db.events.map(e => cols.map(c => cell(c === 'date' ? dayOf(e.time) : c === 'localTime' ? toLocalTime(e.time) : e[c])).join(','));
  download(`stagecraft-events-${today()}.csv`, [cols.join(','), ...lines].join('\n'), 'text/csv');
}

// ---------- home screen: work sessions and who is in ----------
const fmtDay = day => at(day, '12:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const openDays = () => [...new Set(db.events.filter(e => !e.voided).map(e => dayOf(e.time)))].filter(d => !db.closedDays[d]).sort();
function sessionChip(day) {
  const state = db.closedDays[day] ? 'closed' : !dayEvents(day).length ? 'none' : day === today() ? 'open' : 'stale';
  const text = state === 'none' ? `No scans yet for ${fmtDay(day)}` : `Work session ${fmtDay(day)} ${state === 'closed' ? 'closed' : 'open'}`;
  return el('button', { type: 'button', class: `chip ${state}`, onclick: ev => { ev.target.blur(); show('close', day); } }, text);
}
function drawHome() {
  if (!db) return;
  const days = [...new Set([...openDays(), today()])].sort();
  $('sessions').replaceChildren(...days.map(sessionChip));
  const here = [...new Set(dayEvents(today()).map(e => e.studentId))].map(id => openIn(id, today())).filter(Boolean)
    .sort((a, b) => a.time.localeCompare(b.time));
  $('hereHead').textContent = `Clocked in now (${here.length})`;
  $('here').replaceChildren(...here.map(e => el('li', {}, el('span', {}, fullName(db.students[e.studentId])), el('span', {}, `since ${fmtTime(e.time)}`))));
}

// ---------- developer testing: click the version number 5 times ----------
function drawTestBar() {
  const bar = $('testBar');
  bar.hidden = false;
  const input = el('input', { type: 'date', value: today() });
  input.addEventListener('change', () => {
    if (!input.value) return;
    const real = at(dayOf(Date.now()), '12:00');
    setTestDays(Math.round((at(input.value, '12:00') - real) / 86400000));
  });
  bar.replaceChildren(el('strong', {}, testDays ? `TESTING: pretending it is ${fmtDay(today())}` : 'Testing: pretend date'), input,
    button('Back to real date', () => { setTestDays(0); bar.hidden = true; }),
    button('Remove all test scans', () => confirmDialog(`Remove ${db.events.filter(e => e.test).length} scans made under a pretend date?`, () => {
      db.events = db.events.filter(e => !e.test);
      for (const d of Object.keys(db.closedDays)) if (!dayEvents(d).length) delete db.closedDays[d];
      recent = recent.filter(byId); clearResult(); save(); show('scan');
    })));
}
function setTestDays(n) {
  testDays = n; sessionStorage.setItem('testDays', n);
  recent = []; clearResult(); drawTestBar(); show('scan');
}
let verClicks = 0, verTimer;
$('ver').addEventListener('click', () => {
  clearTimeout(verTimer); verTimer = setTimeout(() => { verClicks = 0; }, 2000);
  if (++verClicks >= 5) { verClicks = 0; drawTestBar(); }
});

// ---------- views and keys ----------
function show(view, day) {
  holding = false; stopCamera();
  $('scanView').hidden = view !== 'scan'; $('closeView').hidden = view !== 'close';
  alertBar('');
  if (view === 'close') { registering = false; renderClose(day); }
  else drawHome();
  updateBanner();
}
function release() { if (holding) { holding = false; stopCamera(); } }

document.addEventListener('keydown', ev => {
  if (holding && ev.code === 'Space') ev.preventDefault(); // a focused button must not treat the hold as a click
  if (ev.repeat) return;
  if (quick) {
    if (ev.key === 'Escape') { ev.preventDefault(); return quick.stay(); }
    if (ev.key === 'Enter') { ev.preventDefault(); quick.out(); }
    else if (ev.key === 'Backspace') { ev.preventDefault(); quick.stay(); }
    return;
  }
  if ($('dlg').open || $('scanView').hidden) return;
  if (ev.code === 'Space') { ev.preventDefault(); holding = true; startCamera(); }
  else if (ev.key === 'Backspace') { ev.preventDefault(); cancelHit(); }
  else if (ev.key === 'Enter') { const e = byId(selected); if (e && e.voided) { ev.preventDefault(); undoCancel(e); } }
});
document.addEventListener('keyup', ev => { if (ev.code === 'Space' && holding) { ev.preventDefault(); release(); } });
window.addEventListener('blur', release);
document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });

$('navScan').onclick = ev => { ev.target.blur(); registering = false; show('scan'); };
$('navReg').onclick = ev => { ev.target.blur(); registering = true; show('scan'); };
$('navClose').onclick = ev => { ev.target.blur(); show('close'); };
$('regCancel').onclick = ev => { ev.target.blur(); registering = false; updateBanner(); };
$('ver').textContent = VERSION;
setInterval(drawHome, 30000);
loadDb().then(() => { if (testDays) drawTestBar(); show('scan'); });
