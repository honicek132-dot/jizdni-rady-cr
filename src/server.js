const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { URL } = require('url');
const sync = require('./sync');
const pdfReader = require('./pdf_reader');
const calendar = require('./calendar');
const livePositions = require('./live_positions');

const PORT = Number(process.env.PORT || 3000);
const IS_CLOUD = Boolean(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.FLY_APP_NAME || process.env.CLOUD_MODE === '1');
const HOST = process.env.HOST || (IS_CLOUD ? '0.0.0.0' : '127.0.0.1');
const FALLBACK_ADMIN_PIN = String(process.env.ADMIN_PIN || '1234');
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DOCS_DIR = path.join(ROOT_DIR, 'docs');
const AUTO_CONFIG_FILE = 'auto_config.json';
const ADMIN_CONFIG_FILE = 'admin_config.json';
const VLASTNI_VYLUKY_FILE = 'vlastni_vyluky.json';

function nactiVlastniVyluky() {
  const arr = readJsonSafe(VLASTNI_VYLUKY_FILE, []);
  return Array.isArray(arr) ? arr : [];
}

function najdiVylukoveJrZPdf(limit = 40) {
  const out = [];
  for (const l of (CACHE.groupedLines || [])) {
    if (!l) continue;
    const blob = `${l.platnostText || ''} ${l.trasa || ''} ${(l._pdfBlob || '').slice(0, 600)}`;
    if (/výlukov|výluka|náhradní\s+autobus|uzavírka|odklon/i.test(blob)) {
      const z = Array.isArray(l.zastavky) ? l.zastavky : [];
      const smery = z.length >= 2
        ? [{ zastavka: z[0], smer: z[z.length - 1], detail: 'výlukový jízdní řád v PDF' }]
        : [];
      out.push({
        id: `pdf_jr_${l.kodLinky}`,
        zdroj: 'Výlukový JŘ (PDF)',
        zdrojKod: 'pdf',
        kraj: (l.kraje && l.kraje[0]) || l.kraj || 'Celá ČR',
        titulek: `Linka ${l.linka} – ${l.trasa || l.kodLinky}`,
        popis: `${l.dopravcePdf || ''} • ${l.platnostText || ''}`.trim(),
        url: `/?kod=${encodeURIComponent(l.kodLinky)}`,
        interniUrl: true,
        kodLinky: l.kodLinky,
        linky: [String(l.linka || l.kodLinky)],
        zastavky: z.slice(0, 12),
        smery,
        platnost: l.platnostText || '',
        typ: 'vyluka',
        typStitek: '🚧 Výlukový JŘ',
        datum: l.nejnovejsiDatum || ''
      });
      if (out.length >= limit) break;
    }
  }
  return out;
}

function hashAdminPin(pin) {
  return crypto.createHash('sha256').update('jr-admin-pin-v1:' + String(pin || '').trim()).digest('hex');
}

function nactiAdminConfig() {
  const cfg = readJsonSafe(ADMIN_CONFIG_FILE, null);
  return cfg && typeof cfg === 'object' ? cfg : {};
}

function overAdminPin(pin) {
  const zadany = String(pin || '').trim();
  if (!zadany) return false;
  const cfg = nactiAdminConfig();
  const ocekavanyHash = (cfg && typeof cfg.pinHash === 'string' && cfg.pinHash.length === 64)
    ? cfg.pinHash
    : hashAdminPin(FALLBACK_ADMIN_PIN);
  const zadanyHash = hashAdminPin(zadany);
  try {
    return crypto.timingSafeEqual(Buffer.from(zadanyHash, 'hex'), Buffer.from(ocekavanyHash, 'hex'));
  } catch {
    return false;
  }
}

function nactiOdkazyDocsPrehled() {
  const povolene = ['odkazy_jizdni_rady.md', 'odkazy_vlaky.md'];
  const soubory = [];
  for (const nazev of povolene) {
    const full = path.join(DOCS_DIR, nazev);
    let obsah = '';
    try { obsah = fs.readFileSync(full, 'utf8'); } catch {}
    const urls = obsah.match(/https?:\/\/[^\s)>\]]+/gi) || [];
    const unikatni = Array.from(new Set(urls));
    soubory.push({
      nazev,
      pocetOdkazu: unikatni.length,
      posledniOdkazy: unikatni.slice(-6).reverse()
    });
  }
  return soubory;
}

function nactiInfoMapyPrejmenovani() {
  const full = path.join(DATA_DIR, 'prejmenovani_mapa.json');
  try {
    const stat = fs.statSync(full);
    const raw = fs.readFileSync(full, 'utf8');
    // Rychlé čtení hlavičky bez nutnosti zbytečně držet celou mapu v paměti
    const head = raw.slice(0, 320);
    const mGen = head.match(/"vygenerovano"\s*:\s*"([^"]+)"/);
    const mOld = head.match(/"celkemOldNames"\s*:\s*(\d+)/);
    const mId = head.match(/"celkemFileIds"\s*:\s*(\d+)/);
    return {
      existuje: true,
      velikostKb: Math.round(stat.size / 1024),
      vygenerovano: mGen ? mGen[1] : stat.mtime.toISOString(),
      celkemOldNames: mOld ? Number(mOld[1]) : 0,
      celkemFileIds: mId ? Number(mId[1]) : 0
    };
  } catch {
    return { existuje: false, velikostKb: 0, vygenerovano: '', celkemOldNames: 0, celkemFileIds: 0 };
  }
}

const ALLOWED_PDF_HOSTS = new Set([
  'portal.idos.cz',
  'idos.cz',
  'www.idos.cz',
  'www.spravazeleznic.cz',
  'spravazeleznic.cz',
  'www.dszo.cz',
  'dszo.cz'
]);

const DRUHY_SPEC = [
  { id: 'mhd', nazev: 'MHD' },
  { id: 'trolejbusy', nazev: 'Trolejbusy' },
  { id: 'tramvaje', nazev: 'Tramvaje' },
  { id: 'autobusy', nazev: 'Autobusy' },
  { id: 'vlaky', nazev: 'Vlaky' },
  { id: 'ostatni', nazev: 'Lanovky / ostatní' }
];

// Kompletní mapa českých MHD dopravců -> města a běžné zkratky (aby MHD vždy sedělo ve vyhledávači)
const MHD_DOPRAVCI_PRAVIDLA = [
  { re: /hl\.?\s*m\.?\s*prahy|pid\s*[–-]\s*praha|\bdpp\b/, mesta: ['Praha'], zkratky: ['DPP', 'PID', 'MHD Praha'] },
  { re: /mesta brna|\bdpmb\b/, mesta: ['Brno'], zkratky: ['DPMB', 'IDS JMK', 'MHD Brno'] },
  { re: /ostrava|\bdpo\b/, mesta: ['Ostrava'], zkratky: ['DPO', 'ODIS', 'MHD Ostrava'] },
  { re: /plzenske mestske|\bpmdp\b/, mesta: ['Plzeň'], zkratky: ['PMDP', 'IDPK', 'MHD Plzeň'] },
  { re: /olomouce|\bdpmo\b/, mesta: ['Olomouc'], zkratky: ['DPMO', 'IDSOK', 'MHD Olomouc'] },
  { re: /zlin.*otrokovice|\bdszo\b/, mesta: ['Zlín', 'Otrokovice'], zkratky: ['DSZO', 'IDZK', 'MHD Zlín', 'MHD Otrokovice'] },
  { re: /liberce.*jablonce|\bdpmlj\b/, mesta: ['Liberec', 'Jablonec nad Nisou'], zkratky: ['DPMLJ', 'IDOL', 'MHD Liberec', 'MHD Jablonec'] },
  { re: /hradc[eu] kralove|\bdpmhk\b/, mesta: ['Hradec Králové'], zkratky: ['DPMHK', 'IREDO', 'MHD Hradec Králové'] },
  { re: /pardubic|\bdpmp\b/, mesta: ['Pardubice'], zkratky: ['DPMP', 'IREDO', 'MHD Pardubice'] },
  { re: /usti nad labem|\bdpmul\b/, mesta: ['Ústí nad Labem'], zkratky: ['DPMUL', 'DÚK', 'MHD Ústí nad Labem'] },
  { re: /ceske budejovice|\bdpmcb\b/, mesta: ['České Budějovice'], zkratky: ['DPMCB', 'MHD České Budějovice'] },
  { re: /karlovy vary|\bdpkv\b/, mesta: ['Karlovy Vary'], zkratky: ['DPKV', 'MHD Karlovy Vary'] },
  { re: /jihlavy|\bdpmj\b/, mesta: ['Jihlava'], zkratky: ['DPMJ', 'MHD Jihlava'] },
  { re: /opava|\bmdpo\b/, mesta: ['Opava'], zkratky: ['MDPO', 'ODIS', 'MHD Opava'] },
  { re: /mostu a litvinova|\bdpml\b/, mesta: ['Most', 'Litvínov'], zkratky: ['DPML', 'DÚK', 'MHD Most', 'MHD Litvínov'] },
  { re: /chomutova a jirkova|\bdpchj\b/, mesta: ['Chomutov', 'Jirkov'], zkratky: ['DPCHJ', 'DÚK', 'MHD Chomutov', 'MHD Jirkov'] },
  { re: /decina|\bdpmd\b/, mesta: ['Děčín'], zkratky: ['DPMD', 'DÚK', 'MHD Děčín'] },
  { re: /teplice|\bmdt\b/, mesta: ['Teplice'], zkratky: ['MDT', 'DÚK', 'MHD Teplice'] },
  { re: /mlada boleslav|\bdpmb\b/, mesta: ['Mladá Boleslav'], zkratky: ['DPMB', 'MHD Mladá Boleslav'] },
  { re: /marianske lazne/, mesta: ['Mariánské Lázně'], zkratky: ['MHD Mariánské Lázně'] },
  { re: /sokolovsko/, mesta: ['Sokolov'], zkratky: ['MHD Sokolov'] },
  { re: /\bcheb\b/, mesta: ['Cheb'], zkratky: ['MHD Cheb'] },
  { re: /frydek|havirov|karvina|trinec|krnov|tabor|pisek|kladno|kolin|znojmo|kromeriz|vsetin|uherske hradiste|prostejov|prerov|sumperk/, mesta: [], zkratky: ['MHD'] }
];

function rozpoznejMhdInfo(dopravcePdf, kategorie, typ, trasa) {
  const dopNorm = stripDiacritics(dopravcePdf || '');
  const katNorm = stripDiacritics(kategorie || '');
  const trasaNorm = stripDiacritics(trasa || '');
  let jeMhd =
    katNorm.includes('mhd') ||
    typ === 'trolejbusy' ||
    typ === 'tramvaje' ||
    /dopravni podnik|mestska doprava|mestsky dopravni|dszo|dopravni spolecnost zlin/.test(dopNorm) ||
    /\bmhd\b/.test(trasaNorm);

  const mesta = new Set();
  const zkratky = new Set();
  for (const p of MHD_DOPRAVCI_PRAVIDLA) {
    if (p.re.test(dopNorm)) {
      jeMhd = true;
      p.mesta.forEach(m => mesta.add(m));
      p.zkratky.forEach(z => zkratky.add(z));
    }
  }
  if (jeMhd) zkratky.add('MHD');
  return { jeMhd, mhdMesta: Array.from(mesta), mhdZkratky: Array.from(zkratky) };
}

function slugDopravce(nazev) {
  return stripDiacritics(nazev || 'neznamy').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'neznamy';
}

// Pravidla měst/uzlů pro zařazení mezikrajských linek a vlaků do VŠECH dotčených krajů
const KRAJE_MESTA_PRAVIDLA = [
  { kraj: 'Hlavní město Praha', re: /\bpraha\b|smichov|florenc|cerny most|zlicin|roztyly|opatov|letnany|holesovice|vysocany|radotin/ },
  { kraj: 'Středočeský kraj', re: /\bkolin\b|\bkladno\b|\bberoun\b|\bbenesov\b|mlada boleslav|\bnymburk\b|\brakv?ovnik\b|kutna hora|\bpribram\b|\bmelnik\b|brandys|ricany|kralupy|vsetaty|cercany|pod[eě]brady|slany|vlasim|pecky|kourim/ },
  { kraj: 'Jihočeský kraj', re: /ceske budejovice|\btabor\b|\bpisek\b|\bstrakonice\b|jindrichuv hradec|cesky krumlov|\bprachatice\b|\bdacice\b|\bslavonice\b|trebon|sobeslav|veseli nad luznici|milevsko|vodnany|vimperk/ },
  { kraj: 'Plzeňský kraj', re: /\bplzen\b|\bklatovy\b|\bdomazlice\b|\brokycany\b|\btachov\b|\bsusice\b|\bstribro\b|horazdovice|nepomuk|blovice|kralovice|prestice|nyrany/ },
  { kraj: 'Karlovarský kraj', re: /karlovy vary|\bcheb\b|\bsokolov\b|marianske lazne|\bostrov\b|\bchodov\b|\bkraslice\b|\bnejdek\b|\bas\b|frantiskovy lazne|touzim/ },
  { kraj: 'Ústecký kraj', re: /usti nad labem|\bdecin\b|\bmost\b|\bchomutov\b|\bteplice\b|\blouny\b|\blitomerice\b|\brumburk\b|\bkadan\b|\bbilina\b|\bzatec\b|litvinov|varnsdorf|podborany|lovosice|roudnice/ },
  { kraj: 'Liberecký kraj', re: /\bliberec\b|\bjablonec\b|\bturnov\b|ceska lipa|\bsemily\b|\btanvald\b|\bjilemnice\b|novy bor|frydlant|lomnice nad popelkou|zelezn[yý] brod|harrachov/ },
  { kraj: 'Královéhradecký kraj', re: /hradec kralove|\btrutnov\b|\bnachod\b|\bjicin\b|\brychnov\b|\bjaromer\b|dvur kralove|\bvrchlabi\b|broumov|nov[yý] bydzov|horice|tyniste|kostelec nad orlici/ },
  { kraj: 'Pardubický kraj', re: /\bpardubice\b|ceska trebova|\bchrudim\b|\bsvitavy\b|usti nad orlici|\blatomy[sš]l\b|litomysl|vysoke myto|\bpolicka\b|\bhlinsko\b|\bprelouc\b|\bletohrad\b|\bchocen\b|moravska trebova|lanskroun/ },
  { kraj: 'Kraj Vysočina', re: /\bjihlava\b|havlickuv brod|\bzdar\b|\btrebic\b|\bpelhrimov\b|\bvelke mezirici\b|\bhumpolec\b|\bchotebor\b|\btelc\b|nove mesto na morave|bystrice nad pernstejnem|svetla nad sazavou|moravske budejovice/ },
  { kraj: 'Jihomoravský kraj', re: /\bbrno\b|\bbreclav\b|\bznojmo\b|\bhodonin\b|\bblansko\b|\bvyskov\b|\btisnov\b|\bkurim\b|\bmikulov\b|\bkyjov\b|veseli nad moravou|boskovice|ivancice|hustopece|slavkov|bucovice|letovice/ },
  { kraj: 'Olomoucký kraj', re: /\bolomouc\b|\bprerov\b|\bprostejov\b|\bsumperk\b|\bjesenik\b|\bzabreh\b|\bhranice\b|\bmohelnice\b|\blitovel\b|\bunicov\b|\bsternberk\b|\bkojetin\b|\blipnik\b/ },
  { kraj: 'Zlínský kraj', re: /\bzlin\b|\botrokovice\b|\bvsetin\b|uherske hradiste|uhersky brod|\bkromeriz\b|\bvizovice\b|\bhulin\b|\bvalasske mezirici\b|\broznov\b|\bluhacovice\b|\bslavicin\b|\bvalasske klobouky\b|\bbystrice pod hostynem\b|\bholesov\b|\bnapajedla\b|\bstare mesto\b|\bbylnice\b/ },
  { kraj: 'Moravskoslezský kraj', re: /\bostrava\b|\bopava\b|frydek|\bbohumin\b|\bkarvina\b|\bhavirov\b|\btrinec\b|\bkrnov\b|novy jicin|\bbruntal\b|\brymarov\b|\bstudenka\b|\bkoprivnice\b|\bfrenstat\b|\borlova\b|\bbilovec\b|cesky tesin|\bvitkov\b|\bhukvaldy\b|\bbrusperk\b/ }
];

