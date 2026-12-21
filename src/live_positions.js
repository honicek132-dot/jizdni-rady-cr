// Živé polohy vozidel a zpoždění v ČR (GTFS-Realtime Protobuf bez externích závislostí)
// Zdroje (otevřená data bez API klíče):
//  - IDZK (Zlínský kraj – KOVED, CC BY 4.0): https://datahub.idzk.cz/gtfs-rt/
//  - PID (Praha a Středočeský kraj – Golemio): https://api.golemio.cz/v2/vehiclepositions/gtfsrt/
//  - IDS JMK (Jihomoravský kraj a Brno – KORDIS): https://content.idsjmk.cz/kestazeni/gtfsReal.dat
//  - Vlaky ČR (CZPTT GTFS-RT): https://motis.obehy.cz/get-feeds/cz-czptt-gtfs-rt.pb

const FEEDS = [
  {
    id: 'idzk',
    nazev: 'IDZK – Zlínský kraj',
    kraj: 'Zlínský kraj',
    vehicleUrl: 'https://datahub.idzk.cz/gtfs-rt/vehicle_positions.pb',
    tripUrl: 'https://datahub.idzk.cz/gtfs-rt/trip_updates.pb',
    atribuce: 'KOVED (CC BY 4.0)'
  },
  {
    id: 'pid',
    nazev: 'PID – Praha a Středočeský kraj',
    kraj: 'Hlavní město Praha',
    vehicleUrl: 'https://api.golemio.cz/v2/vehiclepositions/gtfsrt/vehicle_positions.pb',
    tripUrl: 'https://api.golemio.cz/v2/vehiclepositions/gtfsrt/trip_updates.pb',
    atribuce: 'PID / Golemio'
  },
  {
    id: 'idsjmk',
    nazev: 'IDS JMK – Brno a Jihomoravský kraj',
    kraj: 'Jihomoravský kraj',
    vehicleUrl: 'https://content.idsjmk.cz/kestazeni/gtfsReal.dat',
    tripUrl: '',
    atribuce: 'KORDIS JMK'
  },
  {
    id: 'vlaky',
    nazev: 'Vlaky ČR (GTFS-RT)',
    kraj: 'Celá ČR',
    vehicleUrl: 'https://motis.obehy.cz/get-feeds/cz-czptt-gtfs-rt.pb',
    tripUrl: '',
    atribuce: 'CZPTT GTFS-RT'
  }
];

// ============================================================
// Lehký zero-dependency Protobuf wire reader pro GTFS Realtime
// ============================================================

function readVarint(buf, pos) {
  let result = 0;
  let shift = 0;
  let p = pos;
  while (p < buf.length) {
    const b = buf[p++];
    if (shift < 35) result += (b & 0x7f) * Math.pow(2, shift);
    if ((b & 0x80) === 0) return { val: result, pos: p };
    shift += 7;
  }
  return { val: result, pos: p };
}

function readSignedInt32(val) {
  return val > 0x7fffffff ? val - 0x100000000 : val;
}

function parseFields(buf, start, end) {
  const fields = [];
  let pos = start;
  while (pos < end) {
    const tagRes = readVarint(buf, pos);
    pos = tagRes.pos;
    const fieldNum = Math.floor(tagRes.val / 8);
    const wireType = tagRes.val & 7;
    if (fieldNum <= 0) break;

    if (wireType === 0) {
      const v = readVarint(buf, pos);
      pos = v.pos;
      fields.push({ f: fieldNum, w: 0, v: v.val });
    } else if (wireType === 1) {
      if (pos + 8 > end) break;
      fields.push({ f: fieldNum, w: 1, v: buf.readDoubleLE(pos) });
      pos += 8;
    } else if (wireType === 2) {
      const lenRes = readVarint(buf, pos);
      pos = lenRes.pos;
      const len = lenRes.val;
      if (len < 0 || pos + len > end) break;
      fields.push({ f: fieldNum, w: 2, s: pos, e: pos + len });
      pos += len;
    } else if (wireType === 5) {
      if (pos + 4 > end) break;
      fields.push({ f: fieldNum, w: 5, v: buf.readFloatLE(pos) });
      pos += 4;
    } else {
      break;
    }
  }
  return fields;
}

function decodeStr(buf, fld) {
  return buf.toString('utf8', fld.s, fld.e);
}

function decodeTripDescriptor(buf, s, e) {
  const out = { tripId: '', routeId: '', startTime: '', startDate: '' };
  for (const fld of parseFields(buf, s, e)) {
    if (fld.f === 1 && fld.w === 2) out.tripId = decodeStr(buf, fld);
    else if (fld.f === 2 && fld.w === 2) out.startTime = decodeStr(buf, fld);
    else if (fld.f === 3 && fld.w === 2) out.startDate = decodeStr(buf, fld);
    else if (fld.f === 5 && fld.w === 2) out.routeId = decodeStr(buf, fld);
  }
  return out;
}

