const fs = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const DOCS_DIR = path.resolve(__dirname, '..', 'docs');

function nactiOdkazyZDocs() {
  const result = { idos: [], vlaky: [], ostatni: [], vsechny: [] };
  const seen = new Set();
  if (!fs.existsSync(DOCS_DIR)) return result;

  let files = [];
  try {
    files = fs.readdirSync(DOCS_DIR).filter(f => /\.(md|txt)$/i.test(f));
  } catch { return result; }

  for (const f of files) {
    try {
      const raw = fs.readFileSync(path.join(DOCS_DIR, f), 'utf8');
      // Odescapovat Markdown zpětná lomítka (https\://www\.spravazeleznic.cz -> https://www.spravazeleznic.cz)
      const cleaned = raw
        .replace(/\\([:/&.?=_~-])/g, '$1')
        .replace(/(https?:\/\/)/gi, ' $1');
      const matches = cleaned.match(/https?:\/\/[^\s"'<>)\]]+/gi) || [];
      for (const m of matches) {
        const u = m.replace(/[.,;)\]]+$/, '');
        if (!u || seen.has(u)) continue;
        seen.add(u);
        result.vsechny.push({ url: u, soubor: f });
        if (/portal\.idos\.cz|idos\.cz/i.test(u)) result.idos.push(u);
        else if (/spravazeleznic\.cz/i.test(u)) result.vlaky.push(u);
        else result.ostatni.push({ url: u, soubor: f });
      }
    } catch {}
  }
  return result;
}

const KRAJE_SEZNAM = [
  'Hlavní město Praha',
  'Středočeský kraj',
  'Jihočeský kraj',
  'Plzeňský kraj',
  'Karlovarský kraj',
  'Ústecký kraj',
  'Liberecký kraj',
  'Královéhradecký kraj',
  'Pardubický kraj',
  'Kraj Vysočina',
  'Jihomoravský kraj',
  'Olomoucký kraj',
  'Zlínský kraj',
  'Moravskoslezský kraj',
  'Celá ČR'
];

const KRAJE_ALIAS = {
  'praha': 'Hlavní město Praha',
  'hlavni mesto praha': 'Hlavní město Praha',
  'praha a stredocesky kraj (pid)': 'Hlavní město Praha',
  'stredocesky': 'Středočeský kraj',
  'stredocesky kraj': 'Středočeský kraj',
  'jihocesky': 'Jihočeský kraj',
  'jihocesky kraj': 'Jihočeský kraj',
  'plzensky': 'Plzeňský kraj',
  'plzensky kraj': 'Plzeňský kraj',
  'plzensky a karlovarsky kraj': 'Plzeňský kraj',
  'karlovarsky': 'Karlovarský kraj',
  'karlovarsky kraj': 'Karlovarský kraj',
  'ustecky': 'Ústecký kraj',
  'ustecky kraj': 'Ústecký kraj',
  'ustecky a liberecky kraj': 'Ústecký kraj',
  'liberecky': 'Liberecký kraj',
  'liberecky kraj': 'Liberecký kraj',
  'kralovehradecky': 'Královéhradecký kraj',
  'kralovehradecky kraj': 'Královéhradecký kraj',
  'kralovehradecky a pardubicky kraj': 'Královéhradecký kraj',
  'pardubicky': 'Pardubický kraj',
  'pardubicky kraj': 'Pardubický kraj',
  'vysocina': 'Kraj Vysočina',
  'kraj vysocina': 'Kraj Vysočina',
  'jihomoravsky': 'Jihomoravský kraj',
  'jihomoravsky kraj': 'Jihomoravský kraj',
  'jihomoravsky kraj a vysocina': 'Jihomoravský kraj',
  'olomoucky': 'Olomoucký kraj',
  'olomoucky kraj': 'Olomoucký kraj',
  'zlinsky': 'Zlínský kraj',
  'zlinsky kraj': 'Zlínský kraj',
  'zlinsky a olomoucky kraj': 'Zlínský kraj',
  'moravskoslezsky': 'Moravskoslezský kraj',
  'moravskoslezsky kraj': 'Moravskoslezský kraj',
  'cela cr': 'Celá ČR',
  'ostatni kraje': '',
  'nezarazeny kraj': ''
};