function stripDiacritics(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function detekujVsechnyKraje(primaryKraj, trasa, dopravce, zastavky = []) {
  const set = new Set();
  if (primaryKraj) set.add(primaryKraj);

  const blob = stripDiacritics([trasa, ...(zastavky || [])].join(' '));
  if (blob) {
    for (const rule of KRAJE_MESTA_PRAVIDLA) {
      if (rule.re.test(blob)) set.add(rule.kraj);
    }
  }
  if (set.size === 0) set.add('Celá ČR');
  return Array.from(set);
}

function parsujDatumPoradi(datumStr) {
  const m = String(datumStr || '').match(/(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/);
  if (!m) return 0;
  return Number(m[3]) * 10000 + Number(m[2]) * 100 + Number(m[1]);
}

function dnesPoradi() {
  const d = new Date();
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

function readJsonSafe(filename, fallback) {
  const full = path.join(DATA_DIR, filename);
  try {
    if (!fs.existsSync(full)) return fallback;
    const raw = fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch (err) {
    console.error(`Chyba čtení ${filename}:`, err.message);
    return fallback;
  }
}

function writeJsonSafe(filename, data) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, filename), JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    console.error(`Chyba zápisu ${filename}:`, err.message);
  }
}

function buildEmbedUrl(item) {
  if (item.previewUrl) return item.previewUrl;
  if (item.url && /^https?:\/\/drive\.google\.com\/file\/d\/([^/]+)/i.test(item.url)) {
    const id = item.url.match(/\/d\/([^/]+)/)[1];
    return `https://drive.google.com/file/d/${id}/preview`;
  }
  if (item.url && /^https?:\/\//i.test(item.url)) {
    return `/api/pdf-proxy?url=${encodeURIComponent(item.url)}`;
  }
  return '';
}

function obohatZaznam(p) {
  if (!p) return null;
  if (p.zdroj === 'DSZO' || p.zdroj === 'SŽ') {
    return {
      ...p,
      stavStazeni: sync.normalizujStavStazeni(p.stavStazeni, p.stazeno),
      stazeno: p.stazeno !== false,
      embedUrl: buildEmbedUrl(p)
    };
  }
  const zUrl = sync.extrahujKodLinkyZUrlNeboNazvu(p.url, p.nazevSouboru);
  const kodLinky = p.kodLinky && p.kodLinky !== '000000' ? p.kodLinky : zUrl.kodLinky;
  const linka = sync.formatujCisloLinky(kodLinky);
  const meta = sync.rozpoznejMetadataZLinky(kodLinky, p.dopravcePdf || '', p.trasa || '');
  const stavStazeni = sync.normalizujStavStazeni(p.stavStazeni, p.stazeno);
  const kraj = sync.normalizujKraj(p.kraj, meta.kraj) || meta.kraj;
  const trasa = (p.trasa && !/^platnost od /i.test(p.trasa))
    ? p.trasa
    : `Linka ${linka} (${kraj})`;

  return {
    ...p,
    zdroj: p.zdroj || 'IDOS',
    kodLinky,
    linka,
    kraj,
    dopravceId: p.dopravceId || meta.dopravceId,
    dopravcePdf: p.dopravcePdf || meta.dopravceNazev,
    typ: p.typ || meta.typ,
    kategorie: p.kategorie || meta.kategorie || '',
    integrovany: typeof p.integrovany === 'boolean' ? p.integrovany : meta.integrovany,
    trasa,
    stavStazeni,
    stazeno: stavStazeni === 'STAŽENO',
    embedUrl: buildEmbedUrl(p)
  };
}

let CACHE = {
  allItems: [],
  validItems: [],
  groupedLines: [],
  linesByKod: new Map(),
  stopsMap: new Map(), // normalizedStop -> { name, kody: Set }
  dopravci: [],
  krajeStats: [],
  druhyStats: [],
  novinky: [],
  stats: {},
  posledniBeh: sync.formatDatumCas().plnyText,
  souhrnOdCasu: sync.formatDatumCas().plnyText,
  syncState: { running: false, phase: 'Klid', detail: '', lastResult: null },
  indexState: { running: false, zpracovano: 0, celkem: 0, ok: 0, failed: 0, totalIndexed: 0, detail: '' },
  autoSync: { enabled: true, intervalHours: 6, nextRunAt: null, lastAutoRun: null }
};

let autoSyncTimer = null;

function nactiAutoConfig() {
  const saved = readJsonSafe(AUTO_CONFIG_FILE, null);
  const enabled = saved && typeof saved.enabled === 'boolean' ? saved.enabled : true;
  const intervalHours = Math.min(168, Math.max(1, Number((saved && saved.intervalHours) || process.env.AUTO_SYNC_HOURS || 6) || 6));
  const lastAutoRun = (saved && saved.lastAutoRun) || null;
  CACHE.autoSync = { enabled, intervalHours, nextRunAt: null, lastAutoRun };
}

function naplanujAutoSync() {
  if (autoSyncTimer) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
  }
  if (!CACHE.autoSync.enabled) {
    CACHE.autoSync.nextRunAt = null;
    return;
  }
  const ms = CACHE.autoSync.intervalHours * 60 * 60 * 1000;
  const nextDate = new Date(Date.now() + ms);
  CACHE.autoSync.nextRunAt = sync.formatDatumCas(nextDate).plnyText;
  autoSyncTimer = setTimeout(async () => {
    if (!CACHE.syncState.running) {
      console.log(`[AutoSync] Spouštím plánovanou synchronizaci (${sync.formatDatumCas().plnyText})...`);
      await HANDLERS.spustAktualizaciZWebu();
      CACHE.autoSync.lastAutoRun = sync.formatDatumCas().plnyText;
      writeJsonSafe(AUTO_CONFIG_FILE, {
        enabled: CACHE.autoSync.enabled,
        intervalHours: CACHE.autoSync.intervalHours,
        lastAutoRun: CACHE.autoSync.lastAutoRun
      });
    }
    naplanujAutoSync();
  }, ms);
}

function sestavSearchBlob(lineObj, pdfTextBlob = '') {
  return stripDiacritics([
    lineObj.linka,
    lineObj.kodLinky,
    'L' + lineObj.kodLinky,
    lineObj.trasa,
    lineObj.dopravcePdf,
    ...(lineObj.vsichniDopravci || []),
    ...(lineObj.kraje || [lineObj.kraj]),
    lineObj.typ,
    lineObj.jeMhd ? 'mhd mestska hromadna doprava' : '',
    ...(lineObj.mhdMesta || []),
    ...(lineObj.mhdZkratky || []),
    lineObj.kategorie,
    lineObj.zdroj,
    ...(lineObj.zastavky || []),
    ...(lineObj.verze || []).map(v => v.datumPlatnosti),
    ...(lineObj.verze || []).map(v => v.nazevSouboru),
    pdfTextBlob
  ].join(' '));
}

function extrahujMistaZTrasy(trasa) {
  const clean = String(trasa || '')
    .replace(/^Trať\s+\S+\s*:\s*/i, '')
    .replace(/^Linka\s+\S+\s*[-–:]?\s*/i, '')
    .replace(/\([^)]*\)/g, ' ');
  const parts = clean.split(/\s*[-–—>,/;]+\s*/);
  const out = [];
  for (const raw of parts) {
    const t = raw.trim().replace(/^[.,;:]+|[.,;:]+$/g, '');
    if (t.length < 3 || /^\d+$/.test(t)) continue;
    if (/^(linka|trat|mhd|ids|vsechny|zastavky|jizdni|rad|pdf)$/i.test(stripDiacritics(t))) continue;
    out.push(t);
  }
  return out;
}

function pridejZastavkyDoIndexu(kodLinky, zastavky) {
  for (const z of (zastavky || [])) {
    const key = stripDiacritics(z);
    if (!key || key.length < 2) continue;
    if (!CACHE.stopsMap.has(key)) {
      CACHE.stopsMap.set(key, { name: z, kody: new Set() });
    }
    CACHE.stopsMap.get(key).kody.add(kodLinky);
    if (CACHE.placesMap) {
      if (!CACHE.placesMap.has(key)) CACHE.placesMap.set(key, { name: z, kody: new Set() });
      CACHE.placesMap.get(key).kody.add(kodLinky);
    }
  }
}

