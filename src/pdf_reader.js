const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const PDF_CACHE_DIR = path.join(DATA_DIR, 'pdf_cache');
const PDF_INDEX_FILE = path.join(DATA_DIR, 'pdf_index.json');
const PDF_INDEX_GZ_FILE = path.join(DATA_DIR, 'pdf_index.json.gz');

const ALLOWED_PDF_HOSTS = new Set([
  'portal.idos.cz',
  'idos.cz',
  'www.idos.cz',
  'www.spravazeleznic.cz',
  'spravazeleznic.cz',
  'www.dszo.cz',
  'dszo.cz',
  'drive.google.com'
]);

let pdfjsPromise = null;
function getPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  }
  return pdfjsPromise;
}

function hashUrl(url) {
  return crypto.createHash('sha1').update(String(url || '')).digest('hex').slice(0, 16);
}

function ensureDirs() {
  fs.mkdirSync(PDF_CACHE_DIR, { recursive: true });
}

function loadPdfIndex() {
  try {
    if (fs.existsSync(PDF_INDEX_FILE)) {
      return JSON.parse(fs.readFileSync(PDF_INDEX_FILE, 'utf8'));
    }
    if (fs.existsSync(PDF_INDEX_GZ_FILE)) {
      const raw = zlib.gunzipSync(fs.readFileSync(PDF_INDEX_GZ_FILE)).toString('utf8');
      return JSON.parse(raw);
    }
    return {};
  } catch {
    return {};
  }
}

function savePdfIndex(indexObj) {
  try {
    ensureDirs();
    const tmp = `${PDF_INDEX_FILE}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(indexObj), 'utf8');
    fs.renameSync(tmp, PDF_INDEX_FILE);
  } catch (err) {
    console.error('Chyba uložení pdf_index.json:', err.message);
  }
}

function loadCachedParsedPdf(url) {
  const file = path.join(PDF_CACHE_DIR, `${hashUrl(url)}.json`);
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function saveCachedParsedPdf(url, parsed) {
  try {
    ensureDirs();
    const file = path.join(PDF_CACHE_DIR, `${hashUrl(url)}.json`);
    fs.writeFileSync(file, JSON.stringify(parsed), 'utf8');
  } catch (err) {
    console.error('Chyba uložení PDF cache:', err.message);
  }
}

function resolveDownloadUrl(rawUrl) {
  const u = String(rawUrl || '').trim();
  const mDrive = u.match(/^https?:\/\/drive\.google\.com\/file\/d\/([^/]+)/i);
  if (mDrive) {
    return `https://drive.google.com/uc?export=download&id=${mDrive[1]}`;
  }
  return u;
}

async function fetchPdfBuffer(rawUrl, timeoutMs = 15000) {
  const target = resolveDownloadUrl(rawUrl);
  let parsedUrl;
  try {
    parsedUrl = new URL(target);
  } catch {
    throw new Error('Neplatná URL PDF');
  }
  if (!ALLOWED_PDF_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
    throw new Error(`Nepovolená doména PDF: ${parsedUrl.hostname}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(parsedUrl.toString(), {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0' }
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    // Ověřit hlavičku %PDF
    const head = buf.subarray(0, 16).toString('ascii');
    if (!head.includes('%PDF')) {
      throw new Error('Zdroj nevrátil binární PDF (možná vyžaduje přihlášení na Google Disku)');
    }
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

function extrahujCasyZCasti(text, povolitMezery = true) {
  const casy = [];
  const seen = new Set();
  const s = String(text || '');

  // 1. Formát s dvojtečkou nebo tečkou: 5:12, 05:12, 14:35
  const reColon = /\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/g;
  let m;
  while ((m = reColon.exec(s)) !== null) {
    const after = s[m.index + m[0].length] || '';
    if (m[0].includes('.') && after === '.') continue; // přeskočit datum 13.12.2026
    const fmt = `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
    if (!seen.has(fmt)) { seen.add(fmt); casy.push(fmt); }
  }

  // 2. Formát IDOS & Správa železnic s mezerou mezi hodinou a minutou: "5  55", "4 09", "14  35"
  if (povolitMezery) {
    // Očistit symboly PUA fontů (\uF000-\uF8FF) a řídicí znaky
    const clean = s.replace(/[\uE000-\uF8FF]/g, ' ');
    const reSpace = /(?:^|[^\d,.:])([01]?\d|2[0-3])\s{1,2}([0-5]\d)(?=$|[^\d,.:])/g;
    let ms;
    while ((ms = reSpace.exec(clean)) !== null) {
      const fmt = `${String(Number(ms[1])).padStart(2, '0')}:${ms[2]}`;
      if (!seen.has(fmt)) { seen.add(fmt); casy.push(fmt); }
    }
  }

  return casy;
}

function ocistiNazevZastavky(raw) {
  return String(raw || '')
    .replace(/[\uE000-\uF8FF]+[\d,\s]*/g, ' ') // PUA ikony a zóny SŽ (např. 500,957)
    .replace(/\.{2,}/g, ' ')
    .replace(/,,+/g, ', ')
    .replace(/,([^\s])/g, ', $1')
    .replace(/\s+/g, ' ')
    .replace(/^[•·\-–\s]+|[•·\-–\s]+$/g, '')
    .trim();
}

function klasifikujRadek(text, rowIdx) {
  const t = String(text || '').trim();
  if (!t) return { typ: 'prazdny', zastavka: '', casy: [] };

  if (rowIdx <= 3 || /^platí od\b|^přepravu zajišťuje|^linka\b|^\d{6}\s+/i.test(t)) {
    return { typ: 'hlavicka', zastavka: '', casy: [] };
  }

  // Poznámky / vysvětlivky
  if (/^(?:[X67§+*A-Z]|1?\d{1,2})\s+(?:jede|nejede|zastávka|spoj|k jízdence|v označených|přestup|nízkopodlaž|bezbariér)|^na lince platí|^tarif|^zavazadla|^dětské kočárky|^idos ©/i.test(t)) {
    return { typ: 'poznamka', zastavka: '', casy: [] };
  }

  // 1. Dvousměrný "motýlkový" IDOS řádek (dálkové a mezinárodní linky – zastávka uprostřed, časy vlevo i vpravo!)
  //    Př.: "... 7 00 ... 15 00 ...  0  0  1  od  Praha,,ÚAN Florenc  ...  M H WC  př  ... 12 30  16 30"
  //    Př.: "... 7 40 ...  338  5  §  1  Wien,,Hbf Wiedner Gürtel  ..................  ... 7 45  8 45"
  const mMotylek = t.match(/^([\s\S]*?\.\.\.\s+)(\d{1,3}\s+(?:\d{1,3}\s+)?\d{1,3}\s+(?:(?:od|př|x|D|S|MHD|\*|!|\+|§\s*\d*)\s+)*)([A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ](?:(?!\.{2})[^\n]){2,68}?)\s*\.{3,}([\s\S]*)$/);
  if (mMotylek) {
    const z = ocistiNazevZastavky(mMotylek[3]);
    if (z.length >= 2 && !/^(platí|přepravu|spoj|linka|idos|vysvětlivky)/i.test(z)) {
      const casyLevo = extrahujCasyZCasti(mMotylek[1], true);
      const casyPravo = extrahujCasyZCasti(mMotylek[4], true);
      const casy = Array.from(new Set([...casyLevo, ...casyPravo])).sort();
      return { typ: 'zastavka', zastavka: z, casy, casySmer1: casyLevo, casySmer2: casyPravo };
    }
  }

  // 2. Klasický jednosměrný IDOS řádek se zastávkou (vč. TPZ sloupce typu "P", "B", "100", "P,0" nebo dvou km sloupců!)
  //    Př.: "0  P  1  od  D  Praha,,U Zvonu  ....................  5  55  6  25"
  //    Př.: "205  205  2  Brno,,Benešova tř.hotel GRAND  ......."
  const mIdos = t.match(/^(?:\d{1,3}\s+)?(?:[A-Za-z0-9,+]{1,8}\s+)?\d{1,3}\s+(?:(?:od|př|x|D|S|MHD|\*|!|\+|§\s*\d*)\s+)*([A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ](?:(?!\.{2})[^\n]){2,70}?)\s*\.{3,}([\s\S]*)$/);
  if (mIdos) {
    const z = ocistiNazevZastavky(mIdos[1]);
    if (z.length >= 2 && !/^(platí|přepravu|spoj|linka|idos)/i.test(z)) {
      const casy = extrahujCasyZCasti(mIdos[2], true);
      return { typ: 'zastavka', zastavka: z, casy };
    }
  }

  // 3. Obecný jízdní řád s tečkami (bez úvodního km/Tč)
  const mZastTecky = t.match(/^(?:\d{1,3}\s+)?([A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ][A-Za-zÁČĎÉĚÍŇÓŘŠŤÚŮÝŽáčďéěíňóřšťúůýž0-9,.\-\s()]{2,60}?)\s*\.{3,}([\s\S]*)$/);
  if (mZastTecky) {
    const z = ocistiNazevZastavky(mZastTecky[1]);
    if (z.length >= 2 && !/^(platí|přepravu|vysvětlivky|poznámky|idos|správa)/i.test(z)) {
      const casy = extrahujCasyZCasti(mZastTecky[2], true);
      return { typ: 'zastavka', zastavka: z, casy };
    }
  }

  // 3. Správa železnic (vlaky ČR): km (volitelné) + Název stanice + PUA symboly/zóny + časy "4 09  4 15  5 30"
  //    Př.: "5  Uherské Hradiště  500,957     4 15   4 21  4 37"
  const mSz = t.match(/^(?:\d{1,3}\s+)?([A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ][A-Za-zÁČĎÉĚÍŇÓŘŠŤÚŮÝŽáčďéěíňóřšťúůýž0-9,.\-\s()]{2,52}?)\s+(?:[\uE000-\uF8FF][\s\S]*)$/);
  if (mSz) {
    const rawRest = t.slice(mSz[0].indexOf(mSz[1]) + mSz[1].length);
    // Odříznout úvodní zóny (např. "500,957" nebo "321 49,50") před prvním časem
    const cleanRest = rawRest.replace(/[\uE000-\uF8FF]+\d+(?:,\d+)*/g, ' ');
    const casy = extrahujCasyZCasti(cleanRest, true);
    const z = ocistiNazevZastavky(mSz[1]).replace(/\s+\d{3}$/, '').trim();
    if (casy.length >= 1 && z.length >= 3 && !/^(ze stanice|do stanice|vlak|trať|platí|přepravu|správa|poznámk)/i.test(z)) {
      return { typ: 'zastavka', zastavka: z, casy };
    }
  }

  // 4. Řádek bez teček a bez PUA symbolů, kde název zastávky přímo předchází časům s dvojtečkou
  const mBezTecek = t.match(/^(?:(?:\d{1,3}|km|Tč)\s+){0,3}(?:(?:od|př|x|D|S|MHD|\*)\s+)*([A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ][A-Za-zÁČĎÉĚÍŇÓŘŠŤÚŮÝŽáčďéěíňóřšťúůýž,.\-\s()]{2,50}?)\s{2,}((?:[01]?\d|2[0-3])[:.][0-5]\d[\s\S]*)$/);
  if (mBezTecek) {
    const z = ocistiNazevZastavky(mBezTecek[1]);
    if (z.length >= 3 && !/^(platí|přepravu|vysvětlivky|poznámky|idos|správa|spoj|vlak|linka|směr|odjezd|příjezd)/i.test(z)) {
      const casy = extrahujCasyZCasti(mBezTecek[2], true);
      return { typ: 'zastavka', zastavka: z, casy };
    }
  }

  return { typ: 'radek', zastavka: '', casy: extrahujCasyZCasti(t, false) };
}

function parsujCasyZeSloupcuRadku(cells) {
  const times = [];
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    // 1. Jedna buňka "07:00" nebo "7.00"
    const mSingle = c.str.match(/^([01]?\d|2[0-3])[:.]([0-5]\d)$/);
    if (mSingle) {
      times.push({ x: c.x, cas: `${String(Number(mSingle[1])).padStart(2, '0')}:${mSingle[2]}` });
      continue;
    }
    // 2. Dvě sousední buňky "7" + "00" (IDOS formát: dx <= 16 px)
    if (/^([01]?\d|2[0-3])$/.test(c.str) && i + 1 < cells.length) {
      const next = cells[i + 1];
      const dx = next.x - c.x;
      if (dx > 0 && dx <= 16 && /^[0-5]\d$/.test(next.str)) {
        times.push({
          x: (c.x + next.x) / 2,
          cas: `${String(Number(c.str)).padStart(2, '0')}:${next.str}`
        });
        i++;
      }
    }
  }
  return times;
}