function stripDiacritics(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function normalizujKraj(kraj, fallback = '') {
  if (!kraj) return fallback;
  if (KRAJE_SEZNAM.includes(kraj)) return kraj;
  const key = stripDiacritics(kraj);
  if (Object.prototype.hasOwnProperty.call(KRAJE_ALIAS, key)) {
    return KRAJE_ALIAS[key] || fallback;
  }
  return fallback || 'Celá ČR';
}

function formatDatumCas(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return {
    datum: `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`,
    isoDatum: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    cas: `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`,
    kratkyCas: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
    plnyText: `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  };
}

function dekodujHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, c) => String.fromCharCode(parseInt(c, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugifyId(str) {
  return stripDiacritics(str || 'idos')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'idos';
}

function normalizujDopravce(surovy) {
  if (!surovy) return '';
  const cast = String(surovy).split(',')[0].trim();
  return cast.length >= 3 ? cast : String(surovy).trim();
}

function normalizujStavStazeni(stav, jeStazeno) {
  const s = String(stav || '').trim().toUpperCase();
  if (s === 'STAŽENO' || s === 'STAZENO') return 'STAŽENO';
  if (s === 'PŘESKOČENO' || s === 'PRESKOCENO') return 'PŘESKOČENO';
  if (s === 'ČEKÁ' || s === 'CEKA') return 'ČEKÁ';
  return jeStazeno ? 'STAŽENO' : 'ČEKÁ';
}

function extrahujKodLinkyZUrlNeboNazvu(url, nazevSouboru) {
  for (const z of [String(url || ''), String(nazevSouboru || '')]) {
    const m = z.match(/\bL(\d{6})_(\d{6})_(\d+)\b/i);
    if (m) return { kodLinky: m[1], datumKod: m[2], verzeId: m[3] };
    const mShort = z.match(/\bL(\d{6})\b/i);
    if (mShort) return { kodLinky: mShort[1], datumKod: '', verzeId: '' };
  }
  return { kodLinky: '000000', datumKod: '', verzeId: '' };
}

function formatujCisloLinky(kodLinky) {
  const kod = String(kodLinky || '').replace(/\D/g, '');
  if (!kod || /^0+$/.test(kod)) return '—';
  // MHD Praha (100xxx), MHD Brno (725xxx), MHD Ostrava (905xxx), MHD Plzeň (445xxx) atd. -> ponechat přehledně
  if (kod.length === 6 && kod.startsWith('100')) return String(parseInt(kod.slice(3), 10));
  if (kod.length === 6 && kod.startsWith('000')) return String(parseInt(kod, 10));
  return kod;
}

function rozpoznejDruhDopravy(kod, dopravceText = '', trasaText = '') {
  const dLow = stripDiacritics(dopravceText);
  const tLow = stripDiacritics(trasaText);
  const shortNum = parseInt(kod.slice(3), 10);

  if (/trolejbus/.test(tLow)) return 'trolejbusy';
  if (/tramvaj/.test(tLow)) return 'tramvaje';

  // Praha DPP: linky 100001-100099 / 000001-000099 (tramvaje 1-26, 91-99), trolejbusy 58, 59
  if (dLow.includes('hl.m. prahy') || dLow.includes('hl. m. prahy') || dLow.includes('dpp')) {
    const num = kod.startsWith('000') ? parseInt(kod, 10) : (kod.startsWith('100') ? shortNum : 0);
    if (num === 58 || num === 59) return 'trolejbusy';
    if ((num >= 1 && num <= 49) || (num >= 91 && num <= 99)) return 'tramvaje';
  }
  // Brno DPMB: 1-12 tramvaje, 25-39 trolejbusy
  if (dLow.includes('mesta brna')) {
    if (shortNum >= 1 && shortNum <= 12) return 'tramvaje';
    if (shortNum >= 25 && shortNum <= 39) return 'trolejbusy';
  }
  // Plzeň PMDP: 1, 2, 4 tramvaje; 10-18 trolejbusy
  if (dLow.includes('plzenske mestske')) {
    if ([1, 2, 4].includes(shortNum)) return 'tramvaje';
    if (shortNum >= 10 && shortNum <= 18) return 'trolejbusy';
  }
  // Ostrava DPO: 1-19 tramvaje; 101-113 trolejbusy
  if (dLow.includes('podnik ostrava')) {
    if (shortNum >= 1 && shortNum <= 19) return 'tramvaje';
    if (shortNum >= 101 && shortNum <= 113) return 'trolejbusy';
  }
  // Olomouc DPMO: 1-7 tramvaje
  if (dLow.includes('mesta olomouce')) {
    if (shortNum >= 1 && shortNum <= 7) return 'tramvaje';
  }
  // Liberec a Jablonec DPMLJ: 2, 3, 5, 11 tramvaje
  if (dLow.includes('liberce a jablonce')) {
    if ([2, 3, 5, 11].includes(shortNum)) return 'tramvaje';
  }
  // Most a Litvínov: 1-4, 40 tramvaje
  if (dLow.includes('mostu a litvinova')) {
    if ([1, 2, 3, 4, 40].includes(shortNum)) return 'tramvaje';
  }
  // Ústí nad Labem: 43, 46, 51-62, 70-89 trolejbusy
  if (dLow.includes('usti nad labem')) {
    if ((shortNum >= 51 && shortNum <= 62) || [43, 46, 70, 71, 72, 73, 76, 80, 81, 83, 84, 87, 88].includes(shortNum)) return 'trolejbusy';
  }
  // Hradec Králové: 1-7, 27 trolejbusy
  if (dLow.includes('hradce kralove')) {
    if ((shortNum >= 1 && shortNum <= 7) || shortNum === 27) return 'trolejbusy';
  }
  // Pardubice: 1-13, 21, 27, 33 trolejbusy
  if (dLow.includes('mesta pardubic')) {
    if ((shortNum >= 1 && shortNum <= 13) || [21, 27, 33].includes(shortNum)) return 'trolejbusy';
  }
  // České Budějovice: 2, 3, 4, 5, 9 trolejbusy
  if (dLow.includes('ceske budejovice') && dLow.includes('dopravni podnik')) {
    if ([2, 3, 4, 5, 9].includes(shortNum)) return 'trolejbusy';
  }
  // Teplice: 101-108 trolejbusy
  if (dLow.includes('teplice')) {
    if (shortNum >= 101 && shortNum <= 112) return 'trolejbusy';
  }
  // Jihlava: A-H / 1-8 trolejbusy, Zlín DSZO 825001-825014
  if (kod.startsWith('825') && shortNum >= 1 && shortNum <= 14) return 'trolejbusy';

  return 'autobusy';
}

function rozpoznejMetadataZLinky(kodLinky, dopravceText = '', trasaText = '', vedClass = '') {
  const kod = String(kodLinky || '').padStart(6, '0');
  const dLow = stripDiacritics(dopravceText);

  if (!/^\d{6}$/.test(kod) || kod === '000000') {
    return {
      kraj: 'Celá ČR',
      dopravceId: 'idos',
      dopravceNazev: normalizujDopravce(dopravceText) || 'IDOS / Vývěsné jízdní řády',
      typ: 'autobusy',
      integrovany: true,
      kategorie: 'Ostatní'
    };
  }

  const typ = rozpoznejDruhDopravy(kod, dopravceText, trasaText);
  const p2 = parseInt(kod.slice(0, 2), 10);
  const p3 = parseInt(kod.slice(0, 3), 10);

  let kraj = 'Moravskoslezský kraj';
  let fallbackIds = 'ODIS – Moravskoslezský kraj';
  let integrovany = true;

  if (p2 === 0) {
    if (dLow.includes('hl.m. prahy') || dLow.includes('hl. m. prahy') || dLow.includes('dpp')) {
      kraj = 'Hlavní město Praha';
      fallbackIds = 'Dopravní podnik hl. m. Prahy';
    } else {
      kraj = 'Celá ČR';
      fallbackIds = 'Mezinárodní a dálkové linky';
      integrovany = false;
    }
  } else if (p3 === 100) {
    kraj = 'Hlavní město Praha';
    fallbackIds = 'PID – Praha (DPP a partneři)';
  } else if (p2 >= 10 && p2 <= 19) {
    kraj = 'Hlavní město Praha';
    fallbackIds = 'PID / Dálkové z Prahy';
  } else if (p2 >= 20 && p2 <= 29) {
    kraj = 'Středočeský kraj';
    fallbackIds = 'PID – Středočeský kraj';
  } else if (p2 >= 30 && p2 <= 39) {
    kraj = 'Jihočeský kraj';
    fallbackIds = 'IDS JK – Jihočeský kraj';
  } else if (p2 === 41 || p2 === 42 || p2 === 48) {
    kraj = 'Karlovarský kraj';
    fallbackIds = 'IDOK – Karlovarský kraj';
  } else if (p2 >= 40 && p2 <= 49) {
    kraj = 'Plzeňský kraj';
    fallbackIds = 'IDPK – Plzeňský kraj';
  } else if (p2 === 50 || p2 === 51 || p2 === 53 || p2 === 54) {
    kraj = 'Liberecký kraj';
    fallbackIds = 'IDOL – Liberecký kraj';
  } else if (p2 >= 50 && p2 <= 59) {
    kraj = 'Ústecký kraj';
    fallbackIds = 'DÚK – Ústecký kraj';
  } else if (p2 >= 60 && p2 <= 65) {
    kraj = 'Královéhradecký kraj';
    fallbackIds = 'IREDO – Královéhradecký kraj';
  } else if (p2 >= 66 && p2 <= 69) {
    kraj = 'Pardubický kraj';
    fallbackIds = 'IREDO – Pardubický kraj';
  } else if (p2 >= 70 && p2 <= 75) {
    kraj = 'Jihomoravský kraj';
    fallbackIds = 'IDS JMK – Jihomoravský kraj';
  } else if ((p2 >= 76 && p2 <= 79) || p2 === 84) {
    kraj = 'Kraj Vysočina';
    fallbackIds = 'VDV – Kraj Vysočina';
  } else if (p3 === 825) {
    kraj = 'Zlínský kraj';
    fallbackIds = 'DSZO – Zlín a Otrokovice';
  } else if (p2 === 80 || p2 === 82 || p2 === 94) {
    kraj = 'Zlínský kraj';
    fallbackIds = 'IDZK – Zlínský kraj';
  } else if (p2 >= 81 && p2 <= 89) {
    kraj = 'Olomoucký kraj';
    fallbackIds = 'IDSOK – Olomoucký kraj';
  }

  // Přesné přiřazení podle městského dopravního podniku
  if (dLow.includes('hl.m. prahy') || dLow.includes('hl. m. prahy')) kraj = 'Hlavní město Praha';
  else if (dLow.includes('mesta brna')) kraj = 'Jihomoravský kraj';
  else if (dLow.includes('podnik ostrava')) kraj = 'Moravskoslezský kraj';
  else if (dLow.includes('plzenske mestske')) kraj = 'Plzeňský kraj';
  else if (dLow.includes('mesta olomouce')) kraj = 'Olomoucký kraj';
  else if (dLow.includes('zlin-otrokovice') || dLow.includes('dszo')) kraj = 'Zlínský kraj';
  else if (dLow.includes('liberce a jablonce')) kraj = 'Liberecký kraj';
  else if (dLow.includes('usti nad labem') || dLow.includes('mostu a litvinova') || dLow.includes('chomutova') || dLow.includes('teplice')) kraj = 'Ústecký kraj';
  else if (dLow.includes('ceske budejovice') && dLow.includes('dopravni podnik')) kraj = 'Jihočeský kraj';
  else if (dLow.includes('hradce kralove')) kraj = 'Královéhradecký kraj';
  else if (dLow.includes('mesta pardubic')) kraj = 'Pardubický kraj';
  else if (dLow.includes('mesta jihlavy')) kraj = 'Kraj Vysočina';
  else if (dLow.includes('karlovy vary') || dLow.includes('marianske lazne') || dLow.includes('cheb')) kraj = 'Karlovarský kraj';
  else if (dLow.includes('mlada boleslav')) kraj = 'Středočeský kraj';

  const ved = String(vedClass || '').toUpperCase();
  let kategorie = 'Regionální / příměstská';
  if (ved === 'VEDMZ') { kategorie = 'Mezinárodní'; integrovany = false; }
  else if (ved === 'VEDDL') { kategorie = 'Dálková'; integrovany = false; }
  else if (dLow.includes('dopravni podnik') || dLow.includes('mestsk')) { kategorie = 'MHD'; }

  const cistyDopravce = normalizujDopravce(dopravceText) || fallbackIds;
  return {
    kraj,
    dopravceId: slugifyId(cistyDopravce),
    dopravceNazev: cistyDopravce,
    typ,
    integrovany,
    kategorie
  };
}

function parsujIdosStranku(html, pageIndex) {
  const vysledky = [];
  const bloky = html.split(/<TABLE\s+class=["']?CB["']?/i).slice(1);
  const ted = formatDatumCas().plnyText;

  for (const blok of bloky) {
    if (!blok.includes('Down.aspx')) continue;

    const mKod = blok.match(/Linka(?:&nbsp;|\s)*<b>\s*(\d{4,6})\s*<\/b>/i);
    // DŮLEŽITÉ: IDOS používá VedMZ (mezinárodní), VedDL (dálkové), VedPRIM (příměstské/MHD)
    const mTrasa = blok.match(/<td[^>]*class=["']?(Ved[A-Za-z0-9_]+)["']?[^>]*>([\s\S]*?)<\/td>/i);
    const vedClass = mTrasa ? mTrasa[1] : '';
    const trasa = mTrasa ? dekodujHtml(mTrasa[2]) : '';

    const dopravci = [];
    for (const mD of blok.matchAll(/<a[^>]*class=["']?ABrickDpr["']?[^>]*>([\s\S]*?)<\/a>/gi)) {
      const txt = dekodujHtml(mD[1]);
      if (txt && !dopravci.includes(txt)) dopravci.push(txt);
    }
    const hlavniDopravce = dopravci[0] || '';

    for (const mPdf of blok.matchAll(/<a[^>]+href=["']([^"']*Down\.aspx\?f=pdf\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const relUrl = dekodujHtml(mPdf[1]);
      const fullUrl = relUrl.startsWith('http') ? relUrl : `http://portal.idos.cz/${relUrl.replace(/^\/+/, '')}`;
      const textOdkazu = dekodujHtml(mPdf[2]);
      const zUrl = extrahujKodLinkyZUrlNeboNazvu(fullUrl, '');
      const kodLinky = zUrl.kodLinky !== '000000'
        ? zUrl.kodLinky
        : (mKod ? mKod[1].padStart(6, '0') : '000000');
      const linka = formatujCisloLinky(kodLinky);
      const mDatum = textOdkazu.match(/(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/);
      const datumPlatnosti = mDatum
        ? `${mDatum[1].padStart(2, '0')}.${mDatum[2].padStart(2, '0')}.${mDatum[3]}`
        : formatDatumCas().datum;

      const meta = rozpoznejMetadataZLinky(kodLinky, hlavniDopravce, trasa, vedClass);
      const mSoubor = fullUrl.match(/\b(L\d{6}_\d{6}_\d+\.pdf)\b/i);

      vysledky.push({
        id: `${kodLinky}|${datumPlatnosti}|${fullUrl}`,
        zdroj: 'IDOS',
        kodLinky,
        linka,
        kraj: meta.kraj,
        dopravceId: meta.dopravceId,
        dopravcePdf: meta.dopravceNazev,
        vsichniDopravci: dopravci.map(normalizujDopravce).filter(Boolean),
        typ: meta.typ,
        kategorie: meta.kategorie,
        integrovany: meta.integrovany,
        trasa: trasa || `Linka ${linka} (${meta.kraj})`,
        datumPlatnosti,
        platnost: textOdkazu || `platnost od ${datumPlatnosti}`,
        url: fullUrl,
        nazevSouboru: mSoubor ? mSoubor[1].toUpperCase() : '',
        hloubka: pageIndex,
        naposledyZkontrolovano: ted
      });
    }
  }
  return vysledky;
}

async function fetchTextWin1250(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'cs-CZ,cs;q=0.9'
      }
    });
    if (!resp.ok) return { ok: false, status: resp.status, html: '' };
    const buf = Buffer.from(await resp.arrayBuffer());
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    const html = ct.includes('utf-8')
      ? buf.toString('utf8')
      : new TextDecoder('windows-1250').decode(buf);
    return { ok: true, status: resp.status, html };
  } catch (err) {
    return { ok: false, status: 0, html: '', error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

async function syncIdos({ maxPages = 260, concurrency = 8, onProgress = null } = {}) {
  const existingPath = path.join(DATA_DIR, 'idos_platnosti.json');
  let existing = [];
  try {
    existing = JSON.parse(fs.readFileSync(existingPath, 'utf8'));
  } catch { existing = []; }

  const scraped = [];
  let page = 0;
  let emptyStreak = 0;
  let pagesFetched = 0;

  while (page < maxPages && emptyStreak < 3) {
    const batch = [];
    for (let i = 0; i < concurrency && (page + i) < maxPages; i++) {
      batch.push(page + i);
    }

    const results = await Promise.all(batch.map(async pIdx => {
      const url = `http://portal.idos.cz/Search.aspx?c=7&mi=2&io=-1&sv=&p=${pIdx}`;
      const res = await fetchTextWin1250(url);
      if (!res.ok) return { pIdx, items: [], ok: false };
      return { pIdx, items: parsujIdosStranku(res.html, pIdx), ok: true };
    }));

    for (const r of results) {
      pagesFetched++;
      if (r.items.length === 0) emptyStreak++;
      else {
        emptyStreak = 0;
        scraped.push(...r.items);
      }
    }

    page += batch.length;
    if (typeof onProgress === 'function') {
      onProgress({ faze: 'IDOS', stranky: pagesFetched, nalezeno: scraped.length });
    }
  }

  // Indexovat čerstvé reálné trasy a dopravce podle kodLinky (pro dědění i na starší archivní verze)
  const freshMetaByKod = new Map();
  for (const item of scraped) {
    if (item.kodLinky && item.kodLinky !== '000000') {
      freshMetaByKod.set(item.kodLinky, item);
    }
  }

  const noveZaznamy = [];
  const ted = formatDatumCas().plnyText;
  const vyslednaMapa = new Map();

  for (const old of existing) {
    if (!old || !old.url) continue;
    const zUrl = extrahujKodLinkyZUrlNeboNazvu(old.url, old.nazevSouboru);
    const kod = old.kodLinky && old.kodLinky !== '000000' ? old.kodLinky : zUrl.kodLinky;
    const fresh = freshMetaByKod.get(kod);
    const dopText = (fresh && fresh.dopravcePdf) || old.dopravcePdf || '';
    const trasaText = (fresh && fresh.trasa) || (old.trasa && !/^platnost od |^Linka \S+ \(/i.test(old.trasa) ? old.trasa : '');
    const meta = rozpoznejMetadataZLinky(kod, dopText, trasaText);
    const stavStazeni = normalizujStavStazeni(old.stavStazeni, old.stazeno);
    const cistyKraj = normalizujKraj((fresh && fresh.kraj) || old.kraj, meta.kraj) || meta.kraj;

    vyslednaMapa.set(old.url, {
      ...old,
      zdroj: 'IDOS',
      kodLinky: kod,
      linka: formatujCisloLinky(kod),
      kraj: cistyKraj,
      dopravceId: (fresh && fresh.dopravceId) || meta.dopravceId,
      dopravcePdf: (fresh && fresh.dopravcePdf) || meta.dopravceNazev,
      vsichniDopravci: (fresh && fresh.vsichniDopravci) || old.vsichniDopravci || [meta.dopravceNazev],
      typ: (fresh && fresh.typ) || meta.typ,
      kategorie: (fresh && fresh.kategorie) || meta.kategorie,
      integrovany: fresh ? fresh.integrovany : meta.integrovany,
      trasa: trasaText || `Linka ${formatujCisloLinky(kod)} (${cistyKraj})`,
      stavStazeni,
      stazeno: stavStazeni === 'STAŽENO'
    });
  }

  let aktualizovanoTras = 0;
  for (const item of scraped) {
    const old = vyslednaMapa.get(item.url);
    if (old) {
      vyslednaMapa.set(item.url, {
        ...old,
        ...item,
        stazeno: old.stazeno,
        stavStazeni: old.stavStazeni,
        souborId: old.souborId || '',
        driveFileUrl: old.driveFileUrl || '',
        stazenoDne: old.stazenoDne || '',
        nazevSouboru: old.nazevSouboru || item.nazevSouboru
      });
      aktualizovanoTras++;
    } else {
      const novy = {
        ...item,
        stazeno: false,
        stavStazeni: 'ČEKÁ',
        souborId: '',
        driveFileUrl: ''
      };
      vyslednaMapa.set(item.url, novy);
      noveZaznamy.push(novy);
    }
  }

  const finalList = Array.from(vyslednaMapa.values());
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(existingPath, JSON.stringify(finalList, null, 2), 'utf8');

  // Aktualizovat novinky_idos.json s reálnými trasami (nahradit staré obecné popisky)
  const novinkyPath = path.join(DATA_DIR, 'novinky_idos.json');
  let novinky = [];
  try { novinky = JSON.parse(fs.readFileSync(novinkyPath, 'utf8')); } catch { novinky = []; }
  if (!Array.isArray(novinky)) novinky = [];

  // Obohatit existující novinky o nové reálné trasy
  for (const n of novinky) {
    const fresh = freshMetaByKod.get(n.kodLinky);
    if (fresh) {
      n.trasa = fresh.trasa;
      n.nazev = `${fresh.linka} · ${fresh.trasa}`;
      n.dopravce = fresh.dopravcePdf;
      n.kraj = fresh.kraj;
    }
  }

  if (noveZaznamy.length > 0) {
    const existUrls = new Set(novinky.map(n => n.url));
    let nextId = novinky.reduce((m, n) => Math.max(m, Number(n.id) || 0), 0) + 1;
    for (const p of noveZaznamy.slice(0, 60)) {
      if (existUrls.has(p.url)) continue;
      novinky.unshift({
        id: nextId++,
        typ: 'JIZDNI_RAD',
        stav: 'NOVA',
        kraj: p.kraj,
        dopravce: p.dopravcePdf,
        dopravceId: p.dopravceId,
        kodLinky: p.kodLinky,
        linka: p.linka,
        nazev: `${p.linka} · ${p.trasa}`,
        trasa: p.trasa,
        platnost: p.platnost,
        platnostOd: p.datumPlatnosti,
        url: p.url,
        stavStazeni: p.stavStazeni,
        duvod: 'Nově nalezený jízdní řád na IDOS',
        cas: ted,
        zaznamenano: ted
      });
    }
  }
  fs.writeFileSync(novinkyPath, JSON.stringify(novinky.slice(0, 200), null, 2), 'utf8');

  const sRealnouTrasou = finalList.filter(x => x.trasa && !/^platnost od |^Linka \S+ \(/i.test(x.trasa)).length;
  return {
    pagesFetched,
    scrapedCount: scraped.length,
    totalCount: finalList.length,
    updatedRoutes: aktualizovanoTras,
    withRealRoute: sRealnouTrasou,
    newItems: noveZaznamy.length
  };
}

function rozpoznejKrajTrateSZ(cisloTrate, trasaText) {
  const t = stripDiacritics(trasaText);
  const n = parseInt(cisloTrate, 10) || 0;
  if (n <= 9) return 'Celá ČR';
  if (/zlin|otrokovice|vsetin|uherske|kromeriz|vizovice|bylnice|valasske mezirici|roznov/.test(t)) return 'Zlínský kraj';
  if (/ostrava|opava|frydek|bohumin|karvina|havirov|trinec|krnov|novy jicin|studenka/.test(t)) return 'Moravskoslezský kraj';
  if (/olomouc|prerov|prostejov|sumperk|jesenik|zabreh|hranice|litovel/.test(t)) return 'Olomoucký kraj';
  if (/brno|breclav|znojmo|hodonin|blansko|vyskov|tisnov|kurim|mikulov/.test(t)) return 'Jihomoravský kraj';
  if (/jihlava|havlickuv brod|zdar|trebic|pelhrimov|svetla nad sazavou|telc/.test(t)) return 'Kraj Vysočina';
  if (/pardubice|ceska trebova|chrudim|svitavy|usti nad orlici|letohrad|chotebor/.test(t)) return 'Pardubický kraj';
  if (/hradec kralove|trutnov|nachod|jicin|rychnov|jaromer|tyniste|vrchlabi/.test(t)) return 'Královéhradecký kraj';
  if (/liberec|jablonec|turnov|ceska lipa|semily|tanvald|stara paka|frydlant/.test(t)) return 'Liberecký kraj';
  if (/usti nad labem|decin|most|chomutov|teplice|louny|litomerice|rumburk|kadan|bilina/.test(t)) return 'Ústecký kraj';
  if (/karlovy vary|cheb|sokolov|marianske lazne|as|nejdek|kraslice/.test(t)) return 'Karlovarský kraj';
  if (/plzen|klatovy|domazlice|rokycany|tachov|susice|stribro|horazdovice/.test(t)) return 'Plzeňský kraj';
  if (/ceske budejovice|tabor|pisek|strakonice|jindrichuv hradec|cesky krumlov|veseli nad luznici|prachatice/.test(t)) return 'Jihočeský kraj';
  if (/kolin|kladno|beroun|benesov|mlada boleslav|nymburk|rakovnik|kutna hora|pribram|pecky|kourim|becvary|kralupy|vsetaty|cercany|lysa/.test(t)) return 'Středočeský kraj';
  if (/praha/.test(t) && n < 220) return 'Hlavní město Praha';

  if (n >= 10 && n <= 19) return 'Středočeský kraj';
  if (n >= 20 && n <= 49) return 'Královéhradecký kraj';
  if (n >= 60 && n <= 79) return 'Středočeský kraj';
  if (n >= 80 && n <= 99) return 'Ústecký kraj';
  if (n >= 110 && n <= 139) return 'Středočeský kraj';
  if (n >= 140 && n <= 149) return 'Karlovarský kraj';
  if (n >= 160 && n <= 199) return 'Plzeňský kraj';
  if (n >= 200 && n <= 229) return 'Jihočeský kraj';
  if (n >= 230 && n <= 269) return 'Jihomoravský kraj';
  if (n >= 270 && n <= 319) return 'Olomoucký kraj';
  return 'Moravskoslezský kraj';
}

function ocistiNazevTrateSZ(trasa) {
  let s = String(trasa || '').trim();
  // Odstranit zatoulanou neuzavřenou závorku na konci (např. "Praha – ... – Chałupki)")
  const openCount = (s.match(/\(/g) || []).length;
  const closeCount = (s.match(/\)/g) || []).length;
  if (closeCount > openCount && s.endsWith(')')) {
    s = s.slice(0, -1).trim();
  }
  return s;
}

async function syncVlakySZ() {
  const docsLinks = nactiOdkazyZDocs();
  const zdrojeUrl = Array.from(new Set([
    'https://www.spravazeleznic.cz/cestujici/jizdni-rad',
    ...docsLinks.vlaky
  ]));

  const ted = formatDatumCas().plnyText;
  const vlaky = [];
  const videne = new Set();

  for (const url of zdrojeUrl) {
    if (/\.pdf(\?|$)/i.test(url)) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let html = '';
    try {
      const resp = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0' }
      });
      if (!resp.ok) continue;
      html = await resp.text();
    } catch {
      continue;
    } finally {
      clearTimeout(timer);
    }

    const decoded = html.replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCharCode(parseInt(x, 16)));
    for (const mRow of decoded.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const row = mRow[1];
      const mLink = row.match(/<a[^>]+href=["']([^"']*\/k(\d{3})[^"']*\.pdf[^"']*)["'][^>]*>([\s\S]*?)<\/a>/i);
      if (!mLink) continue;
      const pdfUrl = mLink[1].startsWith('http') ? mLink[1] : `https://www.spravazeleznic.cz${mLink[1]}`;
      const cisloTrate = mLink[2];
      const tds = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(x => dekodujHtml(x[1]));
      const trasa = ocistiNazevTrateSZ(tds[1] || `Železniční trať ${cisloTrate}`);
      if (videne.has(pdfUrl)) continue;
      videne.add(pdfUrl);

      const jeZmena = /změna|zmena/i.test(pdfUrl);
      const kraj = rozpoznejKrajTrateSZ(cisloTrate, trasa);

      vlaky.push({
        id: `SZ-${cisloTrate}|13.12.2026|${pdfUrl}`,
        zdroj: 'SŽ',
        kodLinky: `SZ${cisloTrate}`,
        linka: `Trať ${cisloTrate}`,
        kraj,
        dopravceId: 'sprava-zeleznic',
        dopravcePdf: 'Správa železnic (Knižní JŘ)',
        typ: 'vlaky',
        kategorie: parseInt(cisloTrate, 10) <= 9 ? 'Dálková železnice' : 'Regionální železnice',
        integrovany: true,
        trasa,
        datumPlatnosti: '13.12.2026',
        platnost: jeZmena ? 'JŘ 2026/2027 (změna za tisku)' : 'JŘ 2026/2027 (od 13.12.2026)',
        url: pdfUrl,
        nazevSouboru: `k${cisloTrate}.pdf`,
        stazeno: true,
        stavStazeni: 'STAŽENO',
        naposledyZkontrolovano: ted
      });
    }
  }

  if (vlaky.length > 0) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, 'vlaky_sz.json'), JSON.stringify(vlaky, null, 2), 'utf8');
  }
  return { count: vlaky.length, zdroje: zdrojeUrl.length };
}