function obnovCache() {
  const idosRaw = readJsonSafe('idos_platnosti.json', []);
  const dszoRaw = readJsonSafe('dszo_jr.json', []);
  const vlakyRaw = readJsonSafe('vlaky_sz.json', []);
  const ostatniRaw = readJsonSafe('ostatni_idos.json', []);
  const vlastniRaw = readJsonSafe('vlastni_odkazy.json', []);
  const pdfIndex = pdfReader.loadPdfIndex();

  const allItems = [
    ...(Array.isArray(dszoRaw) ? dszoRaw : []),
    ...(Array.isArray(vlakyRaw) ? vlakyRaw : []),
    ...(Array.isArray(ostatniRaw) ? ostatniRaw : []),
    ...(Array.isArray(vlastniRaw) ? vlastniRaw : []),
    ...(Array.isArray(idosRaw) ? idosRaw : [])
  ].map(obohatZaznam).filter(Boolean);

  const validItems = allItems.filter(p => p.kodLinky && p.kodLinky !== '000000');

  const today = dnesPoradi();
  const groupMap = new Map();
  for (const item of validItems) {
    if (!groupMap.has(item.kodLinky)) groupMap.set(item.kodLinky, []);
    groupMap.get(item.kodLinky).push(item);
  }

  const groupedLines = [];
  const linesByKod = new Map();
  const stopsMap = new Map();
  const placesMap = new Map();
  let countAktualni = 0;
  let countBudouci = 0;
  let countArchivni = 0;
  let indexedLinesCount = 0;

  for (const [kod, verze] of groupMap.entries()) {
    const zastavkySet = new Set();
    const pdfBlobs = [];
    let pocetRadkuPdf = 0;

    // 1. Nejprve připojit data z přečteného PDF (hlavička: kód, trasa, Platí od – do!) ke každé verzi
    for (const v of verze) {
      const idxRec = v.url && pdfIndex[v.url];
      if (idxRec) {
        v.maPrectenePdf = true;
        v.pocetRadkuPdf = idxRec.pocetRadku || 0;
        v.pocetSpoju = idxRec.pocetSpoju || 0;
        v.schemaVersion = idxRec.schemaVersion || 1;
        if (idxRec.platnostOd) {
          v.platnostOd = idxRec.platnostOd;
          v.datumPlatnosti = idxRec.platnostOd;
        }
        if (idxRec.platnostDo) v.platnostDo = idxRec.platnostDo;
        if (idxRec.platnostText) {
          v.platnostText = idxRec.platnostText;
          v.platnost = idxRec.platnostText;
        }
        if (idxRec.hlavickaTrasa) v.hlavickaTrasa = idxRec.hlavickaTrasa;
        if (idxRec.hlavickaKod) v.hlavickaKod = idxRec.hlavickaKod;
        pocetRadkuPdf = Math.max(pocetRadkuPdf, v.pocetRadkuPdf);
        if (Array.isArray(idxRec.zastavky)) {
          for (const z of idxRec.zastavky) zastavkySet.add(z);
        }
        if (idxRec.zastavkyCasy && typeof idxRec.zastavkyCasy === 'object') {
          v.zastavkyCasy = idxRec.zastavkyCasy;
        }
        if (idxRec.zastavkyOdjezdy && typeof idxRec.zastavkyOdjezdy === 'object') {
          v.zastavkyOdjezdy = idxRec.zastavkyOdjezdy;
        }
        if (idxRec.textBlob) pdfBlobs.push(idxRec.textBlob);
      }
    }

    // 2. Seřadit verze: přednost mají ověřená přečtená PDF před nefunkčními odkazy, dále podle nejnovější platnosti
    verze.sort((a, b) => {
      const ordDoA = parsujDatumPoradi(a.platnostDo);
      const ordDoB = parsujDatumPoradi(b.platnostDo);
      const expA = ordDoA > 0 && ordDoA < today ? 1 : 0;
      const expB = ordDoB > 0 && ordDoB < today ? 1 : 0;
      if (expA !== expB) return expA - expB; // platné před prošlými!
      const okA = a.maPrectenePdf ? 1 : 0;
      const okB = b.maPrectenePdf ? 1 : 0;
      const ordA = parsujDatumPoradi(a.platnostOd || a.datumPlatnosti);
      const ordB = parsujDatumPoradi(b.platnostOd || b.datumPlatnosti);
      const curA = ordA <= today ? 1 : 0;
      const curB = ordB <= today ? 1 : 0;
      if (curA && curB && okA !== okB) return okB - okA; // aktuální přečtené PDF před nepřečteným/neplatným!
      return ordB - ordA;
    });

    // 3. Přesný stav platnosti podle "Platí od" i "do" z hlavičky PDF
    let naselAktualni = false;
    for (const v of verze) {
      const ordOd = parsujDatumPoradi(v.platnostOd || v.datumPlatnosti);
      const ordDo = parsujDatumPoradi(v.platnostDo);
      if (ordDo > 0 && ordDo < today) {
        v.stavPlatnosti = 'ARCHIVNÍ';
        countArchivni++;
      } else if (ordOd > today) {
        v.stavPlatnosti = 'BUDOUCÍ';
        countBudouci++;
      } else if (!naselAktualni) {
        v.stavPlatnosti = 'AKTUÁLNÍ';
        naselAktualni = true;
        countAktualni++;
      } else {
        v.stavPlatnosti = 'ARCHIVNÍ';
        countArchivni++;
      }
    }

    const hlavni = verze.find(v => v.stavPlatnosti === 'AKTUÁLNÍ' && v.maPrectenePdf)
      || verze.find(v => v.stavPlatnosti === 'AKTUÁLNÍ')
      || verze[0];
    const maBudouci = verze.some(v => v.stavPlatnosti === 'BUDOUCÍ');
    const maAktualni = verze.some(v => v.stavPlatnosti === 'AKTUÁLNÍ');
    const maArchivni = verze.some(v => v.stavPlatnosti === 'ARCHIVNÍ');
    const maStazeno = verze.some(v => v.stazeno);
    const pdfHlavickaTrasa = (hlavni && hlavni.hlavickaTrasa) || (verze.find(v => v.hlavickaTrasa)?.hlavickaTrasa) || '';
    const puvodniTrasa = (verze.find(v => v.trasa && !/^Linka\s+\S+\s+\(/.test(v.trasa)) || hlavni).trasa;
    const jeGenerickaNeboCaps = !puvodniTrasa || /^Linka\s+/i.test(puvodniTrasa) || (puvodniTrasa === puvodniTrasa.toUpperCase() && /[A-Z]/.test(puvodniTrasa));
    const nejlepsiTrasa = (pdfHlavickaTrasa && (jeGenerickaNeboCaps || pdfHlavickaTrasa.length >= 5)) ? pdfHlavickaTrasa : puvodniTrasa;
    const zastavky = Array.from(zastavkySet);
    const maPrectenePdf = pdfBlobs.length > 0;
    if (maPrectenePdf) indexedLinesCount++;

    // Vícekrajské přiřazení: linka se objeví v KAŽDÉM kraji, kterým projíždí
    const kraje = detekujVsechnyKraje(hlavni.kraj, nejlepsiTrasa, hlavni.dopravcePdf, zastavky);

    const mhdInfo = rozpoznejMhdInfo(hlavni.dopravcePdf, hlavni.kategorie, hlavni.typ, nejlepsiTrasa);
    const vsichniDop = Array.from(new Set(
      (hlavni.vsichniDopravci && hlavni.vsichniDopravci.length ? hlavni.vsichniDopravci : [hlavni.dopravcePdf])
        .concat(verze.map(v => v.dopravcePdf))
        .filter(Boolean)
    ));
    const vsichniDopIds = Array.from(new Set([hlavni.dopravceId, ...vsichniDop.map(slugDopravce)].filter(Boolean)));

    const trasaMista = extrahujMistaZTrasy(nejlepsiTrasa);
    const placeNormSet = new Set();
    const placeList = [];
    for (const m of [...zastavky, ...trasaMista, ...mhdInfo.mhdMesta]) {
      const k = stripDiacritics(m);
      if (!k || k.length < 3 || placeNormSet.has(k)) continue;
      placeNormSet.add(k);
      placeList.push({ norm: k, name: m });
      if (!placesMap.has(k)) placesMap.set(k, { name: m, kody: new Set() });
      placesMap.get(k).kody.add(kod);
    }

    const lineObj = {
      kodLinky: kod,
      linka: hlavni.linka,
      kraj: hlavni.kraj,
      kraje,
      dopravceId: hlavni.dopravceId,
      dopravcePdf: hlavni.dopravcePdf,
      vsichniDopravci: vsichniDop,
      vsichniDopravciIds: vsichniDopIds,
      typ: hlavni.typ,
      jeMhd: mhdInfo.jeMhd,
      mhdMesta: mhdInfo.mhdMesta,
      mhdZkratky: mhdInfo.mhdZkratky,
      kategorie: hlavni.kategorie || (mhdInfo.jeMhd ? 'MHD' : ''),
      zdroj: hlavni.zdroj,
      integrovany: hlavni.integrovany,
      trasa: nejlepsiTrasa,
      nejnovejsiDatum: hlavni.platnostOd || hlavni.datumPlatnosti,
      platnostOd: hlavni.platnostOd || hlavni.datumPlatnosti || '',
      platnostDo: hlavni.platnostDo || '',
      platnostText: hlavni.platnostText || (hlavni.platnostDo ? `Platí od ${hlavni.platnostOd || hlavni.datumPlatnosti} do ${hlavni.platnostDo}` : (hlavni.datumPlatnosti ? `Platí od ${hlavni.datumPlatnosti}` : '')),
      hlavniStavPlatnosti: hlavni.stavPlatnosti,
      stavStazeni: maStazeno ? 'STAŽENO' : hlavni.stavStazeni,
      stazeno: maStazeno,
      maBudouci,
      maAktualni,
      maArchivni,
      maPrectenePdf,
      pocetRadkuPdf,
      zastavky,
      zastavkyCasy: (hlavni && hlavni.zastavkyCasy) || (verze.find(v => v.zastavkyCasy)?.zastavkyCasy) || null,
      zastavkyOdjezdy: (hlavni && hlavni.zastavkyOdjezdy) || (verze.find(v => v.zastavkyOdjezdy)?.zastavkyOdjezdy) || null,
      pocetSpoju: (hlavni && hlavni.pocetSpoju) || (verze.find(v => v.pocetSpoju)?.pocetSpoju) || 0,
      verzeCount: verze.length,
      verze,
      _places: placeList,
      _pdfBlob: pdfBlobs.join(' | '),
      _pdfBlobNorm: stripDiacritics(pdfBlobs.join(' | ')),
      _trasaNorm: stripDiacritics(nejlepsiTrasa),
      _search: ''
    };
    lineObj._search = sestavSearchBlob(lineObj, lineObj._pdfBlob);

    for (const z of zastavky) {
      const key = stripDiacritics(z);
      if (!key || key.length < 2) continue;
      if (!stopsMap.has(key)) stopsMap.set(key, { name: z, kody: new Set() });
      stopsMap.get(key).kody.add(kod);
    }

    groupedLines.push(lineObj);
    linesByKod.set(kod, lineObj);
  }

  groupedLines.sort((a, b) => {
    const numA = parseInt(String(a.linka).replace(/\D/g, ''), 10) || 999999;
    const numB = parseInt(String(b.linka).replace(/\D/g, ''), 10) || 999999;
    return a.kraj.localeCompare(b.kraj, 'cs') || numA - numB || a.kodLinky.localeCompare(b.kodLinky);
  });

  // Statistiky krajů (započítávají i průjezdné/mezikrajské linky a vlaky!)
  const krajeMap = new Map();
  for (const k of sync.KRAJE_SEZNAM) {
    krajeMap.set(k, { nazev: k, pocetLinek: 0, pocetPdf: 0, budouci: 0 });
  }
  for (const l of groupedLines) {
    for (const k of l.kraje) {
      if (!krajeMap.has(k)) krajeMap.set(k, { nazev: k, pocetLinek: 0, pocetPdf: 0, budouci: 0 });
      const entry = krajeMap.get(k);
      entry.pocetLinek++;
      entry.pocetPdf += l.verzeCount;
      if (l.maBudouci) entry.budouci++;
    }
  }
  const krajeStats = Array.from(krajeMap.values()).filter(k => k.pocetLinek > 0);

  const druhyStats = DRUHY_SPEC.map(d => ({
    id: d.id,
    nazev: d.nazev,
    pocetLinek: d.id === 'mhd'
      ? groupedLines.filter(l => l.jeMhd).length
      : groupedLines.filter(l => l.typ === d.id).length
  }));

  const dopMap = new Map();
  for (const l of groupedLines) {
    const pary = (l.vsichniDopravci || [l.dopravcePdf]).map((nazev, idx) => ({
      id: idx === 0 ? l.dopravceId : slugDopravce(nazev),
      nazev
    }));
    const seenForLine = new Set();
    for (const { id: dId, nazev: dNazev } of pary) {
      if (!dId || !dNazev || seenForLine.has(dId)) continue;
      seenForLine.add(dId);
      if (!dopMap.has(dId)) {
        const dMhd = rozpoznejMhdInfo(dNazev, l.kategorie, l.typ, '');
        dopMap.set(dId, {
          id: dId,
          nazev: dNazev,
          jeMhd: dMhd.jeMhd || l.jeMhd,
          mhdMesta: dMhd.mhdMesta,
          mhdZkratky: dMhd.mhdZkratky,
          integrovany: l.integrovany,
          typ: l.typ,
          kraje: [],
          pocetLinek: 0,
          pocetPdf: 0
        });
      }
      const d = dopMap.get(dId);
      if (l.jeMhd) d.jeMhd = true;
      for (const k of l.kraje) {
        if (!d.kraje.includes(k)) d.kraje.push(k);
      }
      d.pocetLinek++;
      d.pocetPdf += l.verzeCount;
    }
  }
  const dopravci = Array.from(dopMap.values()).sort((a, b) => b.pocetLinek - a.pocetLinek || a.nazev.localeCompare(b.nazev, 'cs'));

  let novinky = readJsonSafe('novinky_idos.json', []);
  if (!Array.isArray(novinky) || novinky.length === 0) {
    const zajimave = [...validItems]
      .sort((a, b) => parsujDatumPoradi(b.datumPlatnosti) - parsujDatumPoradi(a.datumPlatnosti))
      .slice(0, 35);
    novinky = zajimave.map((p, idx) => ({
      id: idx + 1,
      typ: p.zdroj === 'SŽ' ? 'VLAKY' : (p.zdroj === 'DSZO' ? 'DSZO' : 'JIZDNI_RAD'),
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
      stavPlatnosti: p.stavPlatnosti || 'AKTUÁLNÍ',
      url: p.url,
      driveFileUrl: p.driveFileUrl || '',
      stavStazeni: p.stavStazeni,
      duvod: p.stavPlatnosti === 'BUDOUCÍ' ? 'Připravovaná změna JŘ' : 'Aktuální jízdní řád',
      cas: p.naposledyZkontrolovano || sync.formatDatumCas().plnyText,
      zaznamenano: p.datumPlatnosti
    }));
  }

  const stazeno = validItems.filter(p => p.stazeno).length;
  CACHE = {
    ...CACHE,
    allItems,
    validItems,
    groupedLines,
    linesByKod,
    stopsMap,
    placesMap,
    dopravci,
    krajeStats,
    druhyStats,
    novinky,
    stats: {
      celkemPdf: validItems.length,
      unikatniLinky: groupedLines.length,
      stazeno,
      ceka: Math.max(0, validItems.length - stazeno),
      aktualni: countAktualni,
      budouci: countBudouci,
      archivni: countArchivni,
      indexovanoPdf: Object.keys(pdfIndex).length,
      indexovanoLinek: indexedLinesCount,
      pocetZastavek: stopsMap.size,
      zdroje: {
        idos: validItems.filter(p => p.zdroj === 'IDOS').length,
        dszo: validItems.filter(p => p.zdroj === 'DSZO').length,
        sz: validItems.filter(p => p.zdroj === 'SŽ').length
      }
    },
    indexState: {
      ...CACHE.indexState,
      totalIndexed: Object.keys(pdfIndex).length
    },
    posledniBeh: sync.formatDatumCas().plnyText
  };
}

obnovCache();

// ============================================================
// API HANDLERY (REST + kompatibilita s Google Apps Scriptem)
// ============================================================

function findMatchSnippet(lineObj, qTokens) {
  if (!qTokens || qTokens.length === 0) return '';
  // Zkontrolovat shodu v zastávkách z PDF
  for (const z of (lineObj.zastavky || [])) {
    const zNorm = stripDiacritics(z);
    if (qTokens.some(t => zNorm.includes(t))) {
      return `Zastávka v PDF: ${z}`;
    }
  }
  // Zkontrolovat shodu v přečteném textu PDF
  if (lineObj._pdfBlob) {
    const parts = lineObj._pdfBlob.split(' | ');
    for (const part of parts) {
      const pNorm = stripDiacritics(part);
      if (qTokens.every(t => pNorm.includes(t))) {
        return `V PDF: ${part.slice(0, 95)}`;
      }
    }
  }
  return '';
}

function stripInternalLine(l, qTokens = null) {
  return {
    kodLinky: l.kodLinky,
    linka: l.linka,
    kraj: l.kraj,
    kraje: l.kraje,
    dopravceId: l.dopravceId,
    dopravcePdf: l.dopravcePdf,
    typ: l.typ,
    jeMhd: Boolean(l.jeMhd),
    mhdMesta: l.mhdMesta || [],
    kategorie: l.kategorie || '',
    zdroj: l.zdroj,
    integrovany: l.integrovany,
    trasa: l.trasa,
    nejnovejsiDatum: l.nejnovejsiDatum,
    hlavniStavPlatnosti: l.hlavniStavPlatnosti,
    stavStazeni: l.stavStazeni,
    stazeno: l.stazeno,
    maBudouci: l.maBudouci,
    maAktualni: l.maAktualni,
    maArchivni: l.maArchivni,
    maPrectenePdf: l.maPrectenePdf,
    pocetRadkuPdf: l.pocetRadkuPdf,
    zastavkyPreview: (l.zastavky || []).slice(0, 5),
    matchSnippet: qTokens ? findMatchSnippet(l, qTokens) : '',
    verzeCount: l.verzeCount
  };
}

function queryLines(params) {
  const kraj = params.get('kraj') || '';
  const druh = params.get('druh') || '';
  const dopravce = params.get('dopravce') || '';
  const rezim = params.get('rezim') || 'vse';
  const zdroj = params.get('zdroj') || '';
  const stav = params.get('stav') || '';
  const platnost = params.get('platnost') || '';
  const jenPrectene = params.get('prectene') === '1';
  const q = stripDiacritics((params.get('q') || '').trim());
  const favsRaw = params.get('favs') || '';
  const favSet = favsRaw ? new Set(favsRaw.split(',').filter(Boolean)) : null;
  const page = Math.max(1, parseInt(params.get('page') || '1', 10) || 1);
  const limit = Math.min(300, Math.max(20, parseInt(params.get('limit') || '60', 10) || 60));

  const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];

  const filtered = CACHE.groupedLines.filter(l => {
    if (favSet && !favSet.has(l.kodLinky)) return false;
    if (kraj && !(l.kraje || [l.kraj]).includes(kraj)) return false;
    if (druh) {
      if (druh === 'mhd') {
        if (!l.jeMhd) return false;
      } else if (l.typ !== druh) {
        return false;
      }
    }
    if (dopravce && l.dopravceId !== dopravce && !(l.vsichniDopravciIds || []).includes(dopravce)) return false;
    if (zdroj && l.zdroj !== zdroj) return false;
    if (rezim === 'integrovani' && !l.integrovany) return false;
    if (rezim === 'ostatni' && l.integrovany) return false;
    if (stav && l.stavStazeni !== stav) return false;
    if (platnost === 'BUDOUCÍ' && !l.maBudouci) return false;
    if (platnost === 'AKTUÁLNÍ' && !l.maAktualni) return false;
    if (platnost === 'ARCHIVNÍ' && !l.maArchivni) return false;
    if (jenPrectene && !l.maPrectenePdf) return false;
    if (qTokens.length > 0) {
      for (const tok of qTokens) {
        if (!l._search.includes(tok)) return false;
      }
    }
    return true;
  });

  // Při vyhledávání řadit nejrelevantnější shody nahoru (přesná linka -> trasa -> zastávka PDF)
  if (qTokens.length > 0) {
    filtered.sort((a, b) => {
      const score = x => {
        const lNorm = stripDiacritics(x.linka);
        const tNorm = stripDiacritics(x.trasa);
        let s = 0;
        if (lNorm === q || x.kodLinky === q) s += 100;
        else if (lNorm.startsWith(q)) s += 50;
        if (qTokens.every(t => tNorm.includes(t))) s += 30;
        if (x.maPrectenePdf) s += 5;
        return s;
      };
      return score(b) - score(a);
    });
  }

  const totalLines = filtered.length;
  const totalPdf = filtered.reduce((sum, l) => sum + l.verzeCount, 0);
  const totalPages = Math.max(1, Math.ceil(totalLines / limit));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * limit;
  const items = filtered.slice(start, start + limit).map(l => stripInternalLine(l, qTokens));

  return { totalLines, totalPdf, page: safePage, limit, totalPages, items };
}