function extrahujStrukturovaneSpojeSekce(sectionRows, pageNum, headerInfo) {
  const { kmX, tcX, cols } = headerInfo;
  if (!cols.length) return [];

  const leftCols = cols.filter(c => c.side === 'left');
  const rightCols = cols.filter(c => c.side === 'right');
  const jeMotylek = leftCols.length > 0 && rightCols.length > 0;
  const maLeve = leftCols.length > 0;
  const maPrave = rightCols.length > 0;
  const rightMinX = rightCols.length ? Math.min(...rightCols.map(c => c.x)) : 99999;

  // Vypočítat toleranci sloupce (půlka rozestupu sloupců; pro husté tabulky ~9-11 px, pro široké PID/expresní až 26 px)
  const sortedXs = cols.map(c => c.x).sort((a, b) => a - b);
  let minStep = 999;
  for (let i = 1; i < sortedXs.length; i++) {
    const d = sortedXs[i] - sortedXs[i - 1];
    if (d >= 10 && d < minStep) minStep = d;
  }
  if (minStep === 999) minStep = 18;
  const colTol = Math.max(9, Math.min(26, minStep * 0.48));

  const najdiSloupec = (x, povolenaStrana = null) => {
    let best = null;
    let bestD = colTol;
    for (const col of cols) {
      if (povolenaStrana && col.side !== povolenaStrana) continue;
      const d = Math.abs(x - col.x);
      if (d <= bestD) {
        bestD = d;
        best = col;
      }
    }
    return best;
  };

  // Inicializovat mapu spojů
  const spojeMap = new Map();
  for (const col of cols) {
    const smer = jeMotylek ? (col.side === 'left' ? 1 : 2) : 0; // 0 = určí se globálně podle pořadí zastávek
    const key = `${col.side}_${col.spoj}_${col.x}`;
    col.key = key;
    col.smer = smer;
    spojeMap.set(key, {
      spoj: col.spoj,
      smer,
      jeMotylek,
      stranka: pageNum,
      poznamky: [],
      zastavkyMap: new Map() // stopIndex -> { nazev, prijezd, odjezd }
    });
  }

  // Zpracovat řádky pod záhlavím sekce
  const stopNames = []; // pole { idx, nazev }
  let pendingRowBeforeStop = null;
  let lastStopIdx = -1;

  for (let r = 1; r < sectionRows.length; r++) {
    const row = sectionRows[r];
    const t = row.text;

    // Konec tabulky (vysvětlivky / legenda)
    if (/^spoj jede po jiné|^na lince platí|^idos ©|^\d{1,2}\s+(?:jede|nejede)\b|^X\s+jede\b|^©|^zastávka na znamení/i.test(t)) {
      break;
    }

    // Zkontrolovat název zastávky ve středové/zastávkové zóně
    const stopZoneCells = row.cells.filter(c => {
      if (jeMotylek) return c.x >= tcX + 10 && c.x < rightMinX - 18;
      return c.x >= tcX + 10 && c.x < rightMinX - 8;
    });
    const stopZoneText = stopZoneCells.map(c => c.str).join(' ');
    const cleanedStop = ocistiNazevZastavky(
      stopZoneText
        .replace(/^(?:(?:od|př|x|l|p|s|w|m|i|D|S|MHD|\*|!|\+|§\s*\d*|\d{1,2})\s+)+/i, '')
        .replace(/\s+(?:CLO|M|H|WC|MHD|î|od|př)(?:\s+(?:CLO|M|H|WC|MHD|î|od|př))*$/gi, '')
        .replace(/\.{2,}.*$/, '')
    );

    // Zjistit symboly zastávky (CLO, §1, WC, MHD, ♿ H, občerstvení M, metro î, na znamení x)
    const stopSymboly = [];
    if (cleanedStop) {
      const hasTok = re => stopZoneCells.some(c => re.test(c.str));
      if (hasTok(/^CLO$/i) || /\bCLO\b/.test(cleanedStop)) stopSymboly.push('CLO (hraniční přechod bez nástupu/výstupu)');
      if (stopZoneText.includes('§') && /\b1\b/.test(stopZoneText)) stopSymboly.push('§1 (zákaz vnitrostátní přepravy mezi označenými zastávkami)');
      if (hasTok(/^WC$/i)) stopSymboly.push('WC');
      if (hasTok(/^H$/)) stopSymboly.push('♿ bezbariérová');
      if (hasTok(/^MHD$/i)) stopSymboly.push('MHD');
      if (hasTok(/^î$/)) stopSymboly.push('🚇 metro');
      if (hasTok(/^M$/)) stopSymboly.push('🍽 občerstvení');
      if (hasTok(/^x$/)) stopSymboly.push('x na znamení');
    }

    const jePoznamkovyRadek =
      stopNames.length === 0 &&
      !cleanedStop &&
      !/\.\.\./.test(t) &&
      row.cells.every(c => c.str.length <= 5);

    if (jePoznamkovyRadek) {
      for (const c of row.cells) {
        const col = najdiSloupec(c.x);
        if (col) {
          const sp = spojeMap.get(col.key);
          if (sp && !sp.poznamky.includes(c.str)) sp.poznamky.push(c.str);
        }
      }
      continue;
    }

    // Zjistit příznaky př/od pro levou i pravou stranu
    const leftMarkCell = row.cells.find(c => c.x >= tcX - 5 && c.x <= tcX + 25 && /^(od|př)$/i.test(c.str));
    const rightMarkCell = jeMotylek
      ? row.cells.find(c => c.x >= rightMinX - 55 && c.x < rightMinX - 5 && /^(od|př)$/i.test(c.str))
      : null;

    const jePrOdRadekBezZastavky = !cleanedStop && (leftMarkCell || rightMarkCell);

    if (cleanedStop && cleanedStop.length >= 2 && /[A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ]/.test(cleanedStop)) {
      const stopIdx = stopNames.length;
      stopNames.push({ idx: stopIdx, nazev: cleanedStop, symboly: stopSymboly });
      lastStopIdx = stopIdx;

      if (pendingRowBeforeStop) {
        priradCasyZRadkuKeSloupcum(pendingRowBeforeStop, stopIdx, cleanedStop, stopSymboly, najdiSloupec, spojeMap, maLeve, maPrave, jeMotylek, tcX, kmX, rightMinX);
        pendingRowBeforeStop = null;
      }

      priradCasyZRadkuKeSloupcum(row, stopIdx, cleanedStop, stopSymboly, najdiSloupec, spojeMap, maLeve, maPrave, jeMotylek, tcX, kmX, rightMinX);
    } else if (jePrOdRadekBezZastavky) {
      const prevStop = lastStopIdx >= 0 ? stopNames[lastStopIdx] : null;
      const prevHasTimes = prevStop && Array.from(spojeMap.values()).some(sp => sp.zastavkyMap.has(prevStop.idx));
      if (prevStop && !prevHasTimes) {
        priradCasyZRadkuKeSloupcum(row, prevStop.idx, prevStop.nazev, prevStop.symboly || [], najdiSloupec, spojeMap, maLeve, maPrave, jeMotylek, tcX, kmX, rightMinX);
      } else if (prevStop && leftMarkCell && /^od$/i.test(leftMarkCell.str)) {
        priradCasyZRadkuKeSloupcum(row, prevStop.idx, prevStop.nazev, prevStop.symboly || [], najdiSloupec, spojeMap, maLeve, maPrave, jeMotylek, tcX, kmX, rightMinX);
      } else {
        pendingRowBeforeStop = row;
      }
    }
  }

  // Sestavit finální čisté pole spojů (pro Směr 2 na motýlku otočit zastávky ZDOLA NAHORU!)
  const sectionStopsFwd = stopNames.map(s => ({ nazev: s.nazev, symboly: s.symboly && s.symboly.length ? s.symboly : undefined }));
  const sectionStopsRev = sectionStopsFwd.slice().reverse();
  const vysledek = [];
  for (const col of cols) {
    const sp = spojeMap.get(col.key);
    const stops = Array.from(sp.zastavkyMap.entries())
      .sort((a, b) => (jeMotylek && sp.smer === 2 ? b[0] - a[0] : a[0] - b[0]))
      .map(([idx, v]) => ({ ...v, stopIdx: idx }));

    if (stops.length < 2) continue;
    const prvni = stops[0];
    const posledni = stops[stops.length - 1];
    vysledek.push({
      spoj: sp.spoj,
      smer: sp.smer,
      stranka: sp.stranka,
      smerNazev: `${prvni.nazev} → ${posledni.nazev}`,
      poznamky: sp.poznamky,
      odjezdPrvni: prvni.odjezd || prvni.prijezd || '',
      prijezdPosledni: posledni.prijezd || posledni.odjezd || '',
      zastavky: stops,
      _sectionStops: (jeMotylek && sp.smer === 2) ? sectionStopsRev : sectionStopsFwd
    });
  }
  return vysledek;
}