/**
 * Automaticky projde všechny vlastní odkazy z docs/*.md a docs/*.txt
 * (přímé PDF odkazy nebo stránky dopravců, ze kterých vytáhne všechny PDF odkazy)
 * -> data/vlastni_odkazy.json
 */
async function syncVlastniOdkazy() {
  const docsLinks = nactiOdkazyZDocs();
  const items = [];
  const seen = new Set();
  const ted = formatDatumCas().plnyText;
  const dateInfo = formatDatumCas();

  const pridejPdf = (pdfUrl, nazevHint, zdrojSoubor) => {
    if (!pdfUrl || seen.has(pdfUrl)) return;
    seen.add(pdfUrl);
    let host = 'vlastni';
    let fn = 'jizdni_rad.pdf';
    try {
      const u = new URL(pdfUrl);
      host = u.hostname.replace(/^www\./i, '');
      fn = decodeURIComponent(u.pathname.split('/').pop() || 'jizdni_rad.pdf');
    } catch {}
    const cleanNazev = dekodujHtml(nazevHint || fn.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ')).trim() || fn;
    const slug = slugifyId(`${host}-${fn}`).slice(0, 22).toUpperCase();
    const jeVlak = /vlak|trat|cd\.cz|spravazeleznic|regiojet|leoexpress/i.test(`${pdfUrl} ${cleanNazev}`);
    items.push({
      id: `ODKAZ-${slug}|${pdfUrl}`,
      zdroj: `Odkazy (${zdrojSoubor})`,
      kodLinky: `ODK_${slug}`,
      linka: cleanNazev.slice(0, 16),
      kraj: 'Celá ČR',
      dopravceId: slugifyId(host),
      dopravcePdf: host,
      vsichniDopravci: [host],
      typ: jeVlak ? 'vlaky' : 'autobusy',
      kategorie: 'Vlastní odkaz',
      integrovany: false,
      trasa: cleanNazev,
      datumPlatnosti: dateInfo.datum,
      platnost: `Stažený odkaz (${host})`,
      url: pdfUrl,
      nazevSouboru: fn,
      stazeno: false,
      stavStazeni: 'ČEKÁ',
      naposledyZkontrolovano: ted
    });
  };

  for (const entry of docsLinks.ostatni) {
    const u = entry.url;
    if (/\.pdf(\?|$)/i.test(u)) {
      pridejPdf(u, '', entry.soubor);
      continue;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const resp = await fetch(u, {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0' }
      });
      if (!resp.ok) continue;
      const ctype = (resp.headers.get('content-type') || '').toLowerCase();
      if (ctype.includes('application/pdf')) {
        pridejPdf(u, '', entry.soubor);
        continue;
      }
      const html = await resp.text();
      const re = /<a\b[^>]*href=["']([^"']+\.pdf(?:\?[^"']*)?)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let m;
      let perPage = 0;
      while ((m = re.exec(html)) !== null && perPage < 250) {
        try {
          const abs = new URL(m[1].replace(/&amp;/g, '&'), u).toString();
          pridejPdf(abs, m[2], entry.soubor);
          perPage++;
        } catch {}
      }
    } catch {
      // ignorovat nedostupný vlastní odkaz
    } finally {
      clearTimeout(timer);
    }
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, 'vlastni_odkazy.json'), JSON.stringify(items, null, 2), 'utf8');
  return { count: items.length, zdroje: docsLinks.ostatni.length };
}

