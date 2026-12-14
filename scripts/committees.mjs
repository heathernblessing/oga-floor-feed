// Collects each day's Ohio House and Senate committee hearings: agenda bills,
// committee membership, and official committee roll calls. Saves
// data/committees/<M-D-YYYY>.json for the Floor Feed page.
//
//   node scripts/committees.mjs [M-D-YYYY]   (defaults to today in Ohio)
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const GA = process.env.GA || '136';
const LEG = 'https://www.legislature.ohio.gov';
const OC = 'https://ohiochannel.org/api/public/';
const SITE = { House: 'https://ohiohouse.gov', Senate: 'https://ohiosenate.gov' };
const UA = { 'User-Agent': 'OGAFloorFeed/1.0 (+https://github.com/heathernblessing/oga-floor-feed)' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const today = () => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date());
  const g = t => p.find(x => x.type === t).value;
  return `${g('month')}-${g('day')}-${g('year')}`;
};
const date = (process.argv[2] || process.env.SESSION_DATE || '').trim() || today();
if (!/^\d{1,2}-\d{1,2}-\d{4}$/.test(date)) { console.error('Bad date', date); process.exit(1); }
const [dm, dd, dy] = date.split('-').map(Number);
const longDate = `${MONTHS[dm - 1]} ${dd}, ${dy}`;

const decode = s => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&#x27;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const text = html => decode(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const lines = html => decode(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]*>/g, '\n')).split('\n').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);

async function get(url, type = 'text') {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return type === 'json' ? r.json() : r.text();
}