function querySuggest(rawQ) {
  const q = stripDiacritics(String(rawQ || '').trim());
  if (!q || q.length < 1) {
    return { kraje: [], dopravci: [], zastavky: [], linky: [] };
  }
  const tokens = q.split(/\s+/).filter(Boolean);

  const kraje = CACHE.krajeStats
    .filter(k => stripDiacritics(k.nazev).includes(q))
    .slice(0, 4);

  const dopravci = CACHE.dopravci
    .filter(d => {
      const hay = stripDiacritics([d.nazev, ...(d.mhdMesta || []), ...(d.mhdZkratky || []), d.jeMhd ? 'mhd' : ''].join(' '));
      return tokens.every(t => hay.includes(t));
    })
    .slice(0, 8)
    .map(d => ({ id: d.id, nazev: d.nazev, jeMhd: Boolean(d.jeMhd), pocetLinek: d.pocetLinek }));

  const zastavky = [];
  for (const [key, entry] of (CACHE.placesMap || CACHE.stopsMap).entries()) {
    if (tokens.every(t => key.includes(t))) {
      zastavky.push({ nazev: entry.name, pocetLinek: entry.kody.size });
      if (zastavky.length >= 16) break;
    }
  }
  zastavky.sort((a, b) => b.pocetLinek - a.pocetLinek);
  const topZastavky = zastavky.slice(0, 8);

  const linky = [];
  for (const l of CACHE.groupedLines) {
    if (tokens.every(t => l._search.includes(t))) {
      linky.push({
        kodLinky: l.kodLinky,
        linka: l.linka,
        trasa: l.trasa,
        kraj: l.kraj,
        typ: l.typ,
        jeMhd: Boolean(l.jeMhd),
        dopravcePdf: l.dopravcePdf,
        snippet: findMatchSnippet(l, tokens)
      });
      if (linky.length >= 10) break;
    }
  }

  return { kraje, dopravci, zastavky: topZastavky, linky };
}

function querySuggestMista(rawQ) {
  const q = stripDiacritics(String(rawQ || '').trim());
  if (!q) return [];
  const tokens = q.split(/\s+/).filter(Boolean);
  const res = [];
  for (const [key, entry] of (CACHE.placesMap || new Map()).entries()) {
    if (!tokens.every(t => key.includes(t))) continue;
    let score = entry.kody.size;
    if (key === q) score += 10000;
    else if (key.startsWith(q)) score += 1000;
    res.push({ nazev: entry.name, pocetLinek: entry.kody.size, _score: score });
  }
  res.sort((a, b) => b._score - a._score || a.nazev.localeCompare(b.nazev, 'cs'));
  return res.slice(0, 10).map(({ nazev, pocetLinek }) => ({ nazev, pocetLinek }));
}

function lineMatchesMisto(line, qNorm, tokens) {
  for (const p of (line._places || [])) {
    if (tokens.every(t => p.norm.includes(t))) return { ok: true, match: p.name, exact: p.norm === qNorm, inRoute: true };
  }
  if (tokens.every(t => (line._trasaNorm || '').includes(t))) {
    return { ok: true, match: line.trasa, exact: false, inRoute: true };
  }
  if (line._pdfBlobNorm && tokens.every(t => line._pdfBlobNorm.includes(t))) {
    return { ok: true, match: qNorm, exact: false, inRoute: false };
  }
  return { ok: false };
}

function extrahujCasyProZastavkuZCache(line, mistoTokens) {
  const hlavniVerze = line.verze && (line.verze.find(v => v.stavPlatnosti === 'AKTUÁLNÍ') || line.verze[0]);
  if (!hlavniVerze || !hlavniVerze.url) return [];
  const cached = pdfReader.loadCachedParsedPdf(hlavniVerze.url);
  if (!cached) return [];

  // 1. Přednostně přesné strukturované odjezdy z parseru v3 (cached.zastavkyOdjezdy)
  if (cached.zastavkyOdjezdy && typeof cached.zastavkyOdjezdy === 'object') {
    const times = [];
    for (const [zast, odjList] of Object.entries(cached.zastavkyOdjezdy)) {
      const zNorm = stripDiacritics(zast);
      if (mistoTokens.every(tok => zNorm.includes(tok))) {
        for (const o of (Array.isArray(odjList) ? odjList : [])) {
          const cas = typeof o === 'string' ? o : (o && o.cas);
          if (cas && /^\d{1,2}:\d{2}$/.test(cas) && !times.includes(cas)) {
            times.push(cas);
            if (times.length >= 10) return times;
          }
        }
      }
    }
    if (times.length) return times;
  }

  // 2. Fallback pro starší cache bez zastavkyOdjezdy (jen validní časy s dvojtečkou, ne data 13.12.)
  if (!Array.isArray(cached.radky)) return [];
  const times = [];
  for (const r of cached.radky) {
    const tNorm = stripDiacritics(r.text || '');
    if (mistoTokens.every(tok => tNorm.includes(tok))) {
      const m = String(r.text || '').match(/\b([01]?\d|2[0-3]):[0-5]\d\b/g);
      if (m) {
        for (const tm of m) {
          if (!times.includes(tm)) times.push(tm);
          if (times.length >= 10) return times;
        }
      }
    }
  }
  return times;
}

function querySpojeni(odkudRaw, kamRaw, druh = '', dopravce = '') {
  const odkud = String(odkudRaw || '').trim();
  const kam = String(kamRaw || '').trim();
  const dopFiltr = String(dopravce || '').trim();
  const odkudQ = stripDiacritics(odkud);
  const kamQ = stripDiacritics(kam);

  if (!odkudQ && !kamQ && !dopFiltr && !druh) {
    return { odkud, kam, druh, dopravce: dopFiltr, prime: [], prestupy: [], info: 'Zadej Odkud, Kam, nebo vyber dopravce / MHD.' };
  }

  let baseLines = CACHE.groupedLines;
  if (druh) {
    baseLines = druh === 'mhd'
      ? baseLines.filter(l => l.jeMhd)
      : baseLines.filter(l => l.typ === druh);
  }
  if (dopFiltr) {
    baseLines = baseLines.filter(l => l.dopravceId === dopFiltr || (l.vsichniDopravciIds || []).includes(dopFiltr));
  }

  // Režim 1: Vyhledávání bez obou bodů (jen Odkud, jen Kam, nebo jen Dopravce / MHD / Vlaky)
  if (!odkudQ || !kamQ) {
    const singleQ = odkudQ || kamQ;
    const singleToks = singleQ ? singleQ.split(/\s+/).filter(Boolean) : [];
    const matched = [];
    for (const l of baseLines) {
      if (!singleQ) {
        matched.push({
          ...stripInternalLine(l),
          odjezdyPreview: [],
          _score: (l.typ === 'vlaky' ? 20 : 0) + (l.jeMhd ? 15 : 0)
        });
      } else {
        const dopNorm = stripDiacritics(`${l.dopravcePdf || ''} ${(l.vsichniDopravci || []).join(' ')}`);
        const mhdMestoShoda = druh === 'mhd' && singleToks.every(t =>
          dopNorm.includes(t) ||
          (l.mhdMesta || []).some(mm => stripDiacritics(mm).includes(t)) ||
          stripDiacritics(l.kraj || '').includes(t)
        );
        const m = lineMatchesMisto(l, singleQ, singleToks);
        // Při dotazu na MHD konkrétního města (např. MHD Zlín / MHD Praha / MHD Brno) upřednostnit a filtrovat skutečné MHD toho města
        if (druh === 'mhd') {
          if (mhdMestoShoda || (m.ok && m.inRoute)) {
            matched.push({
              ...stripInternalLine(l),
              shodaOdkud: m.ok ? m.match : l.trasa,
              odjezdyPreview: l.maPrectenePdf ? extrahujCasyProZastavkuZCache(l, singleToks) : [],
              _score: (mhdMestoShoda ? 200 : 0) + (m.exact ? 50 : 0) + (m.inRoute ? 25 : 0) + (l.zdroj === 'DSZO' ? 30 : 0)
            });
          }
        } else if (m.ok || singleToks.every(t => l._search.includes(t))) {
          matched.push({
            ...stripInternalLine(l),
            shodaOdkud: m.ok ? m.match : l.trasa,
            odjezdyPreview: l.maPrectenePdf ? extrahujCasyProZastavkuZCache(l, singleToks) : [],
            _score: (m.exact ? 50 : 0) + (m.inRoute ? 25 : 0) + (l.jeMhd ? 15 : 0) + (l.typ === 'vlaky' ? 10 : 0)
          });
        }
      }
    }
    matched.sort((a, b) => (b._score || 0) - (a._score || 0) || String(a.linka || '').localeCompare(String(b.linka || ''), 'cs', { numeric: true }));
    const out = matched.slice(0, 150).map(({ _score, ...rest }) => rest);
    return {
      odkud,
      kam,
      druh,
      dopravce: dopFiltr,
      rezim: 'filtr',
      prime: out,
      prestupy: [],
      celkemPrime: matched.length,
      celkemPrestupu: 0
    };
  }

  const tokA = odkudQ.split(/\s+/).filter(Boolean);
  const tokB = kamQ.split(/\s+/).filter(Boolean);

  const linesA = [];
  const linesB = [];
  const prime = [];

  for (const l of baseLines) {
    const mA = lineMatchesMisto(l, odkudQ, tokA);
    const mB = lineMatchesMisto(l, kamQ, tokB);
    if (mA.ok && mB.ok) {
      let score = 0;
      if (mA.exact) score += 40;
      if (mB.exact) score += 40;
      if (mA.inRoute && mB.inRoute) score += 30;
      if (l.jeMhd) score += 15;
      if (l.typ === 'vlaky') score += 20;
      if (l.maPrectenePdf) score += 10;
      prime.push({
        ...stripInternalLine(l),
        shodaOdkud: mA.match,
        shodaKam: mB.match,
        odjezdyPreview: l.maPrectenePdf ? extrahujCasyProZastavkuZCache(l, tokA) : [],
        _score: score
      });
    } else {
      if (mA.ok) linesA.push({ line: l, match: mA });
      if (mB.ok) linesB.push({ line: l, match: mB });
    }
  }

  prime.sort((a, b) => b._score - a._score || String(a.linka || '').localeCompare(String(b.linka || ''), 'cs', { numeric: true }));
  const primeOut = prime.slice(0, 60).map(({ _score, ...rest }) => rest);

  // Spojení s 1 přestupem přes společný přestupní uzel
  const prestupy = [];
  if (linesA.length > 0 && linesB.length > 0) {
    const topA = linesA.slice(0, 140);
    const topB = linesB.slice(0, 140);

    // Index cílových linek podle místa přestupu
    const bByPlace = new Map();
    for (const itemB of topB) {
      for (const p of (itemB.line._places || [])) {
        if (p.norm.length < 4) continue;
        if (tokA.every(t => p.norm.includes(t)) || tokB.every(t => p.norm.includes(t))) continue;
        if (!bByPlace.has(p.norm)) bByPlace.set(p.norm, { name: p.name, items: [] });
        bByPlace.get(p.norm).items.push(itemB);
      }
    }

    const seenPair = new Set();
    const perHubCount = new Map();
    const candidates = [];

    for (const itemA of topA) {
      for (const p of (itemA.line._places || [])) {
        const hub = bByPlace.get(p.norm);
        if (!hub) continue;
        const hubWeight = (CACHE.placesMap.get(p.norm)?.kody.size || 1);
        for (const itemB of hub.items.slice(0, 8)) {
          if (itemA.line.kodLinky === itemB.line.kodLinky) continue;
          const pairKey = `${itemA.line.kodLinky}|${itemB.line.kodLinky}`;
          if (seenPair.has(pairKey)) continue;
          seenPair.add(pairKey);
          const score =
            hubWeight * 2 +
            (itemA.line.typ === 'vlaky' ? 25 : 0) +
            (itemB.line.typ === 'vlaky' ? 25 : 0) +
            (itemA.match.exact ? 20 : 0) +
            (itemB.match.exact ? 20 : 0);
          candidates.push({
            prestup: hub.name,
            prestupNorm: p.norm,
            usek1: stripInternalLine(itemA.line),
            usek2: stripInternalLine(itemB.line),
            _score: score
          });
        }
      }
    }

    candidates.sort((a, b) => b._score - a._score);
    for (const c of candidates) {
      const cnt = perHubCount.get(c.prestupNorm) || 0;
      if (cnt >= 2) continue;
      perHubCount.set(c.prestupNorm, cnt + 1);
      prestupy.push({ prestup: c.prestup, usek1: c.usek1, usek2: c.usek2 });
      if (prestupy.length >= 15) break;
    }
  }

  return {
    odkud,
    kam,
    druh,
    prime: primeOut,
    prestupy,
    celkemPrime: prime.length,
    celkemPrestupu: prestupy.length
  };
}