function extrahujStrukturovaneSpojeStranky(structuredRows, pageNum) {
  // 1. Nejprve zkontrolovat, zda jde o vlakový JŘ Správy železnic (obsahuje buňku "Vlak" v hlavičce)
  const jeVlakStranka = structuredRows.slice(0, 15).some(r =>
    r.cells.some(c => /^Vlak/i.test(c.str))
  );
  if (jeVlakStranka) {
    return extrahujStrukturovaneVlakyStranky(structuredRows, pageNum);
  }

  // 2. IDOS / PID / MHD autobusy & trolejbusy & tramvaje: najít VŠECHNY řádky záhlaví "km / Tč" na stránce
  const headers = [];
  for (let r = 0; r < structuredRows.length; r++) {
    const cells = structuredRows[r].cells;
    const tcCell = cells.find(c => /^Tč$/i.test(c.str));
    const kmCell = cells.find(c => /^km$/i.test(c.str));
    if (!tcCell && !kmCell) continue;

    const kX = kmCell ? kmCell.x : tcCell.x - 18;
    const tX = tcCell ? tcCell.x : kmCell.x + 18;
    const foundCols = [];
    for (const c of cells) {
      if (!/^\d{1,5}$/.test(c.str)) continue;
      if (c.x >= kX - 10 && c.x <= tX + 18) continue;
      foundCols.push({ x: c.x, spoj: c.str, side: c.x < kX - 10 ? 'left' : 'right' });
    }
    if (foundCols.length >= 1) {
      headers.push({ idx: r, kmX: kX, tcX: tX, cols: foundCols });
    }
  }

  if (headers.length > 0) {
    const all = [];
    for (let i = 0; i < headers.length; i++) {
      const start = headers[i].idx;
      const end = i + 1 < headers.length ? headers[i + 1].idx : structuredRows.length;
      const sec = extrahujStrukturovaneSpojeSekce(structuredRows.slice(start, end), pageNum, headers[i]);
      for (const sp of sec) all.push(sp);
    }
    return all;
  }

  return [];
}