function parseVotes(html) {
  const start = html.indexOf('legislation-votes-table');
  if (start < 0) return [];
  return html.slice(start).split(/<th[^>]*class="[^"]*date-cell[^"]*"[^>]*>/i).slice(1).map(part => {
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

// Committee member pages list "Name / District N | R / Chair"
function parseMembers(html) {
  const L = lines(html), out = [];
  for (let i = 1; i < L.length; i++) {
    const m = L[i].match(/^District\s+(\d{1,2})(?:\s*\|?\s*([A-Z]))?$/);
    if (!m) continue;
    let party = m[2] || null, j = i + 1;
    if (!party && /^[A-Z]$/.test(L[j] || '')) { party = L[j]; j++; }   // House pages put the party on its own line
    const role = (L[j] || '').match(/^(Chair|Vice Chair|Ranking Member)$/);
    out.push({ name: L[i - 1], district: +m[1], party, role: role ? role[1] : null });
  }
  return out;
}

const BILLRE = /(Sub\.\s*)?([HS])\.\s*(B|J\.\s*R|C\.\s*R|R)\.\s*No\.\s*(\d{1,4})/g;
function codeFrom(m) {
  const kind = m[3].replace(/[.\s]/g, '').toUpperCase();
  return m[2].toLowerCase() + ({ B: 'b', JR: 'jr', CR: 'cr', R: 'r' }[kind] || 'b') + m[4];
}

// Meetings page: "December 15, 2026 / 9:30 AM / H. B. No. 849, Sub. S. B. No. 321"
function parseMeetings(html) {
  const L = lines(html), out = [];
  for (let i = 0; i < L.length; i++) {
    if (L[i] !== longDate) continue;
    const time = /^\d{1,2}:\d{2}\s*[AP]M$/i.test(L[i + 1] || '') ? L[i + 1] : null;
    const agenda = [];
    for (let k = i + 1; k < L.length && !/^(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, \d{4}$/.test(L[k]); k++) {
      for (const m of L[k].matchAll(BILLRE)) { const c = codeFrom(m); if (!agenda.includes(c)) agenda.push(c); }
    }
    out.push({ time, agenda });
  }
  return out;
}

const slugOf = handle => handle.replace(/^ohio-(house|senate)-/, '').replace(/-committee$/, '');

async function hearingsForDay() {
  const found = new Map();
  const add = (handle, name, chamber, programId, start) => {
    if (!handle || !/committee/.test(handle) || !/^ohio-(house|senate)-/.test(handle)) return;
    const c = chamber || (handle.startsWith('ohio-house-') ? 'House' : 'Senate');
    const prev = found.get(handle);
    found.set(handle, { handle, name: name || prev?.name, chamber: c[0] + c.slice(1).toLowerCase(), programIds: [...new Set([...(prev?.programIds || []), programId].filter(Boolean))], starts: [...new Set([...(prev?.starts || []), start].filter(Boolean))] });
  };
  for (const path of ['streaming/streams/todays-scheduled-streams', 'streaming/streams/scheduled-streams']) {
    try {
      const j = await get(OC + path, 'json');
      for (const s of (Array.isArray(j) ? j : j.records || [])) {
        const st = (s.startTime || '').slice(0, 10);
        if (!st) continue;
        const [y, m, d] = st.split('-').map(Number);
        if (y !== dy || m !== dm || d !== dd) continue;
        const ch = s.channel || {};
        add(ch.handle, (ch.effectiveName || s.fullName || '').replace(/\s*-\s*\d{1,2}-\d{1,2}-\d{4}.*$/, ''), ch.series?.chamber, s.program?.id, s.startTime);
      }
    } catch (e) { console.warn(path, e.message); }
  }
  try {
    const j = await get(OC + 'programming/programs/lastTwoWeeksRecentPrograms', 'json');
    for (const p of (Array.isArray(j) ? j : j.records || [])) {
      const h = p.fullNameHandle || '';
      const m = h.match(/^(ohio-(?:house|senate)-.*committee.*?)-(\d{1,2})-(\d{1,2})-(\d{4})/);
      if (!m || +m[2] !== dm || +m[3] !== dd || +m[4] !== dy) continue;
      add(m[1], (p.fullName || '').replace(/\s*-\s*\d{1,2}-\d{1,2}-\d{4}.*$/, ''), null, p.id, null);
    }
  } catch (e) { console.warn('recent programs:', e.message); }
  return [...found.values()];
}

const file = `data/committees/${date}.json`;
let prev = { committees: {} };
try { prev = JSON.parse(await readFile(file, 'utf8')); } catch {}

const hearings = await hearingsForDay();
if (!hearings.length) { console.log(`No committee hearings found for ${date}.`); process.exit(0); }
console.log(`${hearings.length} committee hearings on ${date}`);

const out = { date, ga: GA, updated: new Date().toISOString(), committees: {} };
for (const h of hearings) {
  const old = prev.committees?.[h.handle] || {};
  const c = { ...h, slug: slugOf(h.handle), meetings: old.meetings || null, members: old.members || null, votes: old.votes || {} };
  const site = SITE[c.chamber];
  if (site) {
    if (!c.members?.length) { try { c.members = parseMembers(await get(`${site}/committees/${c.slug}`)); } catch (e) { console.warn(c.handle, 'members', e.message); } }
    if (!c.meetings?.length || !c.meetings.some(m => m.agenda.length)) { try { c.meetings = parseMeetings(await get(`${site}/committees/${c.slug}/meetings`)); } catch (e) { console.warn(c.handle, 'meetings', e.message); } }
  }
  const agenda = [...new Set((c.meetings || []).flatMap(m => m.agenda))];
  // Only look for committee votes from a hearing's start until 10 hours later (or any time for past dates).
  const nowET = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const isToday = date === today();
  const starts = (c.starts || []).map(s => { const m = String(s).match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null; }).filter(Boolean);
  const inWindow = !isToday || !starts.length || starts.some(s => nowET >= s && nowET - s < 10 * 3600e3);
  if (!inWindow) { out.committees[h.handle] = c; continue; }
  for (const bill of agenda) {
    if (c.votes[bill]?.length) continue;
    await new Promise(r => setTimeout(r, 700));
    try {
      const votes = parseVotes(await get(`${LEG}/legislation/${GA}/${bill}/votes`))
        .filter(v => v.date === date && v.chamber === c.chamber && /favorable|unfavorable|committee|report|recommend/i.test(v.result));
      if (votes.length) { c.votes[bill] = votes; console.log(`${c.handle} ${bill}: ${votes.map(v => `${v.result} ${v.yeas}-${v.nays}`).join('; ')}`); }
    } catch (e) { console.warn(c.handle, bill, e.message); }
  }
  out.committees[h.handle] = c;
}

await mkdir('data/committees', { recursive: true });
const strip = o => JSON.stringify(o.committees);
if (strip(out) !== strip(prev)) { await writeFile(file, JSON.stringify(out, null, 1) + '\n'); console.log(`Saved ${file}`); }
else console.log('No changes.');