function parsujCasNaMinuty(casStr) {
  const m = String(casStr || '').trim().match(/^(\d{1,2})[:.](\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function najdiSpojNaMape(params) {
  const kodQ = String(params.kod || '').trim();
  const linkaQ = String(params.linka || '').trim().replace(/^L(?=\d)/i, '').replace(/^VLAK-/i, '');
  const zdrojQ = String(params.zdroj || '').trim().toLowerCase();
  const startTimeQ = String(params.startTime || '').trim();
  const delayMin = Number(params.delayMin);
  const stopSeq = Number(params.stopSeq) || 0;

  let line = (kodQ && CACHE.linesByKod.get(kodQ)) || null;
  if (!line && linkaQ) {
    const normL = linkaQ.toLowerCase();
    const kandidati = CACHE.groupedLines.filter(l => {
      const lNum = String(l.linka || '').trim().toLowerCase();
      const lKod = String(l.kodLinky || '').trim().toLowerCase();
      if (lNum !== normL && lKod !== normL && !lKod.endsWith(normL.padStart(3, '0'))) return false;
      if (zdrojQ === 'idzk') return (l.kraje || [l.kraj]).some(k => /zlín/i.test(k)) || l.zdroj === 'DSZO';
      if (zdrojQ === 'pid') return (l.kraje || [l.kraj]).some(k => /praha|středočesk/i.test(k));
      if (zdrojQ === 'idsjmk') return (l.kraje || [l.kraj]).some(k => /jihomorav/i.test(k));
      if (zdrojQ === 'vlaky') return l.typ === 'vlaky';
      return true;
    });
    kandidati.sort((a, b) => {
      const aExact = String(a.linka || '').toLowerCase() === normL ? 1 : 0;
      const bExact = String(b.linka || '').toLowerCase() === normL ? 1 : 0;
      return (bExact - aExact) || ((b.maPrectenePdf ? 1 : 0) - (a.maPrectenePdf ? 1 : 0)) || ((b.pocetSpoju || 0) - (a.pocetSpoju || 0));
    });
    line = kandidati[0] || null;
  }

  if (!line) {
    return { nalezenaLinka: false, linkaInfo: null, aktualniSpoj: null };
  }

  const verze = (line.verze && (line.verze.find(v => v.stavPlatnosti === 'AKTUÁLNÍ') || line.verze[0])) || null;
  const cached = verze && verze.url ? pdfReader.loadCachedParsedPdf(verze.url) : null;
  const spoje = (cached && Array.isArray(cached.spoje)) ? cached.spoje : [];

  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const effMin = isFinite(delayMin) ? (nowMin - delayMin) : nowMin;

  let startMinQ = null;
  if (startTimeQ) {
    const mSt = startTimeQ.match(/^(\d{1,2}):(\d{2})/);
    if (mSt) startMinQ = Number(mSt[1]) * 60 + Number(mSt[2]);
  }

  let bestSpoj = null;
  let bestScore = -1e9;
  for (const sp of spoje) {
    const zast = Array.isArray(sp.zastavky) ? sp.zastavky.filter(z => z && z.cas) : [];
    if (zast.length < 2) continue;
    const minList = zast.map(z => parsujCasNaMinuty(z.cas)).filter(m => m !== null);
    if (minList.length < 2) continue;
    const prvni = minList[0];
    const posl = minList[minList.length - 1];
    let score = 0;

    if (startMinQ !== null) {
      const diffStart = Math.abs(prvni - startMinQ);
      if (diffStart <= 2) score += 500;
      else if (diffStart <= 10) score += 200 - diffStart * 10;
    }

    if (effMin >= prvni - 2 && effMin <= posl + 3) {
      score += 300;
      score -= Math.abs(((prvni + posl) / 2) - effMin) * 0.2;
    } else {
      const dist = effMin < prvni ? (prvni - effMin) : (effMin - posl);
      if (dist > 45) continue;
      score += 100 - dist * 2;
    }
    score += Math.min(20, zast.length * 0.5);

    if (score > bestScore) {
      bestScore = score;
      bestSpoj = { sp, zast, prvni, posl };
    }
  }

  let aktualniSpoj = null;
  if (bestSpoj) {
    const { sp, zast, prvni, posl } = bestSpoj;
    let curIdx = 0;
    if (stopSeq > 0 && stopSeq <= zast.length) {
      curIdx = stopSeq - 1;
    } else {
      for (let i = 0; i < zast.length; i++) {
        const m = parsujCasNaMinuty(zast[i].cas);
        if (m !== null && m <= effMin) curIdx = i;
      }
    }
    const nextIdx = Math.min(zast.length - 1, curIdx + 1);
    const span = Math.max(1, posl - prvni);
    const procenta = Math.max(0, Math.min(100, Math.round(((effMin - prvni) / span) * 100)));

    aktualniSpoj = {
      cislo: sp.cislo || '',
      smerNazev: sp.smerNazev || `${zast[0].nazev} → ${zast[zast.length - 1].nazev}`,
      odkud: zast[0].nazev,
      kam: zast[zast.length - 1].nazev,
      odjezdStart: zast[0].cas,
      prijezdCil: zast[zast.length - 1].cas,
      aktualniZastavka: zast[curIdx] ? zast[curIdx].nazev : '',
      pristiZastavka: zast[nextIdx] ? zast[nextIdx].nazev : '',
      pristiCas: zast[nextIdx] ? zast[nextIdx].cas : '',
      procenta,
      poznamky: sp.poznamky || [],
      zastavky: zast.map((z, i) => ({
        nazev: z.nazev,
        cas: z.cas,
        projeta: i < curIdx,
        aktualni: i === curIdx,
        pristi: i === nextIdx && nextIdx !== curIdx,
        symboly: z.symboly || []
      }))
    };
  }

  return {
    nalezenaLinka: true,
    linkaInfo: {
      kodLinky: line.kodLinky,
      linka: line.linka,
      trasa: line.trasa,
      dopravce: line.dopravcePdf,
      kraj: line.kraj,
      typ: line.typ,
      platnostText: line.platnostText || '',
      pocetZastavek: (line.zastavky || []).length,
      vsechnyZastavky: (line.zastavky || []).slice(0, 40)
    },
    aktualniSpoj
  };
}

function queryTabule(zastavkaRaw, casRaw = '', druh = '', datumRaw = '', jenJede = false) {
  const zastavka = String(zastavkaRaw || '').trim();
  const qNorm = stripDiacritics(zastavka);
  const targetDate = calendar.parsujDatumIso(datumRaw);
  const denInfo = calendar.popisDne(targetDate);
  if (!qNorm) {
    return { zastavka: '', cas: '', denInfo, odjezdy: [], bezCache: [], info: 'Zadej název zastávky nebo města.' };
  }

  const now = new Date();
  const jeDnes = denInfo.iso === calendar.formatDatumIso(now);
  const nowMin = parsujCasNaMinuty(casRaw) ?? (jeDnes ? (now.getHours() * 60 + now.getMinutes()) : 0);
  const casZobrazeni = `${String(Math.floor(nowMin / 60)).padStart(2, '0')}:${String(nowMin % 60).padStart(2, '0')}`;
  const tokens = qNorm.split(/\s+/).filter(Boolean);

  let baseLines = CACHE.groupedLines;
  if (druh) {
    baseLines = druh === 'mhd'
      ? baseLines.filter(l => l.jeMhd)
      : baseLines.filter(l => l.typ === druh);
  }

  const odjezdy = [];
  const bezCache = [];
  const seenDep = new Set();

  for (const l of baseLines) {
    const m = lineMatchesMisto(l, qNorm, tokens);
    if (!m.ok) continue;

    // 1a. Systematická mapa zastavkyOdjezdy (načtená z rychlé per-PDF cache na disku -> 0 trvalé RAM, plné detaily př/od/směr/přes/poznámky!)
    let sysOdjezdyMap = l.zastavkyOdjezdy;
    if (!sysOdjezdyMap) {
      const aktivniVerze = (l.verze || []).find(v => v.stavPlatnosti === 'AKTUÁLNÍ' && v.maPrectenePdf)
        || (l.verze || []).find(v => v.maPrectenePdf)
        || (l.verze && l.verze[0]);
      if (aktivniVerze && aktivniVerze.url) {
        const cachedFull = pdfReader.loadCachedParsedPdf(aktivniVerze.url);
        if (cachedFull && cachedFull.zastavkyOdjezdy && Object.keys(cachedFull.zastavkyOdjezdy).length > 0) {
          sysOdjezdyMap = cachedFull.zastavkyOdjezdy;
        }
      }
    }

    if (sysOdjezdyMap && typeof sysOdjezdyMap === 'object' && Object.keys(sysOdjezdyMap).length > 0) {
      let naselSys = false;
      for (const [zNazev, odjArr] of Object.entries(sysOdjezdyMap)) {
        const zNorm = stripDiacritics(zNazev);
        if (!tokens.every(tok => zNorm.includes(tok))) continue;
        naselSys = true;
        for (const item of (odjArr || [])) {
          const padT = item.c;
          const min = parsujCasNaMinuty(padT);
          if (min === null) continue;
          const key = `${l.kodLinky}|${padT}|${item.sm || ''}`;
          if (seenDep.has(key)) continue;
          seenDep.add(key);

          const jizda = calendar.vyhodnotJizduVDen(targetDate, item.p || '', null, item.pt || '');
          if (jenJede && !jizda.jede) continue;

          const liveZpoz = jeDnes ? livePositions.ziskejZpozdeniProLinku(l.kodLinky, l.linka, l.kraj) : null;
          const zpozMin = liveZpoz && typeof liveZpoz.zpozdeniMin === 'number' ? liveZpoz.zpozdeniMin : null;
          let diff = (min + (zpozMin && zpozMin > 0 ? zpozMin : 0)) - nowMin;
          if (diff < -2) diff += 1440;
          const spojTxt = item.s ? `${l.typ === 'vlaky' ? 'Vlak' : 'Spoj'} ${item.s}` : '';
          let cekaniMin = 0;
          if (item.pr) {
            const prMin = parsujCasNaMinuty(item.pr);
            if (prMin !== null && min >= prMin && (min - prMin) <= 180) cekaniMin = min - prMin;
          }
          const prTxt = item.pr ? `př ${item.pr} • od ${padT}${cekaniMin > 0 ? ` (stojí ${cekaniMin} min)` : ''}` : '';
          const smerPlny = item.od && item.sm
            ? `${item.od} → ${item.sm}`
            : (item.sm ? `→ ${item.sm}` : l.trasa);
          const detailParts = [
            zNazev,
            spojTxt,
            item.pres ? `přes: ${item.pres}` : '',
            item.pt ? `⚠ ${item.pt}` : (item.p ? `[${item.p}]` : '')
          ].filter(Boolean);

          odjezdy.push({
            cas: padT,
            prijezd: item.pr || '',
            cekaniMin,
            prijezdText: prTxt,
            zpozdeniMin: zpozMin,
            zpozdeniZdroj: liveZpoz ? liveZpoz.zdroj : '',
            jedeDnes: jizda.jede,
            stavJizdyDuvod: jizda.duvod || '',
            zaMinut: Math.max(0, diff),
            zitra: jeDnes && min < nowMin - 2,
            kodLinky: l.kodLinky,
            linka: l.linka,
            typ: l.typ,
            jeMhd: Boolean(l.jeMhd),
            trasa: smerPlny,
            odkud: item.od || '',
            kam: item.sm || '',
            pres: item.pres || '',
            spoj: item.s || '',
            poznamky: item.p || '',
            poznamkyText: item.pt || '',
            dopravcePdf: l.dopravcePdf,
            kraj: l.kraj,
            radekText: detailParts.join(' • ')
          });
        }
      }
      if (naselSys) continue;
    }

    // 1b. Rychlá cesta v RAM: starší mapa zastavkyCasy (než doběhne systematický přepars)
    if (l.zastavkyCasy && typeof l.zastavkyCasy === 'object') {
      let naselVMape = false;
      for (const [zNazev, casyArr] of Object.entries(l.zastavkyCasy)) {
        const zNorm = stripDiacritics(zNazev);
        if (!tokens.every(tok => zNorm.includes(tok))) continue;
        naselVMape = true;
        for (const padT of (casyArr || [])) {
          const min = parsujCasNaMinuty(padT);
          if (min === null) continue;
          const key = `${l.kodLinky}|${padT}`;
          if (seenDep.has(key)) continue;
          seenDep.add(key);

          let diff = min - nowMin;
          if (diff < -2) diff += 1440;
          odjezdy.push({
            cas: padT,
            zaMinut: Math.max(0, diff),
            zitra: min < nowMin - 2,
            kodLinky: l.kodLinky,
            linka: l.linka,
            typ: l.typ,
            jeMhd: Boolean(l.jeMhd),
            trasa: l.trasa,
            dopravcePdf: l.dopravcePdf,
            kraj: l.kraj,
            radekText: `${zNazev} • ${casyArr.slice(0, 8).join(', ')}`
          });
        }
      }
      if (naselVMape) continue;
    }

    // 2. Fallback: detailní cache PDF na disku (pro dříve přečtená PDF)
    const hlavniVerze = l.verze && l.verze[0];
    const cached = hlavniVerze && hlavniVerze.url ? pdfReader.loadCachedParsedPdf(hlavniVerze.url) : null;
    if (!cached || !Array.isArray(cached.radky)) {
      if (bezCache.length < 20) bezCache.push(stripInternalLine(l));
      continue;
    }

    for (const r of cached.radky) {
      const txt = String(r.text || '');
      const tNorm = stripDiacritics(txt);
      if (!tokens.every(tok => tNorm.includes(tok))) continue;
      const casy = txt.match(/\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/g);
      if (!casy) continue;

      for (const rawT of casy) {
        const normT = rawT.replace('.', ':');
        const min = parsujCasNaMinuty(normT);
        if (min === null) continue;
        const padT = `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
        const key = `${l.kodLinky}|${padT}`;
        if (seenDep.has(key)) continue;
        seenDep.add(key);

        let diff = min - nowMin;
        if (diff < -2) diff += 1440; // zítřejší spoj po půlnoci

        odjezdy.push({
          cas: padT,
          zaMinut: Math.max(0, diff),
          zitra: min < nowMin - 2,
          kodLinky: l.kodLinky,
          linka: l.linka,
          typ: l.typ,
          jeMhd: Boolean(l.jeMhd),
          trasa: l.trasa,
          dopravcePdf: l.dopravcePdf,
          kraj: l.kraj,
          radekText: txt.slice(0, 120)
        });
      }
    }
  }

  odjezdy.sort((a, b) => a.zaMinut - b.zaMinut || a.cas.localeCompare(b.cas));
  return {
    zastavka,
    cas: casZobrazeni,
    denInfo,
    druh,
    jenJede: Boolean(jenJede),
    celkemOdjezdu: odjezdy.length,
    odjezdy: odjezdy.slice(0, 80),
    bezCache
  };
}

async function computePdfDiff(urlA, urlB, kodLinky = '') {
  const [a, b] = await Promise.all([
    pdfReader.readAndCachePdf(urlA, kodLinky),
    pdfReader.readAndCachePdf(urlB, kodLinky)
  ]);

  const normRow = s => String(s || '').replace(/\s+/g, ' ').trim();
  const zA = new Set((a.zastavky || []).map(z => stripDiacritics(z)));
  const zB = new Set((b.zastavky || []).map(z => stripDiacritics(z)));

  const pridaneZastavky = (b.zastavky || []).filter(z => !zA.has(stripDiacritics(z)));
  const odebraneZastavky = (a.zastavky || []).filter(z => !zB.has(stripDiacritics(z)));

  const radkyA = (a.radky || []).map(r => normRow(r.text)).filter(Boolean);
  const radkyB = (b.radky || []).map(r => normRow(r.text)).filter(Boolean);
  const setA = new Set(radkyA);
  const setB = new Set(radkyB);

  const pridaneRadky = radkyB.filter(r => !setA.has(r));
  const odebraneRadky = radkyA.filter(r => !setB.has(r));
  const shodneCount = radkyB.filter(r => setA.has(r)).length;

  return {
    platnostA: a.platnostText || '',
    platnostB: b.platnostText || '',
    pocetRadkuA: radkyA.length,
    pocetRadkuB: radkyB.length,
    shodneCount,
    pridaneZastavky: pridaneZastavky.slice(0, 80),
    odebraneZastavky: odebraneZastavky.slice(0, 80),
    pridaneRadky: pridaneRadky.slice(0, 150),
    odebraneRadky: odebraneRadky.slice(0, 150),
    celkemPridanychRadku: pridaneRadky.length,
    celkemOdebranychRadku: odebraneRadky.length
  };
}

const HANDLERS = {
  getUvodniData() {
    return {
      aktualniCas: sync.formatDatumCas(),
      kraje: sync.KRAJE_SEZNAM,
      dopravci: CACHE.dopravci,
      odjezdy: CACHE.validItems.slice(0, 2000),
      novinky: CACHE.novinky.slice(0, 30),
      statistiky: {
        celkem: CACHE.stats.celkemPdf,
        stazeno: CACHE.stats.stazeno,
        ceka: CACHE.stats.ceka
      }
    };
  },

  async porovnejNaPozadi(spoj, dopravceId) {
    const ted = sync.formatDatumCas();
    const kod = (spoj && spoj.kodLinky) || '';
    const line = CACHE.linesByKod.get(kod);
    const verze = line ? line.verze : [];
    const stazene = verze.filter(v => v.stazeno);

    let webDopravceOk = false;
    const testUrl = spoj && (spoj.pdfUrl || spoj.url || (verze[0] && verze[0].url));
    if (testUrl && /^https?:\/\/drive\.google\.com\/file\/d\//i.test(testUrl)) {
      webDopravceOk = true;
    } else if (testUrl) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 3500);
        const resp = await fetch(testUrl, { method: 'HEAD', signal: controller.signal });
        clearTimeout(timeout);
        webDopravceOk = resp.ok || (resp.status >= 200 && resp.status < 400);
      } catch {
        webDopravceOk = false;
      }
    }

    const vysledek = {
      cas: ted.plnyText,
      dopravceId: dopravceId || (spoj && spoj.dopravceId) || 'idos',
      linka: (spoj && spoj.linka) || '—',
      kodLinky: kod,
      shodySOstatnimi: stazene.length,
      stazenoPolozek: verze.length,
      webDopravceOk
    };
    writeJsonSafe('porovnani_na_pozadi.json', vysledek);
    return vysledek;
  },

  overAdminPinServer(pin) {
    return overAdminPin(pin);
  },

  zmenAdminPinServer(staryPin, novyPin) {
    if (!overAdminPin(staryPin)) {
      return { ok: false, error: 'Současný PIN nesouhlasí.' };
    }
    const novy = String(novyPin || '').trim();
    if (novy.length < 4) {
      return { ok: false, error: 'Nový PIN musí mít alespoň 4 znaky.' };
    }
    if (novy.length > 64) {
      return { ok: false, error: 'Nový PIN je příliš dlouhý.' };
    }
    const zmeneno = sync.formatDatumCas().plnyText;
    writeJsonSafe(ADMIN_CONFIG_FILE, {
      pinHash: hashAdminPin(novy),
      zmeneno
    });
    return { ok: true, message: `Administrátorský PIN byl bezpečně změněn (${zmeneno}).` };
  },

  async obnovMapuPrejmenovaniServer() {
    const scriptPath = path.join(__dirname, 'build_rename_map.js');
    await new Promise((resolve, reject) => {
      execFile(process.execPath, [scriptPath], { cwd: ROOT_DIR, timeout: 60000 }, (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr || err.message));
        resolve(stdout);
      });
    });
    return {
      ok: true,
      mapa: nactiInfoMapyPrejmenovani()
    };
  },

  nactiOdkazyDocsServer() {
    return { soubory: nactiOdkazyDocsPrehled() };
  },

  async pridejOdkazDocsServer(nazevSouboru, urlText, popis = '') {
    const povolene = new Set(['odkazy_jizdni_rady.md', 'odkazy_vlaky.md']);
    const soubor = povolene.has(nazevSouboru) ? nazevSouboru : 'odkazy_jizdni_rady.md';
    const url = String(urlText || '').trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      return { ok: false, error: 'Zadejte platnou adresu začínající na https:// nebo http://' };
    }
    try { new URL(url); } catch {
      return { ok: false, error: 'Neplatný formát URL adresy.' };
    }
    const full = path.join(DOCS_DIR, soubor);
    fs.mkdirSync(DOCS_DIR, { recursive: true });
    let obsah = '';
    try { obsah = fs.readFileSync(full, 'utf8'); } catch {}
    if (obsah.includes(url)) {
      return { ok: false, error: 'Tento odkaz už v souboru existuje.' };
    }
    const cistyPopis = String(popis || '').replace(/[\r\n[\]()]/g, ' ').trim();
    const radek = cistyPopis ? `\n- [${cistyPopis}](${url})\n` : `\n- ${url}\n`;
    fs.appendFileSync(full, radek, 'utf8');

    let syncInfo = null;
    try {
      syncInfo = await sync.syncVlastniOdkazy();
      obnovCache();
    } catch {}

    return {
      ok: true,
      soubor,
      url,
      syncInfo,
      soubory: nactiOdkazyDocsPrehled()
    };
  },

  pridejVlastniVylukuServer(pin, payload) {
    if (!overAdminPin(pin)) {
      return { ok: false, error: 'Pro uložení výluky je vyžadován platný administrátorský PIN.' };
    }
    const p = payload && typeof payload === 'object' ? payload : {};
    const zastavka = String(p.zastavka || '').trim();
    const smer = String(p.smer || '').trim();
    const titulek = String(p.titulek || '').trim() || (zastavka && smer ? `${zastavka} směr ${smer}` : zastavka);
    const popis = String(p.popis || '').trim();
    const kraj = String(p.kraj || 'Zlínský kraj').trim();
    const platnost = String(p.platnost || '').trim();
    const typKod = String(p.typ || 'presun').trim();
    const linkyRaw = String(p.linky || '').trim();
    const linky = linkyRaw ? linkyRaw.split(/[\s,;]+/).map(x => x.trim()).filter(Boolean).slice(0, 16) : [];

    if (!titulek) return { ok: false, error: 'Zadejte alespoň název výluky nebo dotčenou zastávku.' };

    const typMap = {
      presun: '🚏 Přesun / změna zastávky',
      vyluka: '🚧 Výluka',
      nejede: '🚫 Spoj nejede / zrušeno',
      odklon: '🔀 Odklon / uzavírka',
      zpozdeni: '⏱️ Zpoždění',
      omezeni: '⚠️ Omezení provozu'
    };

    const novy = {
      id: `vlastni_${Date.now()}`,
      zdroj: 'Vlastní hlášení správce',
      zdrojKod: 'vlastni',
      vlastni: true,
      kraj,
      titulek,
      popis: popis || (zastavka && smer ? `Omezení zastávky ${zastavka} ve směru ${smer}.` : titulek),
      url: '',
      linky,
      zastavky: [zastavka, smer].filter(Boolean),
      smery: zastavka ? [{ zastavka, smer, detail: String(p.detailSmeru || '').trim() }] : [],
      platnost,
      typ: typMap[typKod] ? typKod : 'omezeni',
      typStitek: typMap[typKod] || '⚠️ Omezení provozu',
      datum: sync.formatDatumCas().plnyText
    };

    const list = [novy, ...nactiVlastniVyluky()].slice(0, 100);
    writeJsonSafe(VLASTNI_VYLUKY_FILE, list);
    return { ok: true, polozka: novy };
  },

  smazVlastniVylukuServer(pin, id) {
    if (!overAdminPin(pin)) {
      return { ok: false, error: 'Neplatný administrátorský PIN.' };
    }
    const list = nactiVlastniVyluky().filter(x => String(x.id) !== String(id));
    writeJsonSafe(VLASTNI_VYLUKY_FILE, list);
    return { ok: true };
  },

  nactiDataProWeb() {
    const ted = sync.formatDatumCas();
    const all = CACHE.allItems;
    const valid = CACHE.validItems;
    const stazeno = valid.filter(p => p.stazeno).length;
    const ceka = valid.filter(p => p.stavStazeni === 'ČEKÁ').length;
    const preskoceno = valid.filter(p => p.stavStazeni === 'PŘESKOČENO').length;
    const bezKodu = all.filter(p => !p.kodLinky || p.kodLinky === '000000');

    const poctySouboru = {};
    for (const p of valid) {
      if (p.nazevSouboru) poctySouboru[p.nazevSouboru] = (poctySouboru[p.nazevSouboru] || 0) + 1;
    }
    const duplicityCount = Object.values(poctySouboru).filter(c => c > 1).length;

    const vyjimky = [];
    for (const p of bezKodu.slice(0, 10)) {
      vyjimky.push({
        kraj: p.kraj || 'Nezařazený kraj',
        dopravce: p.dopravcePdf || 'IDOS',
        nazev: p.trasa || p.url || 'Bez názvu',
        stav: 'ZAMITNUTO_BOTEM',
        duvody: ['Mimo formát jízdního řádu']
      });
    }
    for (const p of valid.filter(x => !x.stazeno).slice(0, 15)) {
      vyjimky.push({
        kraj: p.kraj,
        dopravce: p.dopravcePdf,
        nazev: `Linka ${p.linka} · ${p.trasa} (${p.datumPlatnosti})`,
        stav: p.stavStazeni === 'PŘESKOČENO' ? 'ZAMITNUTO_BOTEM' : 'KE_KONTROLE',
        duvody: [p.stavStazeni === 'PŘESKOČENO' ? 'Opakované selhání stažení' : 'Čeká na stažení PDF na Drive']
      });
    }

    const pasmaKraje = {};
    for (const k of CACHE.krajeStats) {
      const dopVKraji = CACHE.dopravci.filter(d => d.kraje.includes(k.nazev)).slice(0, 8);
      pasmaKraje[k.nazev] = { dopravci: {} };
      for (const d of dopVKraji) {
        pasmaKraje[k.nazev].dopravci[d.id] = {
          dopravce: d.nazev,
          pasma: [`${d.pocetLinek} linek`, `${d.pocetPdf} PDF`]
        };
      }
    }

    return {
      frontaNovinek: { polozky: CACHE.novinky },
      overeniBotu: {
        souhrn: {
          overeno: stazeno,
          duplicity: duplicityCount,
          keKontrole: ceka,
          zamitnuto: preskoceno + bezKodu.length
        },
        vyjimky
      },
      celkovyStavSystemu: {
        posledniBeh: CACHE.posledniBeh,
        dopravcuSAktivnimiJr: CACHE.dopravci.length,
        pocetDopravcuCelkem: CACHE.dopravci.length,
        celkemAktivniJrNaWebech: valid.length,
        celkemStazenoPdf: stazeno
      },
      souhrnOdNavstevy: {
        odCasu: CACHE.souhrnOdCasu,
        aktualizovano: ted.plnyText,
        novePolozky: CACHE.novinky.filter(n => n.stav === 'NOVA').length,
        noveVyluky: CACHE.stats.budouci || 0,
        stazenoPdf: stazeno,
        noveOdjezdy: CACHE.stats.unikatniLinky
      },
      ulozisteInfo: {
        rezim: `Lokální server + PDF čtečka (IDOS: ${CACHE.stats.zdroje.idos}, DSZO: ${CACHE.stats.zdroje.dszo}, SŽ: ${CACHE.stats.zdroje.sz} | Přečteno PDF: ${CACHE.stats.indexovanoPdf}, Zastávek v indexu: ${CACHE.stats.pocetZastavek})`,
        slozekDrive: CACHE.krajeStats.length
      },
      syncState: CACHE.syncState,
      indexState: CACHE.indexState,
      autoSync: CACHE.autoSync,
      statistiky: CACHE.stats,
      zivePolohy: livePositions.getCachedSummary(),
      mapaPrejmenovani: nactiInfoMapyPrejmenovani(),
      odkazyDocs: nactiOdkazyDocsPrehled(),
      zabezpeceni: {
        maVlastniPin: Boolean(nactiAdminConfig().pinHash),
        pinZmeneno: nactiAdminConfig().zmeneno || ''
      },
      krajeDopravci: CACHE.dopravci,
      tarifniPasmaCR: { kraje: pasmaKraje },
      presahyKraju: { polozky: [] },
      vylukySystemu: { polozky: [] },
      technickePoznamky: {
        polozky: [
          {
            kraj: 'Zdroje dat',
            dopravce: 'IDOS + DSZO + Správa železnic',
            zprava: `IDOS: ${CACHE.stats.zdroje.idos} PDF • DSZO Zlín: ${CACHE.stats.zdroje.dszo} PDF • Vlaky SŽ: ${CACHE.stats.zdroje.sz} tratí.`
          },
          {
            kraj: 'Fulltext PDF index',
            dopravce: 'PDF.js čtečka řádků',
            zprava: `Přečteno a zaindexováno ${CACHE.stats.indexovanoPdf} PDF (${CACHE.stats.pocetZastavek} unikátních zastávek). Každé nově otevřené PDF se automaticky přidá do indexu.`
          }
        ]
      }
    };
  },

  async spustAktualizaciZWebu() {
    if (CACHE.syncState.running) return HANDLERS.nactiDataProWeb();
    CACHE.syncState = { running: true, phase: 'Start', detail: 'Spouštím živou synchronizaci…', lastResult: null };
    try {
      const result = await sync.runFullSync(progress => {
        CACHE.syncState = {
          running: true,
          phase: progress.faze || 'Sync',
          detail: progress.stranky
            ? `IDOS: ${progress.stranky} stránek (${progress.nalezeno} JŘ)`
            : `${progress.faze}: ${progress.nalezeno} položek`,
          lastResult: null
        };
      });
      obnovCache();
      CACHE.syncState = {
        running: false,
        phase: 'Hotovo',
        detail: `Hotovo za ${(result.trvaniMs / 1000).toFixed(1)} s (IDOS: ${result.idos.scrapedCount}, DSZO: ${result.dszo.count}, SŽ: ${result.vlaky.count})`,
        lastResult: result
      };
    } catch (err) {
      CACHE.syncState = { running: false, phase: 'Chyba', detail: err.message, lastResult: null };
    }
    return HANDLERS.nactiDataProWeb();
  },

  async spustIndexaciPdf(krajFiltr = '', limit = 100) {
    if (CACHE.indexState.running) return CACHE.indexState;
    const filtr = String(krajFiltr || '').trim();
    const prioritniSkore = l => {
      if (l.typ === 'vlaky') return 0;
      if (l.typ === 'ostatni') return 1;
      if (l.jeMhd) return 2;
      if ((l.kraje || []).includes('Zlínský kraj')) return 3;
      return 4;
    };
    const cilove = CACHE.groupedLines
      .filter(l => {
        if (!filtr) return true;
        if (filtr === '__VLAKY__') return l.typ === 'vlaky';
        return (l.kraje || [l.kraj]).includes(filtr);
      })
      .slice()
      .sort((a, b) => prioritniSkore(a) - prioritniSkore(b))
      .map(l => {
        const urls = (l.verze || []).map(v => v && v.url).filter(u => u && !/drive\.google\.com/i.test(u));
        return { kodLinky: l.kodLinky, url: urls[0], urls };
      })
      .filter(x => x.url);

    const numLimit = Number(limit);
    const neomezene = numLimit === 0 || String(limit).toUpperCase() === 'ALL';
    const maxPocet = neomezene ? 0 : Math.min(2000, Math.max(10, numLimit || 100));
    const existIdx = pdfReader.loadPdfIndex();
    const zbyvaKeCteni = cilove.filter(x => {
      const rec = existIdx[x.url];
      return !rec || !rec.schemaVersion || rec.schemaVersion < 3;
    }).length;
    const cilovyPocet = neomezene ? zbyvaKeCteni : Math.min(maxPocet, zbyvaKeCteni);

    CACHE.indexStopRequested = false;
    CACHE.indexState = {
      running: true,
      zpracovano: 0,
      celkem: cilovyPocet,
      ok: 0,
      failed: 0,
      totalIndexed: Object.keys(existIdx).length,
      celkemDostupnych: cilove.length,
      posledniSoubory: [],
      detail: cilovyPocet === 0
        ? 'Všechna PDF v tomto výběru jsou už přečtená!'
        : `Spouštím postupné čtení ${cilovyPocet} PDF (${filtr === '__VLAKY__' ? 'Vlaky SŽ' : (filtr || 'Celá ČR')})…`
    };

    if (cilovyPocet === 0) {
      CACHE.indexState.running = false;
      return CACHE.indexState;
    }

    // Běží asynchronně na pozadí – KAŽDÝ 1 stažený soubor okamžitě přidá své zastávky a časy do živého indexu!
    (async () => {
      try {
        const res = await pdfReader.indexBatchPdfs(cilove, {
          limit: maxPocet,
          concurrency: 3,
          shouldStop: () => Boolean(CACHE.indexStopRequested),
          onFileDone: ({ kodLinky, parsed, totalIndexed }) => {
            const line = CACHE.linesByKod.get(kodLinky);
            if (line) {
              const zSet = new Set([...(line.zastavky || []), ...(parsed.zastavky || [])]);
              line.zastavky = Array.from(zSet);
              if (parsed.zastavkyCasy) line.zastavkyCasy = parsed.zastavkyCasy;
              if (Array.isArray(parsed.spoje)) line.pocetSpoju = parsed.spoje.length;
              if (parsed.platnostText) line.platnostText = parsed.platnostText;
              if (parsed.platnostOd) line.platnostOd = parsed.platnostOd;
              if (parsed.platnostDo) line.platnostDo = parsed.platnostDo;
              if (parsed.hlavickaTrasa && (!line.trasa || /^Linka\s+/i.test(line.trasa))) {
                line.trasa = parsed.hlavickaTrasa;
              }
              line.maPrectenePdf = true;
              line.pocetRadkuPdf = Math.max(line.pocetRadkuPdf || 0, parsed.pocetRadku || 0);
              const snippetBlob = [parsed.platnostText, parsed.dopravceDetail, ...line.zastavky, ...parsed.radky.slice(0, 60).map(r => r.text)].join(' | ');
              line._pdfBlob = snippetBlob;
              line._pdfBlobNorm = stripDiacritics(snippetBlob);
              line._search = sestavSearchBlob(line, snippetBlob);
              pridejZastavkyDoIndexu(kodLinky, parsed.zastavky);
            }
            CACHE.stats.pocetZastavek = CACHE.stopsMap.size;
            CACHE.stats.indexovanoPdf = totalIndexed;

            const logItem = {
              kod: kodLinky,
              trasa: parsed.hlavickaTrasa || (line && line.trasa) || kodLinky,
              zastavek: (parsed.zastavky || []).length,
              spoju: (parsed.spoje || []).length,
              zastavkyUkazka: (parsed.zastavky || []).slice(0, 4).join(' → '),
              cas: sync.formatDatumCas().kratkyCas
            };
            const seznam = [logItem, ...(CACHE.indexState.posledniSoubory || [])].slice(0, 20);
            CACHE.indexState.posledniSoubory = seznam;
          },
          onProgress: p => {
            const akt = (CACHE.indexState.posledniSoubory || [])[0];
            const aktTxt = akt ? ` • právě přečteno: ${akt.kod} (${akt.zastavek} zast., ${akt.spoju} spojů)` : '';
            CACHE.indexState = {
              ...CACHE.indexState,
              zpracovano: p.zpracovano,
              celkem: p.celkem,
              ok: p.ok,
              failed: p.failed,
              totalIndexed: p.totalIndexed,
              detail: `Postupně čtu PDF ${p.zpracovano}/${p.celkem} (celkem ${CACHE.stats.pocetZastavek.toLocaleString('cs-CZ')} zastávek)${aktTxt}`
            };
          }
        });
        obnovCache();
        CACHE.indexState = {
          ...CACHE.indexState,
          running: false,
          zpracovano: res.processed,
          celkem: res.processed,
          ok: res.ok,
          failed: res.failed,
          totalIndexed: res.totalIndexed,
          celkemDostupnych: cilove.length,
          detail: res.stopped
            ? `Pozastaveno uživatelem po +${res.ok} PDF (v indexu celkem ${res.totalIndexed} PDF a ${CACHE.stats.pocetZastavek} zastávek).`
            : `Hotovo! Přečteno +${res.ok} PDF (celkem v indexu ${res.totalIndexed} PDF a ${CACHE.stats.pocetZastavek} zastávek).`
        };
      } catch (err) {
        CACHE.indexState = { ...CACHE.indexState, running: false, detail: `Chyba: ${err.message}` };
      }
    })();

    return CACHE.indexState;
  },

  zastavIndexaciPdf() {
    CACHE.indexStopRequested = true;
    CACHE.indexState = { ...CACHE.indexState, detail: 'Zastavuji po dokončení aktuální dávky…' };
    return CACHE.indexState;
  },

  oznacNovinkuJakoPrectenou(id) {
    for (const n of CACHE.novinky) {
      if (Number(n.id) === Number(id)) n.stav = 'PRECTENA';
    }
    writeJsonSafe('novinky_idos.json', CACHE.novinky);
    return { polozky: CACHE.novinky };
  },

  oznacVsechnyNovinkyJakoPrecteneServer() {
    for (const n of CACHE.novinky) n.stav = 'PRECTENA';
    writeJsonSafe('novinky_idos.json', CACHE.novinky);
    return { polozky: CACHE.novinky };
  },

  nastavAutoSyncServer(enabled, intervalHours) {
    CACHE.autoSync.enabled = Boolean(enabled);
    if (intervalHours !== undefined && intervalHours !== null) {
      CACHE.autoSync.intervalHours = Math.min(168, Math.max(1, Number(intervalHours) || 6));
    }
    writeJsonSafe(AUTO_CONFIG_FILE, {
      enabled: CACHE.autoSync.enabled,
      intervalHours: CACHE.autoSync.intervalHours,
      lastAutoRun: CACHE.autoSync.lastAutoRun
    });
    naplanujAutoSync();
    return CACHE.autoSync;
  },

  resetujSouhrnOdNavstevy() {
    const ted = sync.formatDatumCas().plnyText;
    CACHE.souhrnOdCasu = ted;
    return {
      odCasu: ted,
      aktualizovano: ted,
      novePolozky: 0,
      noveVyluky: 0,
      stazenoPdf: 0,
      noveOdjezdy: 0
    };
  }
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 5 * 1024 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function sendFile(res, filepath, contentType) {
  try {
    const content = fs.readFileSync(filepath, 'utf8');
    res.writeHead(200, { 'Content-Type': `${contentType}; charset=utf-8` });
    res.end(content);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Chyba načtení souboru: ' + err.message);
  }
}

function sendBinaryFile(res, filepath, contentType) {
  try {
    const buf = fs.readFileSync(filepath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=86400',
      'Content-Length': buf.length
    });
    res.end(buf);
  } catch (err) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Soubor nenalezen');
  }
}

async function handlePdfProxy(res, targetUrl) {
  if (!targetUrl) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Chybí parametr url');
  }
  let parsed;
  try { parsed = new URL(targetUrl); } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Neplatná URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !ALLOWED_PDF_HOSTS.has(parsed.hostname.toLowerCase())) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Nepovolená doména pro PDF proxy');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await fetch(parsed.toString(), {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0' }
    });
    clearTimeout(timeout);
    if (!resp.ok) {
      res.writeHead(resp.status, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(`PDF nelze načíst (HTTP ${resp.status})`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'inline; filename="jizdni-rad.pdf"',
      'Cache-Control': 'public, max-age=3600',
      'Content-Length': buf.length
    });
    res.end(buf);
  } catch (err) {
    clearTimeout(timeout);
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Chyba načítání PDF: ' + err.message);
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      if (urlObj.searchParams.get('page') === 'admin') {
        return sendFile(res, path.join(PUBLIC_DIR, 'Admin.html'), 'text/html');
      }
      return sendFile(res, path.join(PUBLIC_DIR, 'Index.html'), 'text/html');
    }

    if (req.method === 'GET' && (pathname === '/admin' || pathname === '/Admin.html')) {
      return sendFile(res, path.join(PUBLIC_DIR, 'Admin.html'), 'text/html');
    }

    if (req.method === 'GET' && (pathname === '/tabule' || pathname === '/Tabule.html')) {
      return sendFile(res, path.join(PUBLIC_DIR, 'Tabule.html'), 'text/html');
    }

    if (req.method === 'GET' && (pathname === '/vyveska' || pathname === '/Vyveska.html')) {
      return sendFile(res, path.join(PUBLIC_DIR, 'Vyveska.html'), 'text/html');
    }

    if (req.method === 'GET' && (pathname === '/mapa' || pathname === '/Mapa.html')) {
      return sendFile(res, path.join(PUBLIC_DIR, 'Mapa.html'), 'text/html');
    }

    if (req.method === 'GET' && (pathname === '/vyluky' || pathname === '/Vyluky.html')) {
      return sendFile(res, path.join(PUBLIC_DIR, 'Vyluky.html'), 'text/html');
    }

    if (req.method === 'GET' && pathname === '/health') {
      return sendJson(res, 200, {
        ok: true,
        cloud: IS_CLOUD,
        linky: CACHE.stats.unikatniLinky,
        zastavky: CACHE.stats.pocetZastavek
      });
    }

    if (req.method === 'GET' && pathname === '/manifest.json') {
      return sendFile(res, path.join(PUBLIC_DIR, 'manifest.json'), 'application/manifest+json');
    }

    if (req.method === 'GET' && pathname === '/sw.js') {
      return sendFile(res, path.join(PUBLIC_DIR, 'sw.js'), 'application/javascript');
    }

    if (req.method === 'GET' && pathname === '/icon.svg') {
      return sendFile(res, path.join(PUBLIC_DIR, 'icon.svg'), 'image/svg+xml');
    }

    if (req.method === 'GET' && pathname === '/api/live-polohy') {
      try {
        const force = urlObj.searchParams.get('force') === '1';
        const data = await livePositions.nactiZivePolohy({ force });
        return sendJson(res, 200, data);
      } catch (err) {
        return sendJson(res, 502, { error: err.message });
      }
    }

    if (req.method === 'GET' && pathname === '/api/vyluky') {
      try {
        const force = urlObj.searchParams.get('force') === '1';
        const live = await livePositions.nactiVyluky({ force });
        const vlastni = nactiVlastniVyluky();
        const pdfVyluky = najdiVylukoveJrZPdf(40);
        const polozky = [...vlastni, ...(live.polozky || [])];
        return sendJson(res, 200, {
          aktualizovano: live.aktualizovano || sync.formatDatumCas().kratkyCas,
          celkem: polozky.length,
          celkemVlastni: vlastni.length,
          celkemPdfVyluk: pdfVyluky.length,
          polozky,
          vylukoveJr: pdfVyluky
        });
      } catch (err) {
        return sendJson(res, 502, { error: err.message });
      }
    }

    if (req.method === 'GET' && pathname === '/api/idzk-trasy') {
      try {
        const linkaQ = urlObj.searchParams.get('linka') || '';
        const geo = await livePositions.nactiTrasuIdzk(linkaQ);
        return sendJson(res, 200, geo);
      } catch (err) {
        return sendJson(res, 502, { error: err.message });
      }
    }

    if (req.method === 'GET' && pathname === '/api/spoj-na-mape') {
      try {
        const info = najdiSpojNaMape({
          kod: urlObj.searchParams.get('kod') || '',
          linka: urlObj.searchParams.get('linka') || '',
          zdroj: urlObj.searchParams.get('zdroj') || '',
          startTime: urlObj.searchParams.get('startTime') || '',
          delayMin: urlObj.searchParams.get('delayMin'),
          stopSeq: urlObj.searchParams.get('stopSeq')
        });
        const lat = urlObj.searchParams.get('lat');
        const lon = urlObj.searchParams.get('lon');
        const misto = (lat && lon) ? await livePositions.zjistiMistoZCoord(lat, lon) : '';
        return sendJson(res, 200, { ...info, misto });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    if (req.method === 'GET' && (pathname === '/bg-bus.png' || pathname === '/bg-bus.jpg' || pathname === '/bg-bus.webp')) {
      const ext = path.extname(pathname).toLowerCase();
      const mime = ext === '.jpg' ? 'image/jpeg' : (ext === '.webp' ? 'image/webp' : 'image/png');
      return sendBinaryFile(res, path.join(PUBLIC_DIR, path.basename(pathname)), mime);
    }

    if (req.method === 'GET' && pathname === '/api/meta') {
      return sendJson(res, 200, {
        aktualniCas: sync.formatDatumCas(),
        posledniBeh: CACHE.posledniBeh,
        syncState: CACHE.syncState,
        indexState: CACHE.indexState,
        statistiky: CACHE.stats,
        kraje: CACHE.krajeStats,
        druhy: CACHE.druhyStats,
        dopravci: CACHE.dopravci,
        novinky: CACHE.novinky.slice(0, 30)
      });
    }

    if (req.method === 'GET' && pathname === '/api/linky') {
      return sendJson(res, 200, queryLines(urlObj.searchParams));
    }

    if (req.method === 'GET' && pathname === '/api/suggest') {
      return sendJson(res, 200, querySuggest(urlObj.searchParams.get('q') || ''));
    }

    if (req.method === 'GET' && pathname === '/api/suggest-mista') {
      return sendJson(res, 200, querySuggestMista(urlObj.searchParams.get('q') || ''));
    }

    if (req.method === 'GET' && pathname === '/api/spojeni') {
      return sendJson(res, 200, querySpojeni(
        urlObj.searchParams.get('odkud') || '',
        urlObj.searchParams.get('kam') || '',
        urlObj.searchParams.get('druh') || '',
        urlObj.searchParams.get('dopravce') || ''
      ));
    }

    if (req.method === 'GET' && pathname === '/api/tabule') {
      return sendJson(res, 200, queryTabule(
        urlObj.searchParams.get('zastavka') || '',
        urlObj.searchParams.get('cas') || '',
        urlObj.searchParams.get('druh') || '',
        urlObj.searchParams.get('datum') || '',
        urlObj.searchParams.get('jenJede') === '1'
      ));
    }

    if (req.method === 'GET' && pathname === '/api/diff-pdf') {
      const urlA = urlObj.searchParams.get('urlA') || '';
      const urlB = urlObj.searchParams.get('urlB') || '';
      const kod = urlObj.searchParams.get('kod') || '';
      if (!urlA || !urlB) return sendJson(res, 400, { error: 'Chybí urlA nebo urlB pro porovnání.' });
      try {
        const diff = await computePdfDiff(urlA, urlB, kod);
        return sendJson(res, 200, diff);
      } catch (err) {
        return sendJson(res, 422, { error: err.message });
      }
    }

    if (req.method === 'GET' && pathname === '/api/detail') {
      const kod = urlObj.searchParams.get('kod') || '';
      const line = CACHE.linesByKod.get(kod);
      if (!line) return sendJson(res, 404, { error: 'Linka nenalezena' });
      return sendJson(res, 200, {
        ...stripInternalLine(line),
        vsichniDopravci: line.vsichniDopravci,
        zastavky: line.zastavky,
        verze: line.verze
      });
    }

    if (req.method === 'GET' && pathname === '/api/pdf-rows') {
      const targetUrl = urlObj.searchParams.get('url') || '';
      const kod = urlObj.searchParams.get('kod') || '';
      const force = urlObj.searchParams.get('refresh') === '1';
      try {
        const line = kod && CACHE.linesByKod.get(kod);
        const candidates = [targetUrl];
        if (line && Array.isArray(line.verze)) {
          for (const v of line.verze) {
            if (v && v.url && !candidates.includes(v.url) && !/drive\.google\.com/i.test(v.url)) {
              candidates.push(v.url);
            }
          }
        }
        // Fallback pro DSZO Zlín (Google Drive URL -> veřejný IDOS ekvivalent 825xxx)
        if (/^DSZO(\d{1,3})$/i.test(kod)) {
          const num = kod.replace(/^DSZO/i, '').padStart(3, '0');
          const idosEq = CACHE.linesByKod.get(`825${num}`);
          if (idosEq && Array.isArray(idosEq.verze)) {
            for (const v of idosEq.verze) {
              if (v && v.url && !candidates.includes(v.url) && !/drive\.google\.com/i.test(v.url)) {
                candidates.push(v.url);
              }
            }
          }
        }
        let parsed = null;
        let lastErr = null;
        for (const u of candidates) {
          if (!u || /drive\.google\.com/i.test(u)) continue;
          try {
            parsed = await pdfReader.readAndCachePdf(u, kod, { forceRefresh: force });
            break;
          } catch (e) {
            lastErr = e;
          }
        }
        if (!parsed) throw lastErr || new Error('PDF se nepodařilo načíst');

        // Okamžitě obohatit živý in-memory vyhledávací index o přečtené zastávky, časy, spoje a text
        if (line) {
          const zSet = new Set([...(line.zastavky || []), ...(parsed.zastavky || [])]);
          line.zastavky = Array.from(zSet);
          if (parsed.zastavkyCasy) line.zastavkyCasy = parsed.zastavkyCasy;
          if (parsed.zastavkyOdjezdy) line.zastavkyOdjezdy = parsed.zastavkyOdjezdy;
          if (Array.isArray(parsed.spoje)) line.pocetSpoju = parsed.spoje.length;
          line.kraje = detekujVsechnyKraje(line.kraj, line.trasa, line.dopravcePdf, line.zastavky);
          line.maPrectenePdf = true;
          line.pocetRadkuPdf = Math.max(line.pocetRadkuPdf || 0, parsed.pocetRadku || 0);
          const snippetBlob = [parsed.platnostText, parsed.dopravceDetail, ...line.zastavky, ...parsed.radky.slice(0, 80).map(r => r.text)].join(' | ');
          line._pdfBlob = snippetBlob;
          line._pdfBlobNorm = stripDiacritics(snippetBlob);
          line._search = sestavSearchBlob(line, snippetBlob);
          pridejZastavkyDoIndexu(kod, parsed.zastavky);
        }
        return sendJson(res, 200, parsed);
      } catch (err) {
        return sendJson(res, 422, { error: err.message });
      }
    }

    if (req.method === 'GET' && pathname === '/api/sync-status') {
      return sendJson(res, 200, CACHE.syncState);
    }

    if (req.method === 'GET' && pathname === '/api/index-status') {
      return sendJson(res, 200, CACHE.indexState);
    }

    if (req.method === 'GET' && pathname === '/api/pdf-proxy') {
      return handlePdfProxy(res, urlObj.searchParams.get('url'));
    }

    if (req.method === 'POST' && pathname.startsWith('/api/')) {
      const fnName = decodeURIComponent(pathname.slice('/api/'.length));
      const handler = HANDLERS[fnName];
      if (typeof handler !== 'function') {
        return sendJson(res, 404, { error: `Neznámá funkce: ${fnName}` });
      }
      const raw = await readBody(req);
      let args = [];
      if (raw) {
        const parsed = JSON.parse(raw);
        args = Array.isArray(parsed.args) ? parsed.args : [];
      }
      const result = await handler(...args);
      return sendJson(res, 200, result);
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Nenalezeno');
  } catch (err) {
    console.error('Server error:', err);
    sendJson(res, 500, { error: err.message });
  }
});

nactiAutoConfig();
naplanujAutoSync();

server.listen(PORT, HOST, () => {
  console.log(`Server běží na http://${HOST === '0.0.0.0' ? '0.0.0.0' : 'localhost'}:${PORT} (režim: ${IS_CLOUD ? 'CLOUD' : 'LOKÁLNÍ'})`);
  console.log(
    `Načteno ${CACHE.stats.unikatniLinky} linek (${CACHE.stats.celkemPdf} PDF) | ` +
    `IDOS: ${CACHE.stats.zdroje.idos} | DSZO: ${CACHE.stats.zdroje.dszo} | Vlaky SŽ: ${CACHE.stats.zdroje.sz} | ` +
    `PDF index: ${CACHE.stats.indexovanoPdf} (${CACHE.stats.pocetZastavek} zastávek)`
  );
  console.log(
    `Automatická synchronizace: ${CACHE.autoSync.enabled ? `ZAPNUTO (každých ${CACHE.autoSync.intervalHours} h, příště: ${CACHE.autoSync.nextRunAt})` : 'VYPNUTO'}`
  );
  // Zahřát živé polohy a výluky hned po startu serveru, aby /tabule mělo živá zpoždění ihned
  setTimeout(() => {
    livePositions.nactiZivePolohy().catch(() => {});
    livePositions.nactiVyluky().catch(() => {});
  }, 1500);

  if (IS_CLOUD) {
    console.log('[Cloud] Běží v úsporném cloudovém režimu (PDF se čtou živě na vyžádání, živé polohy a výluky aktivní).');
    return;
  }

  // Automaticky na pozadí postupně doskenovat všechna zbývající PDF (každou zastávku i všechny časy)
  setTimeout(() => {
    if (!CACHE.indexState.running) {
      HANDLERS.spustIndexaciPdf('', 0);
      console.log('[AutoScan] Spuštěno plynulé skenování všech zastávek a časů ze zbývajících PDF na pozadí (priorita: Vlaky SŽ -> Lanovky -> MHD -> celá ČR).');
    }
  }, 4000);

  // Automatický hlídač složky docs/ (odkazy_vlaky.md, odkazy_jizdni_rady.md i jakékoliv nové soubory s odkazy)
  const docsDir = path.join(ROOT_DIR, 'docs');
  if (fs.existsSync(docsDir)) {
    let docsWatchTimer = null;
    try {
      fs.watch(docsDir, (eventType, filename) => {
        if (!filename || !/\.(md|txt)$/i.test(filename)) return;
        clearTimeout(docsWatchTimer);
        docsWatchTimer = setTimeout(async () => {
          try {
            console.log(`[DocsWatch] Zjištěna změna v docs/${filename} – automaticky stahuji a kontroluji odkazy…`);
            const vRes = await sync.syncVlastniOdkazy();
            const szRes = await sync.syncVlakySZ();
            obnovCache();
            console.log(`[DocsWatch] Hotovo (vlastní odkazy: ${vRes.count} PDF z ${vRes.zdroje} stránek, vlaky SŽ: ${szRes.count} tratí).`);
            if (!CACHE.indexState.running) HANDLERS.spustIndexaciPdf('', 0);
          } catch (e) {
            console.error('[DocsWatch] Chyba:', e.message);
          }
        }, 2000);
      });
      console.log('[DocsWatch] Hlídání složky docs/ ZAPNUTO – jakýkoliv nový odkaz v odkazy_*.md se stáhne automaticky.');
    } catch {}
  }
});
