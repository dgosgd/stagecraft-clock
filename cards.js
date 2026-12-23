const $ = id => document.getElementById(id);
function alertBar(msg) { console.error(msg); }
const label = n => 'SC-' + String(n).padStart(6, '0');
const numOf = id => { const m = /^SC-(\d{6})$/.exec(id); return m ? +m[1] : 0; };
let printed = new Set(), registered = new Set(), current = [], pending = [];
const used = n => printed.has(n) || registered.has(n);

function rangesText(set) {
  const nums = [...set].sort((a, b) => a - b), out = [];
  for (let i = 0; i < nums.length;) {
    let j = i; while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    out.push(i === j ? label(nums[i]) : `${label(nums[i])} to ${label(nums[j])}`); i = j + 1;
  }
  return out.join(', ');
}
function batch() {
  const count = Math.min(100, Math.max(1, +$('count').value || 1));
  const startVal = +$('start').value, start = startVal >= 1 ? Math.floor(startVal) : 1;
  const skip = $('skip').checked || !startVal; // no start number means "the next unprinted ones"
  const out = [];
  for (let n = start; out.length < count && n < 1000000; n++) if (!(skip && used(n))) out.push(n);
  return out;
}
function draw() {
  current = batch();
  const all = new Set([...printed, ...registered]);
  $('status').textContent = all.size ? `Printed or registered so far: ${rangesText(all)}` : 'No cards printed yet.';
  $('range').textContent = `This batch: ${label(current[0])} to ${label(current.at(-1))} (${current.length} cards)`;
  const dup = current.filter(used).length;
  $('warn').textContent = dup ? `${dup} of these were already printed or registered. Two cards with the same number count as the same card.` : '';
  let html = '';
  for (const [i, n] of current.entries()) {
    if (i % 4 === 0) html += '<div class="sheet">';
    const id = label(n), qr = qrcode(0, 'Q'); qr.addData(id); qr.make();
    html += `<div class="card">${used(n) ? '<span class="badge noprint">printed before</span>' : ''}<div class="lines"><div>First / preferred</div><div>Last</div></div>
      ${qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true })}<p>${id}</p></div>`;
    if (i % 4 === 3 || i === current.length - 1) html += '</div>';
  }
  $('cards').innerHTML = html;
}
async function mark(list) {
  list.forEach(n => printed.add(n));
  await setPrinted([...printed].sort((a, b) => a - b));
  pending = []; $('confirm').hidden = true;
  draw();
}
$('print').onclick = () => { pending = current.slice(); window.print(); };
window.addEventListener('afterprint', () => {
  if (!pending.length) return;
  $('confirmText').textContent = `Did ${label(pending[0])} to ${label(pending.at(-1))} print correctly?`;
  $('confirm').hidden = false;
});
$('yes').onclick = () => mark(pending);
$('no').onclick = () => { pending = []; $('confirm').hidden = true; };
$('markNow').onclick = () => mark(current);
for (const id of ['count', 'start', 'skip']) $(id).oninput = draw;
$('ver').textContent = VERSION;

(async () => {
  printed = new Set(await getPrinted());
  const raw = await readDb();
  registered = new Set(Object.keys(raw?.cards || {}).map(numOf).filter(Boolean));
  draw();
})();