function decodeVehicleDescriptor(buf, s, e) {
  const out = { id: '', label: '', licensePlate: '' };
  for (const fld of parseFields(buf, s, e)) {
    if (fld.f === 1 && fld.w === 2) out.id = decodeStr(buf, fld);
    else if (fld.f === 2 && fld.w === 2) out.label = decodeStr(buf, fld);
    else if (fld.f === 3 && fld.w === 2) out.licensePlate = decodeStr(buf, fld);
  }
  return out;
}

function decodePosition(buf, s, e) {
  const out = { lat: null, lon: null, bearing: null, speed: null };
  for (const fld of parseFields(buf, s, e)) {
    if (fld.f === 1 && fld.w === 5) out.lat = fld.v;
    else if (fld.f === 2 && fld.w === 5) out.lon = fld.v;
    else if (fld.f === 3 && fld.w === 5) out.bearing = fld.v;
    else if (fld.f === 5 && fld.w === 5) out.speed = fld.v;
  }
  return out;
}

function decodeTripUpdate(buf, s, e) {
  const out = { trip: {}, vehicle: {}, delay: null };
  for (const fld of parseFields(buf, s, e)) {
    if (fld.f === 1 && fld.w === 2) out.trip = decodeTripDescriptor(buf, fld.s, fld.e);
    else if (fld.f === 3 && fld.w === 2) out.vehicle = decodeVehicleDescriptor(buf, fld.s, fld.e);
    else if (fld.f === 5 && fld.w === 0) out.delay = readSignedInt32(fld.v);
    else if (fld.f === 2 && fld.w === 2 && out.delay === null) {
      // StopTimeUpdate: field 2 = arrival (delay=1), field 3 = departure (delay=1)
      for (const sf of parseFields(buf, fld.s, fld.e)) {
        if ((sf.f === 2 || sf.f === 3) && sf.w === 2) {
          for (const ev of parseFields(buf, sf.s, sf.e)) {
            if (ev.f === 1 && ev.w === 0) {
              out.delay = readSignedInt32(ev.v);
              break;
            }
          }
          if (out.delay !== null) break;
        }
      }
    }
  }
  return out;
}

function decodeVehiclePosition(buf, s, e) {
  const out = { trip: {}, vehicle: {}, position: {}, timestamp: 0, stopId: '', currentStopSeq: 0, currentStatus: -1 };
  for (const fld of parseFields(buf, s, e)) {
    if (fld.f === 1 && fld.w === 2) out.trip = decodeTripDescriptor(buf, fld.s, fld.e);
    else if (fld.f === 2 && fld.w === 2) out.position = decodePosition(buf, fld.s, fld.e);
    else if (fld.f === 3 && fld.w === 0) out.currentStopSeq = fld.v;
    else if (fld.f === 4 && fld.w === 0) out.currentStatus = fld.v;
    else if (fld.f === 5 && fld.w === 0) out.timestamp = fld.v;
    else if (fld.f === 7 && fld.w === 2) out.stopId = decodeStr(buf, fld);
    else if (fld.f === 8 && fld.w === 2) out.vehicle = decodeVehicleDescriptor(buf, fld.s, fld.e);
  }
  return out;
}

function decodeTranslatedString(buf, s, e) {
  let best = '';
  for (const fld of parseFields(buf, s, e)) {
    if (fld.f === 1 && fld.w === 2) {
      let text = '';
      let lang = '';
      for (const tf of parseFields(buf, fld.s, fld.e)) {
        if (tf.f === 1 && tf.w === 2) text = decodeStr(buf, tf);
        else if (tf.f === 2 && tf.w === 2) lang = decodeStr(buf, tf);
      }
      if (text && (!best || /^cs/i.test(lang))) best = text;
    }
  }
  return best;
}

const ALERT_EFFECTS = {
  1: { typ: 'nejede', stitek: '🚫 Přerušen provoz / nejede' },
  2: { typ: 'omezeni', stitek: '⚠️ Omezený provoz' },
  3: { typ: 'zpozdeni', stitek: '⏱️ Výrazné zpoždění' },
  4: { typ: 'odklon', stitek: '🔀 Odklon linky' },
  5: { typ: 'omezeni', stitek: '➕ Posílení provozu' },
  6: { typ: 'vyluka', stitek: '🚧 Výlukový jízdní řád' },
  10: { typ: 'presun', stitek: '🚏 Přesun / změna zastávky' }
};

function decodeAlert(buf, s, e) {
  const out = { header: '', description: '', url: '', routes: [], stops: [], effect: 0, startTs: 0, endTs: 0 };
  for (const fld of parseFields(buf, s, e)) {
    if (fld.f === 1 && fld.w === 2) {
      let st = 0;
      let en = 0;
      for (const ap of parseFields(buf, fld.s, fld.e)) {
        if (ap.f === 1 && ap.w === 0) st = ap.v;
        else if (ap.f === 2 && ap.w === 0) en = ap.v;
      }
      if (st && (!out.startTs || st < out.startTs)) out.startTs = st;
      if (en && en > out.endTs) out.endTs = en;
    } else if (fld.f === 5 && fld.w === 2) {
      for (const ie of parseFields(buf, fld.s, fld.e)) {
        if (ie.f === 2 && ie.w === 2) {
          const rid = decodeStr(buf, ie).trim();
          if (rid && !out.routes.includes(rid)) out.routes.push(rid);
        } else if (ie.f === 5 && ie.w === 2) {
          const sid = decodeStr(buf, ie).trim();
          if (sid && !out.stops.includes(sid)) out.stops.push(sid);
        }
      }
    } else if (fld.f === 7 && fld.w === 0) out.effect = fld.v;
    else if (fld.f === 8 && fld.w === 2) out.url = decodeTranslatedString(buf, fld.s, fld.e);
    else if (fld.f === 10 && fld.w === 2) out.header = decodeTranslatedString(buf, fld.s, fld.e);
    else if (fld.f === 11 && fld.w === 2) out.description = decodeTranslatedString(buf, fld.s, fld.e);
  }
  return out;
}