function extrahujStrukturovaneVlakyStranky(structuredRows, pageNum) {
  let vlakHeaderIdx = -1;
  let vlakLabelX = 130;
  for (let r = 0; r < Math.min(structuredRows.length, 15); r++) {
    const cell = structuredRows[r].cells.find(c => /^Vlak/i.test(c.str));
    if (cell) {
      vlakHeaderIdx = r;
      vlakLabelX = cell.x;
      break;
    }
  }
  if (vlakHeaderIdx === -1) return [];

  // Sesbírat sloupce vlaků z řádku "Vlak" + případného podřádku těsně pod ním (kde bývají čísla vlaků pod ikonou kategorie)
  const rawCols = [];
  const headerY = structuredRows[vlakHeaderIdx].y;
  const headerRowsToScan = [structuredRows[vlakHeaderIdx]];
  if (vlakHeaderIdx + 1 < structuredRows.length && (structuredRows[vlakHeaderIdx + 1].y - headerY) <= 9) {
    const nextRow = structuredRows[vlakHeaderIdx + 1];
    if (!nextRow.cells.some(c => /^(Linka|Dopravce|Ze stanice)/i.test(c.str))) {
      headerRowsToScan.push(nextRow);
    }
  }

  for (const hRow of headerRowsToScan) {
    for (const c of hRow.cells) {
      if (c.x <= vlakLabelX + 12) continue;
      // Vyčistit PUA/řídicí znaky, nechat např. "R 341", "Sp 1650", "4248", "406", "579"
      const cleaned = c.str.replace(/[\u0000-\u001F\uE000-\uF8FF]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!/\d{1,5}/.test(cleaned)) continue;
      const existing = rawCols.find(col => Math.abs(col.x - c.x) <= 10);
      if (existing) {
        if (!existing.spoj.includes(cleaned)) existing.spoj = `${existing.spoj} ${cleaned}`.trim();
        existing.x = (existing.x + c.x) / 2;
      } else {
        rawCols.push({ x: c.x, spoj: cleaned, linka: '', dopravce: '', doStanice: '' });
      }
    }
  }

  if (!rawCols.length) return [];
  rawCols.sort((a, b) => a.x - b.x);
  const firstTrainX = rawCols[0].x;

  let minStep = 24;
  for (let i = 1; i < rawCols.length; i++) {
    const d = rawCols[i].x - rawCols[i - 1].x;
    if (d >= 12 && d < minStep) minStep = d;
  }
  const colTol = Math.max(10, Math.min(15, minStep * 0.56));
  const najdiVlakCol = x => {
    let best = null;
    let bestD = colTol;
    for (const col of rawCols) {
      const d = Math.abs(x - col.x);
      if (d <= bestD) { bestD = d; best = col; }
    }
    return best;
  };

  // Načíst doplňkové řádky Linka / Dopravce a najít začátek stanic
  const spojeMap = new Map();
  rawCols.forEach((col, i) => {
    col.key = `vlak_${pageNum}_${i}_${Math.round(col.x)}`;
    spojeMap.set(col.key, {
      col,
      stops: [] // pole { nazev, prijezd, odjezd }
    });
  });

  let startStationsIdx = vlakHeaderIdx + headerRowsToScan.length;
  for (let r = startStationsIdx; r < Math.min(structuredRows.length, vlakHeaderIdx + 12); r++) {
    const row = structuredRows[r];
    if (row.cells.some(c => /^Linka/i.test(c.str))) {
      for (const c of row.cells) {
        if (c.x <= vlakLabelX + 10) continue;
        const col = najdiVlakCol(c.x);
        if (col) col.linka = c.str.replace(/[\uE000-\uF8FF]/g, '').trim();
      }
      startStationsIdx = r + 1;
    } else if (row.cells.some(c => /^Dopravce/i.test(c.str))) {
      for (const c of row.cells) {
        if (c.x <= vlakLabelX + 10) continue;
        const col = najdiVlakCol(c.x);
        if (col) col.dopravce = c.str.replace(/[\uE000-\uF8FF]/g, '').trim();
      }
      startStationsIdx = r + 1;
    } else if (row.cells.some(c => /^Ze stanice/i.test(c.str))) {
      startStationsIdx = r + 1;
      break;
    }
  }

  const pageStations = [];
  const pageStationsSeen = new Set();

  for (let r = startStationsIdx; r < structuredRows.length; r++) {
    const row = structuredRows[r];
    const t = row.text;

    if (/^Do stanice/i.test(t) || row.cells.some(c => /^Do stanice/i.test(c.str))) {
      for (const c of row.cells) {
        if (c.x <= vlakLabelX + 10) continue;
        const col = najdiVlakCol(c.x);
        if (col && /[A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ]/.test(c.str)) {
          col.doStanice = (col.doStanice ? `${col.doStanice} ` : '') + c.str.trim();
        }
      }
      break;
    }
    if (/^Jízdní řád\s+\d{4}|^Vydala\b/i.test(t)) break;

    // Najít název stanice vlevo (typicky x = 40..125)
    const stationCell = row.cells.find(c => c.x >= 38 && c.x < vlakLabelX - 5 && /[A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ]/.test(c.str));
    if (!stationCell) continue;

    const rawStation = stationCell.str
      .replace(/[\uE000-\uF8FF][\s\S]*$/, '')
      .replace(/\s+\d{3}$/, '')
      .trim();
    const stopNazev = ocistiNazevZastavky(rawStation);
    if (!stopNazev || stopNazev.length < 2 || /^(km|Vlak|Linka|Dopravce|Ze stanice|Do stanice|Správa železnic|Jízdní řád)/i.test(stopNazev)) {
      continue;
    }
    if (!pageStationsSeen.has(stopNazev)) {
      pageStationsSeen.add(stopNazev);
      pageStations.push({ nazev: stopNazev });
    }

    // Příznak příjezd (\uF02F "") vs odjezd (\uF07A "") ve sloupci před vlaky
    const markCell = row.cells.find(c => c.x >= vlakLabelX - 15 && c.x < firstTrainX - 4 && /[\uF02F\uF07A]/.test(c.str));
    const jePrijezd = Boolean(markCell && /\uF02F$/.test(markCell.str));

    // Extrahovat časy ze všech buněk ve sloupcích vlaků
    for (const c of row.cells) {
      if (c.x < firstTrainX - 16) continue;
      const m = c.str.match(/(?:^|[^\d])([01]?\d|2[0-3])\s+([0-5]\d)(?:[^\d]|$)/);
      if (!m) continue;
      const cas = `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
      const col = najdiVlakCol(c.x);
      if (!col) continue;
      const sp = spojeMap.get(col.key);
      if (!sp) continue;

      const last = sp.stops[sp.stops.length - 1];
      if (last && last.nazev === stopNazev) {
        if (jePrijezd) {
          if (!last.prijezd) last.prijezd = cas;
        } else {
          if (!last.odjezd) last.odjezd = cas;
        }
      } else {
        sp.stops.push({
          nazev: stopNazev,
          prijezd: jePrijezd ? cas : '',
          odjezd: jePrijezd ? '' : cas
        });
      }
    }
  }

  const vysledek = [];
  for (const col of rawCols) {
    const sp = spojeMap.get(col.key);
    if (!sp || sp.stops.length < 2) continue;
    const prvni = sp.stops[0];
    const posledni = sp.stops[sp.stops.length - 1];
    const cil = col.doStanice && col.doStanice.length >= 3 ? `${posledni.nazev} (${col.doStanice})` : posledni.nazev;
    const pozn = [];
    if (col.linka) pozn.push(col.linka);
    if (col.dopravce) pozn.push(col.dopravce);
    vysledek.push({
      spoj: col.spoj,
      smer: 0, // přiřadí se globálně podle směru stanic
      stranka: pageNum,
      smerNazev: `${prvni.nazev} → ${cil}`,
      poznamky: pozn,
      odjezdPrvni: prvni.odjezd || prvni.prijezd || '',
      prijezdPosledni: posledni.prijezd || posledni.odjezd || '',
      zastavky: sp.stops,
      _sectionStops: pageStations
    });
  }
  return vysledek;
}

function priradSmerySpojum(spoje) {
  if (!Array.isArray(spoje) || !spoje.length) return;
  const bezSmeru = spoje.filter(s => !s.smer || s.smer === 0);
  if (!bezSmeru.length) return;

  // Z nejdelšího spoje (nebo prvního spoje) sestavit referenční pořadí zastávek pro Směr 1
  const refSpoj = bezSmeru.slice().sort((a, b) => b.zastavky.length - a.zastavky.length)[0];
  const refOrder = new Map();
  refSpoj.zastavky.forEach((z, idx) => {
    const key = z.nazev.toLowerCase();
    if (!refOrder.has(key)) refOrder.set(key, idx);
  });

  for (const sp of bezSmeru) {
    let dopredu = 0;
    let dozadu = 0;
    const idxs = sp.zastavky
      .map(z => refOrder.get(z.nazev.toLowerCase()))
      .filter(v => v !== undefined);
    for (let i = 1; i < idxs.length; i++) {
      if (idxs[i] > idxs[i - 1]) dopredu++;
      else if (idxs[i] < idxs[i - 1]) dozadu++;
    }
    if (dozadu > dopredu) {
      sp.smer = 2;
    } else if (dopredu > dozadu) {
      sp.smer = 1;
    } else {
      // Pokud spoj sdílí jen 1 nebo 0 zastávek s referencí, porovnat první/poslední název s referenčním koncem
      const refFirst = refSpoj.zastavky[0].nazev.toLowerCase();
      const refLast = refSpoj.zastavky[refSpoj.zastavky.length - 1].nazev.toLowerCase();
      const spFirst = sp.zastavky[0].nazev.toLowerCase();
      const spLast = sp.zastavky[sp.zastavky.length - 1].nazev.toLowerCase();
      sp.smer = (spFirst === refLast || spLast === refFirst) ? 2 : 1;
    }
  }
}

function priradCasyZRadkuKeSloupcum(row, stopIdx, stopNazev, stopSymboly, najdiSloupec, spojeMap, maLeve, maPrave, jeMotylek, tcX, kmX, rightMinX) {
  const leftMark = row.cells.find(c => c.x >= tcX - 5 && c.x <= tcX + 25 && /^(od|př)$/i.test(c.str));
  const rightMark = jeMotylek
    ? row.cells.find(c => c.x >= rightMinX - 55 && c.x < rightMinX - 5 && /^(od|př)$/i.test(c.str))
    : null;

  const leftCells = maLeve ? row.cells.filter(c => c.x < (kmX || tcX - 18) - 8) : [];
  const rightCells = maPrave ? row.cells.filter(c => c.x >= rightMinX - 24) : [];

  // Seskupit buňky NEJPRVE podle přesného sloupce spoje (tím se 100% zabrání křížení poznámky ze sloupce A s hodinou ze sloupce B!)
  const zpracujStranu = (cells, side, markCell) => {
    const jePrijezd = markCell && /^př$/i.test(markCell.str);
    const byCol = new Map();
    for (const c of cells) {
      if (/^\.{2,}$/.test(c.str)) continue;
      const col = najdiSloupec(c.x, side);
      if (!col) continue;
      if (!byCol.has(col.key)) byCol.set(col.key, []);
      byCol.get(col.key).push(c);
    }

    for (const [colKey, bucket] of byCol.entries()) {
      const sp = spojeMap.get(colKey);
      if (!sp) continue;
      bucket.sort((a, b) => a.x - b.x);

      let cas = '';
      if (bucket.length === 1) {
        const s0 = bucket[0].str;
        const mSingle = s0.match(/^([01]?\d|2[0-3])[:.]([0-5]\d)$/);
        if (mSingle) {
          cas = `${String(Number(mSingle[1])).padStart(2, '0')}:${mSingle[2]}`;
        } else if (/^(?:\d{1,2}|[X+6H*]{1,4}|\d[A-Z+])$/.test(s0)) {
          // Samostatný štítek poznámky uprostřed tabulky (např. černý rámeček 10, 19, 20, 21 nad Brnem!)
          if (!sp.poznamky.includes(s0)) sp.poznamky.push(s0);
          continue;
        }
      } else if (bucket.length >= 2) {
        // Hledat dvojici HH + MM od konce sloupce (aby předřazený symbol omezení typu "1" před "13 20" nevytvořil falešný čas "01:13"!)
        for (let i = bucket.length - 2; i >= 0; i--) {
          if (/^([01]?\d|2[0-3])$/.test(bucket[i].str) && /^[0-5]\d$/.test(bucket[i + 1].str)) {
            cas = `${String(Number(bucket[i].str)).padStart(2, '0')}:${bucket[i + 1].str}`;
            break;
          }
        }
      }

      if (!cas) continue;
      if (!sp.zastavkyMap.has(stopIdx)) {
        sp.zastavkyMap.set(stopIdx, {
          nazev: stopNazev,
          prijezd: '',
          odjezd: '',
          symboly: Array.isArray(stopSymboly) && stopSymboly.length ? stopSymboly : undefined
        });
      }
      const rec = sp.zastavkyMap.get(stopIdx);
      if (Array.isArray(stopSymboly) && stopSymboly.length && !rec.symboly) rec.symboly = stopSymboly;
      if (jePrijezd) {
        if (!rec.prijezd) rec.prijezd = cas;
      } else {
        if (!rec.odjezd) rec.odjezd = cas;
        else if (!rec.prijezd) { rec.prijezd = rec.odjezd; rec.odjezd = cas; }
      }
    }
  };

  if (maLeve) {
    zpracujStranu(leftCells, 'left', leftMark);
  }
  if (maPrave) {
    zpracujStranu(rightCells, 'right', jeMotylek ? rightMark : leftMark);
  }
}

function extrahujPoznamkyMapuAPodminky(radky) {
  const poznamkyMapa = {};
  const podminky = [];
  const podminkySeen = new Set();

  for (const r of radky) {
    const t = String(r.text || '').trim();
    if (!t) continue;

    // 1. Dvousloupcová i jednosloupcová legenda poznámek (např. "10  nejede 25.12.26, 1.1.27  16  jede 25.12.26, 1.1.27")
    const reLeg = /(?:^|\s{2,})([1-9]\d?|[X67+*])\s+((?:jede|nejede|pokračuje|přestup|vyčká|spoj|zastavuje|nezastavuje|obsluhuje|platí|jen|pouze|v pracovní|v sobotu|v neděli)[\s\S]*?)(?=\s{2,}(?:[1-9]\d?|[X67+*])\s+(?:jede|nejede|pokračuje|přestup|vyčká|spoj|zastavuje|nezastavuje|obsluhuje|platí|jen|pouze)|$)/gi;
    let m;
    while ((m = reLeg.exec(t)) !== null) {
      const kod = m[1].trim();
      const val = m[2].replace(/\s+/g, ' ').trim();
      if (kod && val.length >= 4 && !poznamkyMapa[kod]) {
        poznamkyMapa[kod] = val;
      }
    }

    // 2. Přepravní a tarifní podmínky (dole v PDF)
    if (/^(?:na lince platí|vnitrostátní přeprava|přeprava\b|tarif\b|zavazadla\b|dětské kočárky|jízdní kola|zastávka na znamení)/i.test(t)) {
      const clean = t.replace(/\s+/g, ' ').trim();
      if (!podminkySeen.has(clean)) {
        podminkySeen.add(clean);
        podminky.push(clean);
      }
    }
  }
  return { poznamkyMapa, podminky: podminky.slice(0, 15) };
}

const CZ_MESICE = {
  ledna: 1, unora: 2, brezna: 3, dubna: 4, kvetna: 5, cervna: 6,
  cervence: 7, srpna: 8, zari: 9, rijna: 10, listopadu: 11, prosince: 12
};

function normalizujCzDatum(den, mesicStr, rok) {
  const d = Number(den);
  const y = Number(rok);
  let m = Number(mesicStr);
  if (!m) {
    const key = String(mesicStr || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    m = CZ_MESICE[key] || 0;
  }
  if (!d || !m || !y) return '';
  return `${d}.${m}.${y}`;
}

function extrahujHlavickuAPlatnost(radky) {
  let platnostOd = '';
  let platnostDo = '';
  let platnostText = '';
  let hlavickaKod = '';
  let hlavickaTrasa = '';

  const cleanHeaderRoute = raw => String(raw || '')
    .replace(/\s*plat[ií]\s+od[\s\S]*$/i, '')
    .replace(/[\uE000-\uF8FF]/g, ' ')
    .replace(/\s+\d{3}\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  // 1. Platnost (číselné datum "Platí od 13.12.2026 do 13.6.2030" i české měsíce u vlaků SŽ "Platí od 13. prosince 2026")
  for (const r of radky) {
    const t = String(r.text || '').trim();
    if (!t) continue;
    const mNumOdDo = t.match(/plat[ií]\s+od\s+(\d{1,2})\.(\d{1,2})\.(\d{4})\s+do\s+(\d{1,2})\.(\d{1,2})\.(\d{4})/i);
    if (mNumOdDo) {
      platnostOd = `${Number(mNumOdDo[1])}.${Number(mNumOdDo[2])}.${mNumOdDo[3]}`;
      platnostDo = `${Number(mNumOdDo[4])}.${Number(mNumOdDo[5])}.${mNumOdDo[6]}`;
      platnostText = `Platí od ${platnostOd} do ${platnostDo}`;
      break;
    }
    const mNumOd = t.match(/plat[ií]\s+od\s+(\d{1,2})\.(\d{1,2})\.(\d{4})/i);
    if (mNumOd && !platnostOd) {
      platnostOd = `${Number(mNumOd[1])}.${Number(mNumOd[2])}.${mNumOd[3]}`;
      platnostText = `Platí od ${platnostOd}`;
    }
    const mCzOd = t.match(/plat[ií]\s+od\s+(\d{1,2})\.\s*([a-záčďéěíňóřšťúůýž]+)\s+(\d{4})/i);
    if (mCzOd && !platnostOd) {
      const norm = normalizujCzDatum(mCzOd[1], mCzOd[2], mCzOd[3]);
      if (norm) {
        platnostOd = norm;
        const mJr = t.match(/jízdní\s+řád\s+(\d{4})/i);
        platnostText = mJr ? `Platí od ${platnostOd} (Jízdní řád ${mJr[1]})` : `Platí od ${platnostOd}`;
      }
    }
  }

  // 2. Hlavička linky a trasy (prvních 8 řádků 1. stránky):
  //    a) Klasický IDOS: "000032  Praha - Brno - Wien  Platí od 13.12.2026 do 13.6.2030"
  //    b) PID / IDS: řádek 1 "129  Smíchovské nádraží - Baně", řádek 2 "100129"
  //    c) Vlaky SŽ: " 001  Praha - Česká Třebová - Přerov - Bohumín - Chałupki  001 "
  const topRows = radky.slice(0, 8);
  for (const r of topRows) {
    const t = String(r.text || '').trim();
    if (!t) continue;
    const mIdos6 = t.match(/^(\d{6})\s+([A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ0-9][\s\S]{3,110})$/);
    if (mIdos6 && !/^plat[ií]\s+od/i.test(mIdos6[2])) {
      hlavickaKod = mIdos6[1];
      const tr = cleanHeaderRoute(mIdos6[2]);
      if (tr.length >= 3) hlavickaTrasa = tr;
      break;
    }
    const mSz = t.match(/^[\uE000-\uF8FF]?\s*(\d{3}[a-z]?)\s+([A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ][\s\S]{3,110})$/);
    if (mSz && !/^plat[ií]\s+od|^přepravu/i.test(mSz[2])) {
      hlavickaKod = mSz[1];
      const tr = cleanHeaderRoute(mSz[2]);
      if (tr.length >= 3) hlavickaTrasa = tr;
      break;
    }
    const mPid = t.match(/^([A-Z]?\d{1,4})\s+([A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ][\s\S]{2,90}\s*[-–]\s*[\s\S]{2,90})$/);
    if (mPid && !hlavickaTrasa && !/^plat[ií]\s+od|^přepravu/i.test(mPid[2])) {
      if (!hlavickaKod) hlavickaKod = mPid[1];
      const tr = cleanHeaderRoute(mPid[2]);
      if (tr.length >= 3) hlavickaTrasa = tr;
    }
    const mOnly6 = t.match(/^(\d{6})$/);
    if (mOnly6) hlavickaKod = mOnly6[1];
  }

  return { hlavickaKod, hlavickaTrasa, platnostOd, platnostDo, platnostText };
}

async function extractRowsFromPdfBuffer(buffer, maxPages = 40) {
  const pdfjs = await getPdfJs();
  const data = new Uint8Array(buffer);
  const doc = await pdfjs.getDocument({ data, verbosity: 0, useSystemFonts: true }).promise;

  let numPages = 0;
  let pagesToRead = 0;
  const radky = [];
  const zastavkySet = new Set();
  const zastavkyCasyMap = new Map();
  const poznamky = [];
  const spoje = [];
  let platnostText = '';
  let dopravceDetail = '';
  let globalIdx = 0;

  try {
    numPages = doc.numPages;
    pagesToRead = Math.min(numPages, maxPages);

    for (let p = 1; p <= pagesToRead; p++) {
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();

      const rowsMap = new Map();
      for (const it of content.items) {
        if (!it.str || !it.str.trim()) continue;
        const tx = pdfjs.Util.transform(vp.transform, it.transform);
        const x = tx[4];
        const y = Math.round(tx[5] / 3) * 3;
        if (!rowsMap.has(y)) rowsMap.set(y, []);
        rowsMap.get(y).push({ x, str: it.str.trim() });
      }

      const structuredRows = [...rowsMap.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([y, cells]) => {
          cells.sort((a, b) => a.x - b.x);
          const text = cells.map(c => c.str).join('  ').replace(/\s{3,}/g, '  ').trim();
          return { y, cells, text };
        })
        .filter(r => r.text);

      // Systematická extrakce sloupců spojů (směr TAM / ZPĚT + přesné časy př/od pro každý spoj)
      try {
        const pageSpoje = extrahujStrukturovaneSpojeStranky(structuredRows, p);
        for (const sp of pageSpoje) spoje.push(sp);
      } catch {}

      for (let rIdx = 0; rIdx < structuredRows.length; rIdx++) {
        const text = structuredRows[rIdx].text;
        globalIdx++;

        if (!platnostText && /platí od\s+\d{1,2}\.\d{1,2}\.\d{4}/i.test(text)) {
          platnostText = text;
        }
        if (!dopravceDetail && /přepravu zajišťuje|dopravce\s*:/i.test(text)) {
          dopravceDetail = text;
        }

        const info = klasifikujRadek(text, rIdx);
        if (info.zastavka) {
          zastavkySet.add(info.zastavka);
          if (!zastavkyCasyMap.has(info.zastavka)) zastavkyCasyMap.set(info.zastavka, new Set());
          const setC = zastavkyCasyMap.get(info.zastavka);
          for (const c of info.casy) setC.add(c);
        }
        if (info.typ === 'poznamka') poznamky.push(text);

        radky.push({
          stranka: p,
          cislo: globalIdx,
          typ: info.typ,
          zastavka: info.zastavka || '',
          casy: info.casy || [],
          text
        });
      }
      try { page.cleanup(); } catch {}
    }
  } finally {
    try { await doc.destroy(); } catch {}
  }

  // Přiřadit Směr 1 / Směr 2 globálně podle pořadí zastávek napříč všemi stránkami PDF
  priradSmerySpojum(spoje);

  // Sestavit přesné oficiální pořadí zastávek z PDF pro každý směr (Tč 1 -> Tč 2 -> ... -> Tč N!)
  const smerZastavky = {};
  for (const sp of spoje) {
    const sm = sp.smer || 1;
    const sec = sp._sectionStops;
    if (Array.isArray(sec) && sec.length > 0) {
      if (!smerZastavky[sm] || sec.length > smerZastavky[sm].length) {
        // Dedup zachovávající přesné pořadí v PDF
        const seenS = new Set();
        const cleanSec = [];
        for (const item of sec) {
          if (!item || !item.nazev || seenS.has(item.nazev)) continue;
          seenS.add(item.nazev);
          cleanSec.push(item);
        }
        smerZastavky[sm] = cleanSec;
      }
    }
    delete sp._sectionStops;
  }

  // Pokud máme přesně naparsované spoje a oficiální smerZastavky, vyčistit zastavkySet do přesného pořadí PDF!
  if (Object.keys(smerZastavky).length > 0) {
    zastavkySet.clear();
    for (const sm of Object.keys(smerZastavky).sort((a, b) => Number(a) - Number(b))) {
      for (const z of smerZastavky[sm]) zastavkySet.add(z.nazev);
    }
  }

  // Vytáhnout přesnou hlavičku (kód linky, trasa, Platí od – do vč. vlaků SŽ)
  const hlavicka = extrahujHlavickuAPlatnost(radky);
  if (hlavicka.platnostText) platnostText = hlavicka.platnostText;

  // Vytáhnout přesný slovník poznámek (vč. 2-sloupcové legendy) a přepravních podmínek
  const { poznamkyMapa, podminky } = extrahujPoznamkyMapuAPodminky(radky);

  // Doplnit časy pro uzlové zastávky, kde "př" / "od" leží na sousedním řádku (např. Brno na mezinárodní lince)
  pripojSousedniCasyPrOd(radky, zastavkyCasyMap);

  // Pokud máme přesně naparsované systematické spoje, pro každou zastávku použít POUZE reálné ODJEZDY (ne příjezdy do konečné!)
  const zastavkyOdjezdy = {};
  if (spoje.length > 0) {
    const odjezdyByStop = new Map();
    const odjezdyDetailByStop = new Map();
    for (const sp of spoje) {
      const odkud = sp.zastavky[0]?.nazev || '';
      const cil = (sp.smerNazev || '').split('→').pop().trim();
      const poznList = sp.poznamky || [];
      const poznStr = poznList.slice(0, 3).join(',');
      const poznTxt = poznList.map(k => poznamkyMapa[k] ? `${k}: ${poznamkyMapa[k]}` : '').filter(Boolean).slice(0, 2).join('; ');
      for (let i = 0; i < sp.zastavky.length; i++) {
        const st = sp.zastavky[i];
        zastavkySet.add(st.nazev);
        // Konečná zastávka spoje (bez odjezdu) se neřadí mezi odjezdy z té zastávky!
        if (i === sp.zastavky.length - 1 && !st.odjezd) continue;
        const casOdj = st.odjezd || st.prijezd;
        if (!casOdj) continue;
        if (!odjezdyByStop.has(st.nazev)) odjezdyByStop.set(st.nazev, new Set());
        odjezdyByStop.get(st.nazev).add(casOdj);
        if (!odjezdyDetailByStop.has(st.nazev)) odjezdyDetailByStop.set(st.nazev, new Map());
        const dKey = `${casOdj}|${sp.smer}|${sp.spoj}`;
        if (!odjezdyDetailByStop.get(st.nazev).has(dKey)) {
          const dalsi = sp.zastavky.slice(i + 1, Math.min(sp.zastavky.length - 1, i + 4)).map(x => x.nazev);
          odjezdyDetailByStop.get(st.nazev).set(dKey, {
            c: casOdj,
            pr: st.prijezd && st.prijezd !== casOdj ? st.prijezd : '',
            s: sp.spoj,
            od: odkud !== st.nazev ? odkud : '',
            sm: cil,
            pres: dalsi.length ? dalsi.join(' → ') : '',
            p: poznStr,
            pt: poznTxt
          });
        }
      }
    }
    if (odjezdyByStop.size > 0) {
      zastavkyCasyMap.clear();
      for (const [z, s] of odjezdyByStop.entries()) zastavkyCasyMap.set(z, s);
      for (const [z, dMap] of odjezdyDetailByStop.entries()) {
        zastavkyOdjezdy[z] = Array.from(dMap.values())
          .sort((a, b) => a.c.localeCompare(b.c))
          .slice(0, 120);
      }
    }
  }

  const zastavkyCasy = {};
  let pocetCasu = 0;
  for (const [z, cSet] of zastavkyCasyMap.entries()) {
    const arr = Array.from(cSet).sort();
    if (arr.length > 0) {
      zastavkyCasy[z] = arr;
      pocetCasu += arr.length;
    }
  }

  return {
    schemaVersion: 3,
    pocetStran: numPages,
    prectenoStran: pagesToRead,
    pocetRadku: radky.length,
    pocetCasu,
    pocetSpoju: spoje.length,
    hlavickaKod: hlavicka.hlavickaKod,
    hlavickaTrasa: hlavicka.hlavickaTrasa,
    platnostOd: hlavicka.platnostOd,
    platnostDo: hlavicka.platnostDo,
    platnostText,
    dopravceDetail,
    zastavky: Array.from(zastavkySet),
    smerZastavky,
    zastavkyCasy,
    zastavkyOdjezdy,
    spoje,
    poznamky: poznamky.slice(0, 120),
    poznamkyMapa,
    podminky,
    radky,
    nactenoDne: new Date().toISOString()
  };
}

function pripojSousedniCasyPrOd(radky, zastavkyCasyMap) {
  for (let i = 0; i < radky.length; i++) {
    const r = radky[i];
    if (r.typ !== 'zastavka' || !r.zastavka) continue;
    if (r.casy && r.casy.length > 0) continue;

    const pridane = new Set();
    for (const delta of [-1, 1]) {
      const nb = radky[i + delta];
      if (!nb || nb.typ === 'zastavka' || nb.typ === 'hlavicka' || nb.typ === 'poznamka') continue;
      if (/\b(?:př|od)\b/i.test(nb.text || '')) {
        const c = extrahujCasyZCasti(nb.text, true);
        for (const tm of c) pridane.add(tm);
      }
    }
    if (pridane.size > 0) {
      r.casy = Array.from(pridane).sort();
      if (!zastavkyCasyMap.has(r.zastavka)) zastavkyCasyMap.set(r.zastavka, new Set());
      const sc = zastavkyCasyMap.get(r.zastavka);
      for (const tm of r.casy) sc.add(tm);
    }
  }
}

function buildIndexEntry(url, kodLinky, parsed) {
  const textBlob = [
    parsed.platnostText,
    parsed.dopravceDetail,
    ...parsed.zastavky,
    ...parsed.radky.slice(0, 120).map(r => r.text)
  ].join(' | ').slice(0, 5500);

  return {
    schemaVersion: parsed.schemaVersion || 3,
    kodLinky,
    url,
    pocetStran: parsed.pocetStran,
    pocetRadku: parsed.pocetRadku,
    pocetCasu: parsed.pocetCasu || 0,
    pocetSpoju: (parsed.spoje || []).length,
    hlavickaKod: parsed.hlavickaKod || '',
    hlavickaTrasa: parsed.hlavickaTrasa || '',
    platnostOd: parsed.platnostOd || '',
    platnostDo: parsed.platnostDo || '',
    platnostText: parsed.platnostText,
    dopravceDetail: parsed.dopravceDetail,
    zastavky: parsed.zastavky,
    zastavkyCasy: parsed.zastavkyCasy || {},
    textBlob,
    nactenoDne: parsed.nactenoDne
  };
}

async function readAndCachePdf(url, kodLinky = '', { forceRefresh = false } = {}) {
  if (!url) throw new Error('Chybí URL PDF');
  if (!forceRefresh) {
    const cached = loadCachedParsedPdf(url);
    if (cached && cached.schemaVersion >= 3 && Array.isArray(cached.radky) && cached.radky.length > 0) {
      return { ...cached, fromCache: true };
    }
  }

  const buffer = await fetchPdfBuffer(url);
  const parsed = await extractRowsFromPdfBuffer(buffer, 40);
  const result = { url, kodLinky, ...parsed };
  saveCachedParsedPdf(url, result);

  // Zapsat lehký záznam (vč. všech zastávek, směrů a přesných odjezdů) do globálního fulltextového indexu
  const idx = loadPdfIndex();
  idx[url] = buildIndexEntry(url, kodLinky, parsed);
  savePdfIndex(idx);

  return { ...result, fromCache: false };
}

async function indexBatchPdfs(items, { limit = 50, concurrency = 4, delayMs = 60, onFileDone = null, onProgress = null, onCheckpoint = null, shouldStop = null } = {}) {
  const idx = loadPdfIndex();
  const toProcess = [];
  const unlimited = !limit || Number(limit) <= 0;
  for (const it of items) {
    if (!it || !it.url) continue;
    const existing = idx[it.url];
    // Přeskočit pouze tehdy, pokud už má systematický schemaVersion >= 3!
    if (existing && existing.schemaVersion >= 3) continue;
    // Přeskočit soukromé Google Drive odkazy bez veřejného přístupu v dávce
    if (/drive\.google\.com/i.test(it.url)) continue;
    toProcess.push(it);
    if (!unlimited && toProcess.length >= limit) break;
  }

  let ok = 0;
  let failed = 0;
  let sinceSave = 0;
  let stopped = false;

  for (let i = 0; i < toProcess.length; i += concurrency) {
    if (shouldStop && shouldStop()) {
      stopped = true;
      break;
    }
    const chunk = toProcess.slice(i, i + concurrency);
    await Promise.all(chunk.map(async it => {
      const candidateUrls = Array.isArray(it.urls) && it.urls.length ? it.urls : [it.url];
      let succeeded = false;
      for (const u of candidateUrls) {
        if (!u || /drive\.google\.com/i.test(u)) continue;
        try {
          const buffer = await fetchPdfBuffer(u, 15000);
          const parsed = await extractRowsFromPdfBuffer(buffer, 40);
          saveCachedParsedPdf(u, { url: u, kodLinky: it.kodLinky, ...parsed });
          idx[u] = buildIndexEntry(u, it.kodLinky, parsed);
          ok++;
          sinceSave++;
          succeeded = true;
          if (onFileDone) {
            onFileDone({
              kodLinky: it.kodLinky,
              url: u,
              parsed,
              totalIndexed: Object.keys(idx).length
            });
          }
          break;
        } catch {}
      }
      if (!succeeded) failed++;
    }));

    if (sinceSave >= 50) {
      savePdfIndex(idx);
      sinceSave = 0;
      if (onCheckpoint) onCheckpoint({ ok, failed, totalIndexed: Object.keys(idx).length });
    }

    if (onProgress) {
      onProgress({ zpracovano: ok + failed, celkem: toProcess.length, ok, failed, totalIndexed: Object.keys(idx).length });
    }

    if (delayMs > 0 && i + concurrency < toProcess.length) {
      await new Promise(r => setTimeout(r, delayMs));
    }
  }

  if (sinceSave > 0 || ok > 0) savePdfIndex(idx);
  return { processed: ok + failed, ok, failed, stopped, totalIndexed: Object.keys(idx).length };
}

function reparseAllCachedPdfs() {
  fs.mkdirSync(PDF_CACHE_DIR, { recursive: true });
  const files = fs.readdirSync(PDF_CACHE_DIR).filter(f => f.endsWith('.json'));
  const idx = loadPdfIndex();
  let updated = 0;
  let totalStops = 0;
  let totalTimes = 0;

  for (const f of files) {
    const fp = path.join(PDF_CACHE_DIR, f);
    try {
      const c = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (!c || !c.url || !Array.isArray(c.radky)) continue;
      const zastavkySet = new Set();
      const zastavkyCasyMap = new Map();
      const poznamky = [];

      const newRadky = c.radky.map((r, rIdx) => {
        const info = klasifikujRadek(r.text, rIdx);
        if (info.zastavka) {
          zastavkySet.add(info.zastavka);
          if (!zastavkyCasyMap.has(info.zastavka)) zastavkyCasyMap.set(info.zastavka, new Set());
          const sc = zastavkyCasyMap.get(info.zastavka);
          for (const tm of info.casy) sc.add(tm);
        }
        if (info.typ === 'poznamka') poznamky.push(r.text);
        return { ...r, typ: info.typ, zastavka: info.zastavka || '', casy: info.casy || [] };
      });

      // Doplnit časy pro uzlové zastávky, kde "př" / "od" leží na sousedním řádku (např. Brno na mezinárodní lince)
      pripojSousedniCasyPrOd(newRadky, zastavkyCasyMap);

      const zastavkyCasy = {};
      let pocetCasu = 0;
      for (const [z, cSet] of zastavkyCasyMap.entries()) {
        const arr = Array.from(cSet).sort();
        if (arr.length > 0) {
          zastavkyCasy[z] = arr;
          pocetCasu += arr.length;
        }
      }

      const parsed = {
        ...c,
        pocetCasu,
        zastavky: Array.from(zastavkySet),
        zastavkyCasy,
        poznamky: poznamky.slice(0, 120),
        radky: newRadky
      };
      fs.writeFileSync(fp, JSON.stringify(parsed), 'utf8');
      idx[c.url] = buildIndexEntry(c.url, c.kodLinky || '', parsed);
      updated++;
      totalStops += parsed.zastavky.length;
      totalTimes += pocetCasu;
    } catch {}
  }

  savePdfIndex(idx);
  return { updated, totalStops, totalTimes, totalIndexed: Object.keys(idx).length };
}

module.exports = {
  loadPdfIndex,
  loadCachedParsedPdf,
  readAndCachePdf,
  indexBatchPdfs,
  reparseAllCachedPdfs,
  extrahujHlavickuAPlatnost
};
