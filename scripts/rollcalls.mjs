// Collects official Ohio Senate or House floor roll calls for one session day and
// saves them as JSON for the Floor Feed page. Run by .github/workflows/rollcalls.yml.
//
//   node scripts/rollcalls.mjs [M-D-YYYY]               (Senate; defaults to today in Ohio)
//   CHAMBER=house node scripts/rollcalls.mjs [M-D-YYYY] (House)
//
// Bills come from The Ohio Channel's session markers and captions for that day;
// votes come from each bill's page on legislature.ohio.gov.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const GA = process.env.GA || '136';
const CHAMBERS = {
  senate: { name: 'Senate', program: 'ohio-senate-', dir: 'data/rollcalls', directory: 'senate-directory', roster: 'data/senators.json', rosterKey: 'senators', min: 30 },
  house: { name: 'House', program: 'ohio-house-of-representatives-', dir: 'data/house/rollcalls', directory: 'house-directory', roster: 'data/representatives.json', rosterKey: 'representatives', min: 90 },
};
const CH = CHAMBERS[(process.env.CHAMBER || 'senate').toLowerCase()];
if (!CH) { console.error('Unknown CHAMBER', process.env.CHAMBER); process.exit(1); }
const LEG = 'https://www.legislature.ohio.gov';
const OC = 'https://ohiochannel.org/api/public/';
const UA = { 'User-Agent': 'SenateFloorFeed/1.0 (+https://github.com/heathernblessing/senate-feed)' };

const today = () => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date());
  const g = t => p.find(x => x.type === t).value;
  return `${g('month')}-${g('day')}-${g('year')}`;
};
const date = (process.argv[2] || process.env.SESSION_DATE || '').trim() || today();
if (!/^\d{1,2}-\d{1,2}-\d{4}$/.test(date)) { console.error('Bad date', date); process.exit(1); }

const decode = s => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&#x27;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const text = html => decode(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

async function get(url, type = 'text') {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return type === 'json' ? r.json() : r.text();
}

function parseVotes(html) {
  const start = html.indexOf('legislation-votes-table');
  if (start < 0) return [];
  const parts = html.slice(start).split(/<th[^>]*class="[^"]*date-cell[^"]*"[^>]*>/i).slice(1);
  return parts.map(part => {
    const d = text(part.slice(0, part.indexOf('</th>')));
    const cell = cls => { const m = part.match(new RegExp(`<td[^>]*class="[^"]*${cls}[^"]*"[^>]*>([\\s\\S]*?)</td>`, 'i')); return m ? text(m[1]) : ''; };
    const lists = {};
    const i = part.indexOf('vote-breakdown"');
    for (const sec of (i >= 0 ? part.slice(i) : '').split(/<h3[^>]*>/i).slice(1)) {
      const label = text(sec.slice(0, sec.indexOf('</h3>')));
      const end = sec.indexOf('</table>');
      const names = [...(end >= 0 ? sec.slice(0, end) : '').matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => text(m[1])).filter(Boolean);
      lists[label] = names.map(n => { const m = n.match(/^(.*?)\s*\(([A-Z])\)\s*$/); return m ? { name: m[1], party: m[2] } : { name: n, party: null }; });
    }
    return { date: d, chamber: cell('chamber-cell'), result: cell('result-cell'), yeas: +((part.match(/Yeas:\s*(\d+)/i) || [])[1] ?? NaN), nays: +((part.match(/Nays:\s*(\d+)/i) || [])[1] ?? NaN), lists };
  }).filter(v => v.date);
}