function decodeGtfsRtFeed(buffer) {
  const vehicles = [];
  const tripUpdates = [];
  const alerts = [];
  let feedTimestamp = 0;

  for (const fld of parseFields(buffer, 0, buffer.length)) {
    if (fld.f === 1 && fld.w === 2) {
      for (const hf of parseFields(buffer, fld.s, fld.e)) {
        if (hf.f === 3 && hf.w === 0) feedTimestamp = hf.v;
      }
    } else if (fld.f === 2 && fld.w === 2) {
      let entityId = '';
      let vp = null;
      let tu = null;
      let al = null;
      for (const ef of parseFields(buffer, fld.s, fld.e)) {
        if (ef.f === 1 && ef.w === 2) entityId = decodeStr(buffer, ef);
        else if (ef.f === 3 && ef.w === 2) tu = decodeTripUpdate(buffer, ef.s, ef.e);
        else if (ef.f === 4 && ef.w === 2) vp = decodeVehiclePosition(buffer, ef.s, ef.e);
        else if (ef.f === 5 && ef.w === 2) al = decodeAlert(buffer, ef.s, ef.e);
      }
      if (vp) vehicles.push({ entityId, ...vp });
      if (tu) tripUpdates.push({ entityId, ...tu });
      if (al && (al.header || al.description)) alerts.push({ entityId, ...al });
    }
  }
  return { feedTimestamp, vehicles, tripUpdates, alerts };
}

function extrahujCitelneCisloLinky(routeId, tripId, label, feedId) {
  const r = String(routeId || '').trim();
  const l = String(label || '').trim();
  const t = String(tripId || '').trim();

  // PID: "L129", "L991", "L300", "S1"
  if (feedId === 'pid') {
    const mPid = r.match(/^L(\d{1,4}[A-Z]?)$/i);
    if (mPid) return mPid[1];
    if (r) return r;
  }
  // IDZK / IDS JMK: routeId bývá "L825031", "820811", "44", "1", "S1", nebo v labelu
  const m6 = `${r} ${t} ${l}`.match(/\b(\d{6})\b/);
  if (m6) {
    const k = m6[1];
    if (k.startsWith('100') || k.startsWith('825')) return String(parseInt(k.slice(3), 10));
    if (k.startsWith('000')) return String(parseInt(k, 10));
    return k;
  }
  if (r) return r.replace(/^L(?=\d)/i, '').slice(0, 14);
  if (l) return l.slice(0, 14);
  return '—';
}

function extrahuj6Kod(routeId, tripId, label) {
  const m = `${routeId || ''} ${tripId || ''} ${label || ''}`.match(/\b(\d{6})\b/);
  return m ? m[1] : '';
}