function readJsonWithBom(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return JSON.parse(buf.slice(2).toString('utf16le'));
  }
  return JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
}

function buildDszoFromRaw() {
  const rawPath = path.join(DATA_DIR, 'dszo_raw.json');
  if (!fs.existsSync(rawPath)) return { count: 0 };
  const raw = readJsonWithBom(rawPath);
  const ted = formatDatumCas().plnyText;
  const items = [];

  for (const f of raw) {
    const name = String(f.name || '');
    if (!name.toLowerCase().endsWith('.pdf')) continue;

    const driveView = `https://drive.google.com/file/d/${f.id}/view`;
    const drivePreview = `https://drive.google.com/file/d/${f.id}/preview`;

    const mLinka = name.match(/^(\d{2})([ab])\.pdf$/i);
    const mNocni = name.match(/^N([ab])\.pdf$/i);

    if (mLinka) {
      const cislo = parseInt(mLinka[1], 10);
      const smer = mLinka[2].toUpperCase();
      const jeTrolejbus = cislo >= 1 && cislo <= 14;
      items.push({
        id: `DSZO-${mLinka[1]}-${smer}|13.12.2026`,
        zdroj: 'DSZO',
        kodLinky: `DSZO${mLinka[1]}`,
        linka: String(cislo),
        kraj: 'Zlínský kraj',
        dopravceId: 'dszo',
        dopravcePdf: 'DSZO – Zlín a Otrokovice',
        typ: jeTrolejbus ? 'trolejbusy' : 'autobusy',
        kategorie: 'MHD',
        integrovany: true,
        trasa: `MHD Zlín/Otrokovice – ${jeTrolejbus ? 'trolejbus' : 'autobus'} č. ${cislo}`,
        datumPlatnosti: '13.12.2026',
        platnost: `platnost od 13.12.2026 (směr ${smer})`,
        url: driveView,
        driveFileUrl: driveView,
        previewUrl: drivePreview,
        souborId: f.id,
        nazevSouboru: name,
        stazeno: true,
        stavStazeni: 'STAŽENO',
        naposledyZkontrolovano: ted
      });
    } else if (mNocni) {
      const smer = mNocni[1].toUpperCase();
      items.push({
        id: `DSZO-N-${smer}|13.12.2026`,
        zdroj: 'DSZO',
        kodLinky: 'DSZON',
        linka: 'N',
        kraj: 'Zlínský kraj',
        dopravceId: 'dszo',
        dopravcePdf: 'DSZO – Zlín a Otrokovice',
        typ: 'autobusy',
        kategorie: 'MHD (noční)',
        integrovany: true,
        trasa: 'MHD Zlín/Otrokovice – noční linka N',
        datumPlatnosti: '13.12.2026',
        platnost: `platnost od 13.12.2026 (směr ${smer})`,
        url: driveView,
        driveFileUrl: driveView,
        previewUrl: drivePreview,
        souborId: f.id,
        nazevSouboru: name,
        stazeno: true,
        stavStazeni: 'STAŽENO',
        naposledyZkontrolovano: ted
      });
    } else {
      const cistyNazev = name
        .replace(/\.pdf$/i, '')
        .replace(/[-_]+/g, ' ')
        .replace(/\bJIžní\b/g, 'Jižní')
        .replace(/\bNaměstí\b/g, 'Náměstí')
        .replace(/\bMalenovicekříž\b/g, 'Malenovice kříž');
      const jeTrolejbus = /trolejbus/i.test(name);
      items.push({
        id: `DSZO-DOC-${f.id}`,
        zdroj: 'DSZO',
        kodLinky: `DSZO-${slugifyId(cistyNazev).slice(0, 14).toUpperCase()}`,
        linka: cistyNazev.replace(/^DSZO\s+/i, ''),
        kraj: 'Zlínský kraj',
        dopravceId: 'dszo',
        dopravcePdf: 'DSZO – Zlín a Otrokovice',
        typ: jeTrolejbus ? 'trolejbusy' : 'autobusy',
        kategorie: 'MHD – souhrn / mapa',
        integrovany: true,
        trasa: `DSZO: ${cistyNazev}`,
        datumPlatnosti: '13.12.2026',
        platnost: 'JŘ DSZO od 13.12.2026',
        url: driveView,
        driveFileUrl: driveView,
        previewUrl: drivePreview,
        souborId: f.id,
        nazevSouboru: name,
        stazeno: true,
        stavStazeni: 'STAŽENO',
        naposledyZkontrolovano: ted
      });
    }
  }

  fs.writeFileSync(path.join(DATA_DIR, 'dszo_jr.json'), JSON.stringify(items, null, 2), 'utf8');
  return { count: items.length };
}

