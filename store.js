// All clock data lives in one object, saved after every change.
// Printed-card marks live under their own key so the card page and the clock page never overwrite each other.
const KEY = 'stagecraft', PRINTED_KEY = 'stagecraft_printed';
const hasChrome = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
let db, saveChain = Promise.resolve();

async function readStore(key) {
  return hasChrome ? (await chrome.storage.local.get(key))[key] : JSON.parse(localStorage.getItem(key) || 'null');
}
async function writeStore(key, value) {
  if (hasChrome) await chrome.storage.local.set({ [key]: value });
  else localStorage.setItem(key, JSON.stringify(value));
}
const readDb = () => readStore(KEY);
const getPrinted = async () => (await readStore(PRINTED_KEY)) || [];
const setPrinted = list => writeStore(PRINTED_KEY, list);

const blank = () => ({ machineId: 'M-' + crypto.randomUUID().slice(0, 8), students: {}, cards: {}, events: [], closedDays: {} });

async function loadDb() {
  const raw = await readDb();
  db = raw || blank();
  if (!raw) await save();
}
function save() {
  const copy = JSON.parse(JSON.stringify(db));
  saveChain = saveChain.catch(() => {}).then(() => writeStore(KEY, copy));
  saveChain.catch(() => alertBar('SAVE FAILED. Do not close this tab. Download a backup.'));
  if (typeof drawHome === 'function') drawHome();
  return saveChain;
}

// Developer testing: pretend it is another day. Lasts only as long as the tab.
let testDays = typeof sessionStorage !== 'undefined' ? +sessionStorage.getItem('testDays') || 0 : 0;
const now = () => { const d = new Date(); d.setDate(d.getDate() + testDays); return d; };

const dayOf = d => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const today = () => dayOf(now());
const fmtTime = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fullName = s => `${s.preferred || s.first} ${s.last}`;

function dayEvents(day, studentId) {
  return db.events.filter(e => !e.voided && dayOf(e.time) === day && (!studentId || e.studentId === studentId))
    .sort((a, b) => a.time.localeCompare(b.time));
}
// Status is per day, so a missed clock out never flips the next day's scans.
function openIn(studentId, day) {
  const last = dayEvents(day, studentId).at(-1);
  return last && last.type === 'in' ? last : null;
}
function addEvent(studentId, cardId, type, source, time = now()) {
  const e = { rowId: crypto.randomUUID(), machineId: db.machineId, studentId, cardId, name: fullName(db.students[studentId]),
    type, time: new Date(time).toISOString(), source, voided: false, editedAt: null };
  if (testDays) e.test = true;
  db.events.push(e);
  delete db.closedDays[dayOf(e.time)];
  save();
  return e;
}
async function newStudent(info) {
  const registered = new Date().toISOString();
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${info.first}|${info.last}|${registered}`));
  const id = 'S-' + [...new Uint8Array(bytes)].slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join('');
  db.students[id] = { id, ...info, registered };
  return id;
}
// One active card per student. The previous one is remembered as replaced.
function assignCard(cardId, studentId) {
  for (const c of Object.values(db.cards)) if (c.studentId === studentId) c.active = false;
  db.cards[cardId] = { studentId, active: true };
  save();
}
const activeCard = studentId => Object.keys(db.cards).find(id => db.cards[id].studentId === studentId && db.cards[id].active);