async function fetchBinary(url, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'JizdniRadyCR/1.0 (+http://localhost:3000)' }
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return Buffer.from(await resp.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

let LIVE_CACHE = {
  fetchedAt: 0,
  promise: null,
  data: {
    aktualizovano: '',
    celkemVozidel: 0,
    celkemZpozdeni: 0,
    zdroje: [],
    vozidla: [],
    zpozdeniPodleLinky: {}
  }
};

async function nactiZivePolohy({ force = false } = {}) {
  const now = Date.now();
  if (!force && LIVE_CACHE.fetchedAt && (now - LIVE_CACHE.fetchedAt) < 15000) {
    return LIVE_CACHE.data;
  }
  if (LIVE_CACHE.promise) return LIVE_CACHE.promise;

  LIVE_CACHE.promise = (async () => {
    const vsechnaVozidla = [];
    const zpozdeniPodleLinky = {};
    const zdrojeStats = [];
    let celkemZpozdeni = 0;

    await Promise.all(FEEDS.map(async feed => {
      const stat = {
        id: feed.id,
        nazev: feed.nazev,
        kraj: feed.kraj,
        atribuce: feed.atribuce,
        ok: false,
        vozidel: 0,
        zpozdeni: 0,
        chyba: ''
      };
      try {
        const [vpBuf, tuBuf] = await Promise.all([
          feed.vehicleUrl ? fetchBinary(feed.vehicleUrl, 9000).catch(() => null) : null,
          feed.tripUrl ? fetchBinary(feed.tripUrl, 9000).catch(() => null) : null
        ]);

        const delayByTrip = new Map();
        const delayByRoute = new Map();

        const zpracujTripUpdates = tuList => {
          for (const tu of tuList) {
            if (tu.delay === null || tu.delay === undefined) continue;
            if (tu.trip && tu.trip.tripId) delayByTrip.set(tu.trip.tripId, tu.delay);
            const rKey = extrahujCitelneCisloLinky(tu.trip?.routeId, tu.trip?.tripId, tu.vehicle?.label, feed.id);
            const kod6 = extrahuj6Kod(tu.trip?.routeId, tu.trip?.tripId, tu.vehicle?.label);
            const dMin = Math.round(tu.delay / 60);
            const rec = { zpozdeniSec: tu.delay, zpozdeniMin: dMin, zdroj: feed.id, kraj: feed.kraj };
            if (rKey && rKey !== '—') {
              delayByRoute.set(rKey, tu.delay);
              const kFull = `${feed.id}:${rKey}`;
              if (!zpozdeniPodleLinky[kFull] || Math.abs(dMin) > Math.abs(zpozdeniPodleLinky[kFull].zpozdeniMin)) {
                zpozdeniPodleLinky[kFull] = rec;
              }
              if (!zpozdeniPodleLinky[rKey] || Math.abs(dMin) > Math.abs(zpozdeniPodleLinky[rKey].zpozdeniMin)) {
                zpozdeniPodleLinky[rKey] = rec;
              }
            }
            if (kod6) {
              if (!zpozdeniPodleLinky[kod6] || Math.abs(dMin) > Math.abs(zpozdeniPodleLinky[kod6].zpozdeniMin)) {
                zpozdeniPodleLinky[kod6] = rec;
              }
            }
            stat.zpozdeni++;
            celkemZpozdeni++;
          }
        };

        let vpList = [];
        if (tuBuf) {
          const decodedTu = decodeGtfsRtFeed(tuBuf);
          zpracujTripUpdates(decodedTu.tripUpdates);
        }
        if (vpBuf) {
          const decodedVp = decodeGtfsRtFeed(vpBuf);
          vpList = decodedVp.vehicles;
          if (decodedVp.tripUpdates.length) zpracujTripUpdates(decodedVp.tripUpdates);
        }

        for (const v of vpList) {
          const lat = v.position && v.position.lat;
          const lon = v.position && v.position.lon;
          // Ověřit platné GPS souřadnice v okolí ČR (48.0..51.5 N, 11.5..19.5 E)
          if (typeof lat !== 'number' || typeof lon !== 'number' || !isFinite(lat) || !isFinite(lon)) continue;
          if (lat < 47.5 || lat > 52.0 || lon < 11.0 || lon > 20.0) continue;

          const linka = extrahujCitelneCisloLinky(v.trip?.routeId, v.trip?.tripId, v.vehicle?.label, feed.id);
          const kod6 = extrahuj6Kod(v.trip?.routeId, v.trip?.tripId, v.vehicle?.label);
          const delaySec = (v.trip?.tripId && delayByTrip.has(v.trip.tripId))
            ? delayByTrip.get(v.trip.tripId)
            : (delayByRoute.has(linka) ? delayByRoute.get(linka) : null);
          const delayMin = delaySec !== null ? Math.round(delaySec / 60) : null;
          const speedKmh = (typeof v.position.speed === 'number' && isFinite(v.position.speed) && v.position.speed > 0 && v.position.speed < 90)
            ? Math.round(v.position.speed * 3.6)
            : null;

          const stavMap = { 0: 'Přijíždí na zastávku', 1: 'Stojí na zastávce', 2: 'Jede po trase' };
          vsechnaVozidla.push({
            id: `${feed.id}_${v.vehicle?.id || v.entityId || stat.vozidel}`,
            zdroj: feed.id,
            zdrojNazev: feed.nazev,
            kraj: feed.kraj,
            linka,
            kodLinky: kod6 || (feed.id === 'pid' && /^\d{1,3}$/.test(linka) ? `100${linka.padStart(3, '0')}` : ''),
            routeId: v.trip?.routeId || '',
            tripId: v.trip?.tripId || '',
            startTime: v.trip?.startTime || '',
            stopSeq: v.currentStopSeq || 0,
            stavText: stavMap[v.currentStatus] || (speedKmh && speedKmh > 3 ? 'Jede po trase' : 'Stojí / na zastávce'),
            label: v.vehicle?.label || v.vehicle?.id || '',
            spz: v.vehicle?.licensePlate || '',
            lat: Number(lat.toFixed(5)),
            lon: Number(lon.toFixed(5)),
            smerUhel: typeof v.position.bearing === 'number' && isFinite(v.position.bearing) ? Math.round(v.position.bearing) : null,
            rychlostKmh: speedKmh,
            zpozdeniSec: delaySec,
            zpozdeniMin: delayMin,
            cas: v.timestamp ? new Date(v.timestamp * 1000).toLocaleTimeString('cs-CZ') : ''
          });
          stat.vozidel++;
        }

        stat.ok = Boolean(vpBuf || tuBuf);
      } catch (e) {
        stat.chyba = e.message;
      }
      zdrojeStats.push(stat);
    }));

    const out = {
      aktualizovano: new Date().toLocaleTimeString('cs-CZ'),
      celkemVozidel: vsechnaVozidla.length,
      celkemZpozdeni,
      zdroje: zdrojeStats,
      vozidla: vsechnaVozidla,
      zpozdeniPodleLinky
    };
    LIVE_CACHE.data = out;
    LIVE_CACHE.fetchedAt = Date.now();
    return out;
  })().finally(() => {
    LIVE_CACHE.promise = null;
  });

  return LIVE_CACHE.promise;
}

// Rychlé neblokující získání živého zpoždění pro linku (spustí refresh na pozadí pokud je cache starší než 20s)
function ziskejZpozdeniProLinku(kodLinky, linka, kraj = '') {
  const now = Date.now();
  if (!LIVE_CACHE.fetchedAt || (now - LIVE_CACHE.fetchedAt) > 25000) {
    nactiZivePolohy().catch(() => {});
  }
  const mapa = (LIVE_CACHE.data && LIVE_CACHE.data.zpozdeniPodleLinky) || {};
  if (kodLinky && mapa[kodLinky]) return mapa[kodLinky];
  const l = String(linka || '').trim();
  if (!l) return null;
  if (/zlín/i.test(kraj) && mapa[`idzk:${l}`]) return mapa[`idzk:${l}`];
  if (/praha|středočesk/i.test(kraj) && mapa[`pid:${l}`]) return mapa[`pid:${l}`];
  if (/jihomorav/i.test(kraj) && mapa[`idsjmk:${l}`]) return mapa[`idsjmk:${l}`];
  if (mapa[l]) return mapa[l];
  return null;
}

// ============================================================
// Živé výluky a mimořádnosti (IDZK RSS + IDZK Alerts + PID Alerts + DSZO)
// ============================================================

let VYLUKY_CACHE = { fetchedAt: 0, promise: null, data: { aktualizovano: '', celkem: 0, polozky: [] } };

function dekodujXmlText(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#8211;|&ndash;/g, '–')
    .replace(/&#8212;|&mdash;/g, '—')
    .replace(/&#8222;/g, '„')
    .replace(/&#8220;/g, '“')
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatTsCz(tsSec) {
  if (!tsSec || tsSec < 1000000000) return '';
  try {
    return new Date(tsSec * 1000).toLocaleString('cs-CZ', {
      day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  } catch {
    return '';
  }
}

function rozpoznejTypVyluky(titulek, popis, effectCode = 0) {
  const txt = `${titulek || ''} ${popis || ''}`.toLowerCase();
  if (/\bnejede\b|nepojede|přerušen provoz/.test(txt)) {
    return { typ: 'nejede', typStitek: '🚫 Spoj nejede / zrušeno' };
  }
  if (/přesunut|přemístěn|náhradní zastávk|náhradní poloh|dočasn.*zastávk|změna stanovišt/.test(txt)) {
    return { typ: 'presun', typStitek: '🚏 Přesun / změna zastávky' };
  }
  if (/neobslouží|zrušen/.test(txt)) {
    return { typ: 'nejede', typStitek: '🚫 Spoj nejede / zrušeno' };
  }
  if (/odklon|objízdn|zjednosměrn|uzavír/.test(txt)) {
    return { typ: 'odklon', typStitek: '🔀 Odklon / uzavírka' };
  }
  if (/výluk|náhradní autobusov/.test(txt)) {
    return { typ: 'vyluka', typStitek: '🚧 Výluka' };
  }
  if (/opožděn|zpoždění/.test(txt)) {
    return { typ: 'zpozdeni', typStitek: '⏱️ Zpoždění' };
  }
  if (effectCode && ALERT_EFFECTS[effectCode]) {
    return { typ: ALERT_EFFECTS[effectCode].typ, typStitek: ALERT_EFFECTS[effectCode].stitek };
  }
  return { typ: 'omezeni', typStitek: '⚠️ Omezení provozu' };
}

function extrahujStrukturuVyluky(titulek, popis, existLinky = []) {
  const plny = `${titulek || ''}. ${popis || ''}`;
  const linkySet = new Set((existLinky || []).map(x => String(x || '').replace(/^L(?=\d)/i, '').trim()).filter(Boolean));
  const zastavkySet = new Set();
  const smery = [];
  const seenSmer = new Set();

  const ocistiNazevZast = s => String(s || '')
    .replace(/^[,.;:\s„"“]+|[,;:\s„"“]+$/g, '')
    .replace(/(?<!nám|žel|st|aut|rozc|ul|tř|sídl|hl|n|l|č)\.$/i, '')
    .trim();

  const pridejSmer = (zastavka, smer, detail = '') => {
    const z = ocistiNazevZast(zastavka);
    const sm = ocistiNazevZast(smer);
    if (!z || z.length < 2) return;
    zastavkySet.add(z);
    if (sm && sm.length >= 2) zastavkySet.add(sm);
    const key = `${z.toLowerCase()}|${sm.toLowerCase()}`;
    if (seenSmer.has(key)) return;
    seenSmer.add(key);
    smery.push({ zastavka: z, smer: sm, detail: String(detail || '').trim() });
  };

  // 1. Extrahovat čísla linek z textu ("Dotčené linky: 150, 152, ...", "linky 442 a 443", "spoj linky 322")
  const mDotc = plny.match(/dotčen[ée]\s+linky\s*:\s*([0-9A-Za-z,\s/-]{1,120})/i);
  if (mDotc) {
    for (const num of mDotc[1].match(/\b(?:[SR]\d{1,3}|\d{1,6}[A-Z]?)\b/g) || []) {
      linkySet.add(num);
    }
  }
  for (const m of plny.matchAll(/\b(?:link[ayů]|na\s+linkách|spoj\s+linky)\s+([0-9A-Z]{1,6}(?:\s*(?:,|a)\s*[0-9A-Z]{1,6})*)/gi)) {
    for (const num of m[1].match(/\b(?:[SR]\d{1,3}|\d{1,6}[A-Z]?)\b/g) || []) {
      linkySet.add(num);
    }
  }

  // 2. Extrahovat platnost z textu
  let platnost = '';
  const mPlat = popis.match(/Platnost\s*:\s*([^;\n]{4,80})/i)
    || popis.match(/(?:Ve\s+dnech|V\s+období)\s+(od\s+[^,;\n]{4,70})/i);
  if (mPlat) {
    platnost = mPlat[1]
      .replace(/\s*Dotčené\s+linky.*$/i, '')
      .replace(/\s+(?:proběhne|dojde|platí|bude|budou).*$/i, '')
      .trim();
  }

  // 3. Zastávka „X“ ... ve směru na/do Y ... (typický formát IDZK/DSZO!)
  let posledniZast = '';
  for (const veta of String(popis || '').split(/(?<=[.!?])\s+/)) {
    const mZast = veta.match(/[Zz]astávk[auy]\s*[„"“]([^„"”]{2,60})[“"”]/);
    if (mZast) {
      posledniZast = mZast[1].trim();
      zastavkySet.add(posledniZast);
    }
    const mSmer = veta.match(/(?:ve\s+směru\s+(?:na|do)?|směr)\s+([A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ][^.,;„"“]{2,55})/i);
    if (mSmer) {
      const cilRaw = mSmer[1]
        .replace(/\s+(?:je\s+přesunut|bude\s+přesunut|přesunut|neobslouž|zrušen|do\s+ulice|před\s+obchod|na\s+stanovišt).*$/i, '')
        .trim();
      const zdrojZast = (mZast && mZast[1]) || posledniZast;
      if (zdrojZast && cilRaw) {
        const mDet = veta.match(/(přesunut[^.]{0,90}|neobslouž[^.]{0,90}|zrušen[^.]{0,90})/i);
        pridejSmer(zdrojZast, cilRaw, mDet ? mDet[1] : '');
      }
    }
  }

  // 4. Trasa spojů s časy z PID / živých hlášení: "Kladno,autobusové nádraží (14:31) - Nádraží Veleslavín (15:39)"
  const casoveUzly = [...String(popis || '').matchAll(/([A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ][^()\-–\n]{2,55}?)\s*\((\d{1,2}:\d{2})\)/g)]
    .map(m => ({ nazev: m[1].replace(/^(?:nejede|bude opožděn[^A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ]*|asi o \d+ minut)\s*/i, '').trim(), cas: m[2] }))
    .filter(x => x.nazev.length >= 2 && !/^(?:linky|spoj|následující)/i.test(x.nazev));
  if (casoveUzly.length >= 2) {
    const prvni = casoveUzly[0];
    const posl = casoveUzly[casoveUzly.length - 1];
    pridejSmer(prvni.nazev, posl.nazev, `odj. ${prvni.cas} → příj. ${posl.cas}`);
    casoveUzly.forEach(u => zastavkySet.add(u.nazev));
  }

  // 5. Úsek v titulku nebo textu: "v úseku Horní Lideč - Valašské Klobouky - Bylnice" nebo "A - B" v titulku
  const mUsek = plny.match(/v\s+úseku\s+([A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ][^.,;\n]{3,90})/i);
  if (mUsek) {
    const casti = mUsek[1].split(/\s*[-–—]\s*/).map(x => x.trim()).filter(x => x.length >= 2);
    if (casti.length >= 2) {
      pridejSmer(casti[0], casti[casti.length - 1], casti.length > 2 ? `přes ${casti.slice(1, -1).join(', ')}` : 'výluka v úseku');
      casti.forEach(c => zastavkySet.add(c));
    }
  } else if (smery.length === 0 && titulek) {
    const mSmTit = String(titulek).match(/^(.{2,55}?)\s+(?:směr|->|➜)\s+(.{2,55})$/i);
    if (mSmTit) {
      pridejSmer(mSmTit[1], mSmTit[2]);
    } else if (/[-–—]/.test(titulek) && !/^(?:omezení|výluka|zpoždění|uzavírka)\s*[-–—]/i.test(titulek)) {
      const casti = String(titulek).split(/\s*[-–—]\s*/).map(x => x.trim()).filter(x => x.length >= 2);
      if (casti.length >= 2) pridejSmer(casti[0], casti[casti.length - 1]);
    }
  }

  // 6. Všechny zastávky v uvozovkách „...“
  for (const m of String(popis || '').matchAll(/[„"]([^„"”]{3,55})[“"]/g)) {
    const z = m[1].trim();
    if (!/^(?:potoky|víno|obchod|ulice)/i.test(z) && (/,/.test(z) || /nám|žel|aut|roz|sídlišt|u\s+zámku|padělk|střed/i.test(z))) {
      zastavkySet.add(z);
    }
  }

  return {
    linky: Array.from(linkySet).slice(0, 16),
    zastavky: Array.from(zastavkySet).slice(0, 16),
    smery: smery.slice(0, 8),
    platnost
  };
}

async function nactiVyluky({ force = false } = {}) {
  const now = Date.now();
  if (!force && VYLUKY_CACHE.fetchedAt && (now - VYLUKY_CACHE.fetchedAt) < 180000) {
    return VYLUKY_CACHE.data;
  }
  if (VYLUKY_CACHE.promise) return VYLUKY_CACHE.promise;

  VYLUKY_CACHE.promise = (async () => {
    const polozky = [];
    const seen = new Set();

    const pridej = item => {
      const k = `${item.zdroj}|${(item.titulek || '').slice(0, 80)}`;
      if (!item.titulek || seen.has(k)) return;
      seen.add(k);
      polozky.push(item);
    };

    const [idzkRssBuf, idzkAlBuf, pidAlBuf, dszoBuf] = await Promise.all([
      fetchBinary('https://datahub.idzk.cz/rss/vyluky.xml', 8000).catch(() => null),
      fetchBinary('https://datahub.idzk.cz/gtfs-rt/alerts.pb', 8000).catch(() => null),
      fetchBinary('https://api.golemio.cz/v2/vehiclepositions/gtfsrt/alerts.pb', 8000).catch(() => null),
      fetchBinary('https://www.dszo.cz/wp-json/wp/v2/posts?categories=6&per_page=15', 7000).catch(() => null)
    ]);

    if (idzkRssBuf) {
      const xml = idzkRssBuf.toString('utf8');
      for (const m of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
        const blk = m[1];
        const title = dekodujXmlText((blk.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]);
        const desc = dekodujXmlText((blk.match(/<description>([\s\S]*?)<\/description>/i) || [])[1]);
        const link = dekodujXmlText((blk.match(/<link>([\s\S]*?)<\/link>/i) || [])[1]);
        const pubDate = dekodujXmlText((blk.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || [])[1]);
        const ext = extrahujStrukturuVyluky(title, desc, []);
        const typInfo = rozpoznejTypVyluky(title, desc, 0);
        pridej({
          id: `idzk_rss_${polozky.length + 1}`,
          zdroj: 'IDZK (Zlínský kraj)',
          zdrojKod: 'idzk',
          kraj: 'Zlínský kraj',
          titulek: title,
          popis: desc.slice(0, 2400),
          url: link,
          linky: ext.linky,
          zastavky: ext.zastavky,
          smery: ext.smery,
          platnost: ext.platnost,
          typ: typInfo.typ,
          typStitek: typInfo.typStitek,
          datum: pubDate
        });
      }
    }

    if (dszoBuf) {
      try {
        const posts = JSON.parse(dszoBuf.toString('utf8'));
        if (Array.isArray(posts)) {
          for (const p of posts) {
            const title = dekodujXmlText(p && p.title && p.title.rendered);
            const desc = dekodujXmlText((p && p.content && p.content.rendered) || (p && p.excerpt && p.excerpt.rendered));
            if (!title) continue;
            const ext = extrahujStrukturuVyluky(title, desc, []);
            const typInfo = rozpoznejTypVyluky(title, desc, 0);
            pridej({
              id: `dszo_${p.id || polozky.length + 1}`,
              zdroj: 'DSZO (MHD Zlín a Otrokovice)',
              zdrojKod: 'dszo',
              kraj: 'Zlínský kraj',
              titulek: title,
              popis: desc.slice(0, 2400),
              url: p.link || 'https://www.dszo.cz/',
              linky: ext.linky,
              zastavky: ext.zastavky,
              smery: ext.smery,
              platnost: ext.platnost,
              typ: typInfo.typ,
              typStitek: typInfo.typStitek,
              datum: p.date || ''
            });
          }
        }
      } catch {}
    }

    const zpracujAlerts = (buf, zdroj, zdrojKod, kraj) => {
      if (!buf) return;
      try {
        const dec = decodeGtfsRtFeed(buf);
        for (const a of (dec.alerts || [])) {
          const title = (a.header || a.description || '').slice(0, 220);
          const desc = (a.description || '').slice(0, 2400);
          const ext = extrahujStrukturuVyluky(title, desc, a.routes || []);
          const typInfo = rozpoznejTypVyluky(title, desc, a.effect || 0);
          let platnost = ext.platnost;
          if (!platnost && (a.startTs || a.endTs)) {
            const od = formatTsCz(a.startTs);
            const doT = formatTsCz(a.endTs);
            platnost = od && doT ? `${od} – ${doT}` : (od ? `od ${od}` : `do ${doT}`);
          }
          pridej({
            id: `${zdrojKod}_al_${a.entityId || polozky.length + 1}`,
            zdroj,
            zdrojKod,
            kraj,
            titulek: title,
            popis: desc,
            url: a.url || '',
            linky: ext.linky,
            zastavky: ext.zastavky,
            smery: ext.smery,
            platnost,
            typ: typInfo.typ,
            typStitek: typInfo.typStitek,
            datum: formatTsCz(a.startTs)
          });
        }
      } catch {}
    };

    zpracujAlerts(idzkAlBuf, 'IDZK (Zlínský kraj)', 'idzk', 'Zlínský kraj');
    zpracujAlerts(pidAlBuf, 'PID (Praha a SČK)', 'pid', 'Hlavní město Praha');

    const out = {
      aktualizovano: new Date().toLocaleTimeString('cs-CZ'),
      celkem: polozky.length,
      polozky: polozky.slice(0, 120)
    };
    VYLUKY_CACHE.data = out;
    VYLUKY_CACHE.fetchedAt = Date.now();
    return out;
  })().finally(() => {
    VYLUKY_CACHE.promise = null;
  });

  return VYLUKY_CACHE.promise;
}

// ============================================================
// IDZK GeoJSON trasy linek (cache 6 h) pro vykreslení na živé mapě
// ============================================================

let IDZK_GEO_CACHE = { fetchedAt: 0, features: [] };

async function nactiTrasuIdzk(linkaQuery = '') {
  const now = Date.now();
  if (!IDZK_GEO_CACHE.fetchedAt || (now - IDZK_GEO_CACHE.fetchedAt) > 6 * 3600 * 1000 || !IDZK_GEO_CACHE.features.length) {
    try {
      const buf = await fetchBinary('https://datahub.idzk.cz/geodata/linky.geojson', 15000);
      const geo = JSON.parse(buf.toString('utf8'));
      if (geo && Array.isArray(geo.features)) {
        IDZK_GEO_CACHE = { fetchedAt: Date.now(), features: geo.features };
      }
    } catch {}
  }

  const q = String(linkaQuery || '').trim().toLowerCase().replace(/^l(?=\d)/i, '');
  if (!q) return { type: 'FeatureCollection', features: [] };

  const matched = IDZK_GEO_CACHE.features.filter(f => {
    const p = f && f.properties ? f.properties : {};
    const vals = Object.values(p).map(v => String(v || '').toLowerCase());
    return vals.some(v => v === q || v === `l${q}` || v.endsWith(q) && q.length >= 3);
  }).slice(0, 6);

  return { type: 'FeatureCollection', features: matched };
}

function getCachedSummary() {
  const lp = LIVE_CACHE.data;
  const vy = VYLUKY_CACHE.data;
  return {
    aktualizovano: lp ? lp.aktualizovano : '',
    celkemVozidel: lp ? lp.celkemVozidel : 0,
    celkemZpozdeni: lp ? lp.celkemZpozdeni : 0,
    zdroje: lp && Array.isArray(lp.zdroje) ? lp.zdroje : [],
    celkemVyluk: vy ? vy.celkem : 0,
    vylukyAktualizovano: vy ? vy.aktualizovano : ''
  };
}

const GEO_PLACE_CACHE = new Map();

async function zjistiMistoZCoord(lat, lon) {
  const la = Number(lat);
  const lo = Number(lon);
  if (!isFinite(la) || !isFinite(lo)) return '';
  const key = `${la.toFixed(3)},${lo.toFixed(3)}`;
  const cached = GEO_PLACE_CACHE.get(key);
  if (cached && (Date.now() - cached.t) < 3600 * 1000) return cached.v;

  try {
    const u = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${la.toFixed(5)}&lon=${lo.toFixed(5)}&zoom=16&addressdetails=1`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    try {
      const resp = await fetch(u, {
        signal: ctrl.signal,
        headers: {
          'User-Agent': 'JizdniRadyCR/1.0 (localhost)',
          'Accept-Language': 'cs'
        }
      });
      if (!resp.ok) return '';
      const j = await resp.json();
      const a = (j && j.address) || {};
      const ulice = a.road || a.pedestrian || a.square || a.railway || a.bus_stop || a.amenity || '';
      const cast = a.suburb || a.neighbourhood || a.quarter || '';
      const obec = a.city || a.town || a.village || a.municipality || '';
      const casti = [ulice, cast && cast !== obec ? cast : '', obec].filter(Boolean);
      const text = casti.join(', ') || (j && j.display_name ? String(j.display_name).split(',').slice(0, 3).join(',').trim() : '');
      if (GEO_PLACE_CACHE.size > 600) GEO_PLACE_CACHE.clear();
      GEO_PLACE_CACHE.set(key, { t: Date.now(), v: text });
      return text;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return '';
  }
}

module.exports = {
  FEEDS,
  nactiZivePolohy,
  ziskejZpozdeniProLinku,
  nactiVyluky,
  nactiTrasuIdzk,
  getCachedSummary,
  zjistiMistoZCoord
};