function parseMembers(html) {
  const t = text(html), out = [], seen = new Set();
  const re = /([A-Z][A-Za-z.'\-, ]+?)\s+District\s+(\d{1,2})\s*\|\s*([A-Z])\b/g;
  let m;
  while ((m = re.exec(t))) {
    if (seen.has(+m[2])) continue;
    seen.add(+m[2]);
    out.push({ name: m[1].replace(/^.*\b(?:DIRECTORY|Directory|SENATE|Senate|HOUSE|House|REPRESENTATIVES|Representatives)\s+/, '').trim(), district: +m[2], party: m[3] });
  }
  return out;
}

const TYPE = { SENATE_BILL: 'sb', HOUSE_BILL: 'hb', SENATE_JOINT_RESOLUTION: 'sjr', HOUSE_JOINT_RESOLUTION: 'hjr', SENATE_CONCURRENT_RESOLUTION: 'scr', HOUSE_CONCURRENT_RESOLUTION: 'hcr', SENATE_RESOLUTION: 'sr', HOUSE_RESOLUTION: 'hr' };
const BILL = /\b(Senate|House)\s+(Bill|Joint Resolution|Concurrent Resolution)\s+(?:number\s+|no\.?\s*)?(\d{1,4})\b/gi;

async function billsForDay() {
  let program;
  try { program = await get(`${OC}programming/programs/handle/${CH.program}${date}`, 'json'); }
  catch { return { program: null, bills: [] }; }
  const bills = new Set();
  try {
    const mk = await get(`${OC}programming/markers/findByProgramId?programId=${program.id}`, 'json');
    const walk = a => { for (const x of a || []) { if (x.legislationNumber) { const t = TYPE[x.legislationType]; if (t) bills.add(t + x.legislationNumber); } walk(x.children); } };
    walk(mk.records || mk);
  } catch (e) { console.warn('markers:', e.message); }
  try {
    const cap = await get(`${OC}programming/captions/findByProgramId?programId=${program.id}`, 'json');
    const full = (cap.records || []).map(r => r.text).join(' ');
    const counts = {};
    for (const m of full.matchAll(BILL)) {
      const kind = { bill: 'b', 'joint resolution': 'jr', 'concurrent resolution': 'cr' }[m[2].toLowerCase()];
      const code = m[1][0].toLowerCase() + kind + m[3];
      counts[code] = (counts[code] || 0) + 1;
    }
    for (const [c, n] of Object.entries(counts)) if (n >= 2) bills.add(c);
  } catch (e) { console.warn('captions:', e.message); }
  return { program, bills: [...bills] };
}

const file = `${CH.dir}/${date}.json`;
let prev = { bills: {} };
try { prev = JSON.parse(await readFile(file, 'utf8')); } catch {}

const { program, bills } = await billsForDay();
if (!program) { console.log(`No Ohio Channel ${CH.name} program for ${date}; nothing to do.`); process.exit(0); }
console.log(`Program ${program.id}; bills to check: ${bills.join(', ') || '(none yet)'}`);

const out = { date, ga: GA, programId: program.id, updated: new Date().toISOString(), bills: { ...prev.bills } };
for (const bill of bills) {
  try {
    const votes = parseVotes(await get(`${LEG}/legislation/${GA}/${bill}/votes`))
      .filter(v => v.date === date && v.chamber === CH.name && !/favorable|committee/i.test(v.result));
    if (votes.length) { out.bills[bill] = votes; console.log(`${bill}: ${votes.map(v => `${v.result} ${v.yeas}-${v.nays}`).join('; ')}`); }
  } catch (e) { console.warn(bill, e.message); }
}

await mkdir(CH.dir, { recursive: true });
const changed = JSON.stringify(prev.bills) !== JSON.stringify(out.bills);
if (changed || !prev.programId) await writeFile(file, JSON.stringify(out, null, 1) + '\n');
console.log(changed ? `Saved ${Object.keys(out.bills).length} bills to ${file}` : 'No new roll calls.');

try {
  const members = parseMembers(await get(`${LEG}/members/${CH.directory}`));
  if (members.length >= CH.min) {
    const s = JSON.stringify({ updated: date, [CH.rosterKey]: members }, null, 1) + '\n';
    let old = ''; try { old = await readFile(CH.roster, 'utf8'); } catch {}
    if (old.replace(/"updated":[^,]*,/, '') !== s.replace(/"updated":[^,]*,/, '')) await writeFile(CH.roster, s);
  } else console.warn(`${CH.rosterKey}: found only ${members.length} on the directory page; not saved.`);
} catch (e) { console.warn(`${CH.rosterKey}:`, e.message); }
