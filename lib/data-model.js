export const STATUS = {
  open: { label: 'Recorded at selected date', color: '#8bca9b' },
  ended: { label: 'Record ended by selected date', color: '#f5b578' },
  uncertain: { label: 'Competing / uncertain records', color: '#c2c8d7' },
  snapshot: { label: 'Current snapshot', color: '#8bca9b' },
};

export function dateAtAmsterdamMidnight(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const [year, month, day] = date.split('-').map(Number);
  const utc = Date.UTC(year, month - 1, day);
  if(new Date(utc).toISOString().slice(0,10)!==date)return NaN;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Amsterdam', hourCycle: 'h23', year: 'numeric',
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utc));
  const p = Object.fromEntries(parts.filter(x => x.type !== 'literal').map(x => [x.type, x.value]));
  const localAsUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return utc - (localAsUTC - utc);
}

export function parseTime(value, dateAllowed = false) {
  if (value == null || value === '') return { value: NaN, missing: true, valid: false };
  if (dateAllowed && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const ms = dateAtAmsterdamMidnight(value);
    return { value: ms, missing: false, valid: Number.isFinite(ms) };
  }
  // Registration datetimes without an explicit offset are uncertain, not guessed from the visitor's timezone.
  const explicitOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(String(value));
  const ms = explicitOffset ? Date.parse(value) : NaN;
  return { value: ms, missing: false, valid: Number.isFinite(ms) };
}

function rankVersion(a, b) {
  for (const field of ['tijdstip_registratie', 'lv_publicatiedatum']) {
    const av = parseTime(a.properties[field]).value;
    const bv = parseTime(b.properties[field]).value;
    const diff = (Number.isFinite(av) ? av : -Infinity) - (Number.isFinite(bv) ? bv : -Infinity);
    if (Number.isFinite(diff) && diff) return diff;
    if (Number.isFinite(av) !== Number.isFinite(bv)) return Number.isFinite(av) ? 1 : -1;
  }
  return String(a.properties.record_id).localeCompare(String(b.properties.record_id));
}

export function selectParkingRecords(features, options) {
  const { date, basis = 'version', includeEnded = true, type = 'all', source = 'bgt' } = options;
  const instant = dateAtAmsterdamMidnight(date);
  if (!Number.isFinite(instant)) return [];
  const grouped = new Map();
  for (const f of features) {
    const p = f.properties;
    if (p.source !== source) continue;
    const key = p.source + '|' + (p.object_id || p.record_id);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(f);
  }
  const result = [];
  for (const versions of grouped.values()) {
    versions.sort(rankVersion);
    let chosen, status, candidates = 1;
    if (source === 'municipal') {
      // A current snapshot never acquires an invented historical life span.
      chosen = versions.at(-1);
      status = 'snapshot';
    } else {
      const classified = versions.map(f => {
        const p = f.properties;
        const start = parseTime(p[basis === 'object' ? 'creation_date' : 'tijdstip_registratie'], basis === 'object');
        const end = parseTime(p[basis === 'object' ? 'termination_date' : 'eind_registratie'], basis === 'object');
        const created = parseTime(p.creation_date, true);
        const registered = parseTime(p.tijdstip_registratie);
        const isFuture = (created.valid && created.value > instant) ||
          (start.valid && start.value > instant) ||
          (basis === 'object' && registered.valid && registered.value > instant);
        const validEnd = end.missing || (end.valid && (!start.valid || end.value >= start.value));
        return { f, start, end, future: isFuture,
          open: !isFuture && start.valid && validEnd && (end.missing || end.value > instant),
          ended: !isFuture && start.valid && end.valid && validEnd && end.value <= instant,
          unknown: !isFuture && (!start.valid || !validEnd) };
      });
      const active = classified.filter(x => x.open).sort((a,b) => rankVersion(a.f,b.f));
      const activeWinner = active.at(-1);
      if (activeWinner?.f.properties.is_parking_version !== false && activeWinner) {
        chosen = activeWinner.f;
        const competing = basis==='object' ? active.filter(x=>
          x.f.properties.tijdstip_registratie===activeWinner.f.properties.tijdstip_registratie &&
          x.f.properties.eind_registratie===activeWinner.f.properties.eind_registratie) : active;
        candidates = new Set(competing.map(x=>x.f.properties.equivalence_key||x.f.properties.record_id)).size;
        status = candidates > 1 ? 'uncertain' : 'open';
      } else {
        const unknown = classified.filter(x => x.unknown && x.f.properties.is_parking_version !== false);
        const ended = classified.filter(x => x.ended && x.f.properties.is_parking_version !== false)
          .sort((a,b) => a.end.value - b.end.value || rankVersion(a.f,b.f));
        if (unknown.length && !activeWinner) {
          chosen = unknown.at(-1).f;
          status = 'uncertain';
          candidates = unknown.length;
        } else if (includeEnded && ended.length) {
          chosen = ended.at(-1).f;
          status = 'ended';
        }
      }
    }
    if (!chosen || (type !== 'all' && chosen.properties.parking_type !== type)) continue;
    result.push({ ...chosen, properties: { ...chosen.properties,
      display_status: status, candidate_count: candidates,
      available_version_count: versions.length, date_basis: source === 'municipal' ? 'snapshot' : basis,
    } });
  }
  return result;
}

export function featureBounds(feature) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  function visit(c) {
    if (typeof c[0] === 'number') {
      minX = Math.min(minX, c[0]); maxX = Math.max(maxX, c[0]);
      minY = Math.min(minY, c[1]); maxY = Math.max(maxY, c[1]);
    } else for (const v of c) visit(v);
  }
  visit(feature.geometry.coordinates);
  return [[minX, minY], [maxX, maxY]];
}

export function featureCenter(f) {
  if (Number.isFinite(f.properties.label_lng) && Number.isFinite(f.properties.label_lat)) {
    return [f.properties.label_lng, f.properties.label_lat];
  }
  const [[x0,y0],[x1,y1]] = featureBounds(f);
  return [(x0+x1)/2,(y0+y1)/2];
}

export function prettyDate(value, withTime = false) {
  if (!value) return 'Not recorded';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const t = dateAtAmsterdamMidnight(value);
    return new Intl.DateTimeFormat('en-GB', { timeZone:'Europe/Amsterdam', day:'numeric', month:'short', year:'numeric' }).format(t);
  }
  const parsed = parseTime(value);
  if (!parsed.valid) return String(value) + ' (offset unknown)';
  return new Intl.DateTimeFormat('en-GB', { timeZone:'Europe/Amsterdam', day:'numeric', month:'short', year:'numeric',
    ...(withTime ? {hour:'2-digit',minute:'2-digit',timeZoneName:'short'} : {}) }).format(parsed.value);
}

export function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