/**
 * Stáhne sekci "Ostatní jízdní řády" na portálu IDOS (lanovky, přívozy, lodě a ostatní dopravci)
 * z http://portal.idos.cz/Other/OtherSearch.aspx?type=l -> data/ostatni_idos.json
 */
async function syncIdosOther() {
  const items = [];
  const seenUrl = new Set();
  const ted = formatDatumCas().plnyText;
  const cleanHtml = s => dekodujHtml(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

  for (let pg = 1; pg <= 15; pg++) {
    const pageUrl = pg === 1
      ? 'http://portal.idos.cz/Other/OtherSearch.aspx?type=l'
      : `http://portal.idos.cz/Other/OtherSearch.aspx?type=l&find=&pg=${pg}`;
    const res = await fetchTextWin1250(pageUrl, 15000);
    if (!res.ok || !res.html) break;

    const tables = res.html.match(/<table[^>]*class="LinkListItem"[^>]*>[\s\S]*?<\/table>/gi) || [];
    if (tables.length === 0) break;

    for (let tIdx = 0; tIdx < tables.length; tIdx++) {
      const tbl = tables[tIdx];
      const nameM = tbl.match(/class="LinkListItemLink"[^>]*>([\s\S]*?)<\/div>/i);
      const rawName = cleanHtml(nameM ? nameM[1] : '');

      const rightM = tbl.match(/class="LinkListItemRightCol"[^>]*>([\s\S]*?)<\/td>/i);
      const rightHtml = rightM ? rightM[1] : '';
      const carrM = rightHtml.match(/class="LinkListItemRightColCarr"[^>]*>([\s\S]*?)<\/span>/i);
      const rawCarr = cleanHtml(carrM ? carrM[1] : '');
      const dopNazev = (rawCarr.split(',')[0] || '').trim() || 'Ostatní dopravce (IDOS)';
      const descHtml = rightHtml.replace(/<span[^>]*class="LinkListItemRightColCarr"[^>]*>[\s\S]*?<\/span>/gi, '');
      const descText = cleanHtml(descHtml) || rawName;

      const pdfRe = /<a\b[^>]*href=["']([^"']*Down\.aspx\?f=[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let pm;
      while ((pm = pdfRe.exec(tbl)) !== null) {
        const href = pm[1].replace(/&amp;/g, '&').replace(/^\.\.\//, '');
        const fullUrl = href.startsWith('http') ? href : `http://portal.idos.cz/${href.replace(/^\/+/, '')}`;
        if (seenUrl.has(fullUrl)) continue;
        seenUrl.add(fullUrl);

        const linkText = cleanHtml(pm[2]);
        const datM = linkText.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
        const datumPlatnosti = datM
          ? `${String(datM[1]).padStart(2, '0')}.${String(datM[2]).padStart(2, '0')}.${datM[3]}`
          : '';
        const rawFn = decodeURIComponent(fullUrl.split('/').pop() || '').replace(/[^a-zA-Z0-9._-]/g, '_');
        const slugKod = `OST_${pg}_${tIdx + 1}`;
        const fn = `${slugKod}_${rawFn}`;
        const dopId = 'ost-' + dopNazev.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        const jePrivoz = /privoz|přívoz|lod|loď|plavebn/i.test(`${descText} ${dopNazev}`);
        const jeLanovka = /lanov/i.test(`${descText} ${dopNazev} ${fullUrl}`);

        items.push({
          id: `${slugKod}|${datumPlatnosti}|${fullUrl}`,
          zdroj: 'IDOS',
          kodLinky: slugKod,
          linka: rawName.slice(0, 18) || `OST ${tIdx + 1}`,
          kraj: 'Celá ČR',
          dopravceId: dopId || 'ostatni-idos',
          dopravcePdf: dopNazev,
          vsichniDopravci: [dopNazev],
          typ: 'ostatni',
          kategorie: jePrivoz ? 'Přívoz / lodní doprava' : (jeLanovka ? 'Lanová dráha' : 'Ostatní doprava'),
          integrovany: false,
          trasa: descText || rawName || 'Ostatní jízdní řád',
          datumPlatnosti,
          platnost: linkText || (datumPlatnosti ? `platnost od ${datumPlatnosti}` : 'Aktuální JŘ'),
          url: fullUrl,
          driveFileUrl: '',
          nazevSouboru: fn,
          stazeno: false,
          stavStazeni: 'ČEKÁ',
          naposledyZkontrolovano: ted
        });
      }
    }
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, 'ostatni_idos.json'), JSON.stringify(items, null, 2), 'utf8');
  return { count: items.length };
}

async function runFullSync(onProgress = null) {
  const start = Date.now();
  const dszo = buildDszoFromRaw();
  if (onProgress) onProgress({ faze: 'DSZO', nalezeno: dszo.count });

  let vlaky = { count: 0, error: null };
  try {
    vlaky = await syncVlakySZ();
  } catch (e) {
    vlaky = { count: 0, error: e.message };
  }
  if (onProgress) onProgress({ faze: 'Vlaky SŽ', nalezeno: vlaky.count });

  let ostatni = { count: 0, error: null };
  try {
    ostatni = await syncIdosOther();
  } catch (e) {
    ostatni = { count: 0, error: e.message };
  }
  if (onProgress) onProgress({ faze: 'Lanovky / ostatní', nalezeno: ostatni.count });

  let vlastni = { count: 0, error: null };
  try {
    vlastni = await syncVlastniOdkazy();
  } catch (e) {
    vlastni = { count: 0, error: e.message };
  }
  if (onProgress) onProgress({ faze: 'Vlastní odkazy (docs/)', nalezeno: vlastni.count });

  const idos = await syncIdos({ onProgress });
  return {
    trvaniMs: Date.now() - start,
    dszo,
    vlaky,
    ostatni,
    vlastni,
    idos
  };
}

module.exports = {
  KRAJE_SEZNAM,
  normalizujKraj,
  formatDatumCas,
  normalizujStavStazeni,
  extrahujKodLinkyZUrlNeboNazvu,
  formatujCisloLinky,
  rozpoznejMetadataZLinky,
  nactiOdkazyZDocs,
  syncIdos,
  syncIdosOther,
  syncVlakySZ,
  syncVlastniOdkazy,
  buildDszoFromRaw,
  runFullSync
};

if (require.main === module) {
  console.log('Spouštím opravenou plnou synchronizaci (DSZO + Správa železnic + IDOS)...');
  runFullSync(p => {
    if (p.faze === 'IDOS' && p.stranky % 40 === 0) {
      console.log(`  IDOS: ${p.stranky} stránek, ${p.nalezeno} záznamů...`);
    }
  }).then(res => {
    console.log('SYNC HOTOV:', JSON.stringify(res, null, 2));
  }).catch(err => {
    console.error('SYNC CHYBA:', err);
    process.exit(1);
  });
}
