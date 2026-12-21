// Český dopravní kalendář a vyhodnocení provozních poznámek (X, 6, +, svátky, jede/nejede DD.MM.YY)

const ROMAN_MONTHS = {
  I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6,
  VII: 7, VIII: 8, IX: 9, X: 10, XI: 11, XII: 12
};

// Výpočet Velikonoční neděle (Meeus/Jones/Butcher)
function velikonoceNedele(rok) {
  const a = rok % 19;
  const b = Math.floor(rok / 100);
  const c = rok % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mesic = Math.floor((h + l - 7 * m + 114) / 31);
  const den = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(rok, mesic - 1, den);
}

function jeCeskySvatek(date) {
  const d = date.getDate();
  const m = date.getMonth() + 1;
  const y = date.getFullYear();
  const pevne = [
    [1, 1], [1, 5], [8, 5], [5, 7], [6, 7],
    [28, 9], [28, 10], [17, 11], [24, 12], [25, 12], [26, 12]
  ];
  if (pevne.some(([sd, sm]) => sd === d && sm === m)) return true;

  const velNe = velikonoceNedele(y);
  const velPa = new Date(velNe.getFullYear(), velNe.getMonth(), velNe.getDate() - 2);
  const velPo = new Date(velNe.getFullYear(), velNe.getMonth(), velNe.getDate() + 1);
  if (d === velPa.getDate() && m === velPa.getMonth() + 1) return true;
  if (d === velPo.getDate() && m === velPo.getMonth() + 1) return true;
  return false;
}

function parsujDatumIso(datumStr) {
  if (!datumStr) return new Date();
  const m = String(datumStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
}

function formatDatumIso(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function popisDne(date) {
  const dny = ['neděle', 'pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota'];
  const svatek = jeCeskySvatek(date);
  const dow = date.getDay(); // 0=Ne..6=So
  const typ = svatek
    ? 'státní svátek (+)'
    : (dow === 0 ? 'neděle (+)' : (dow === 6 ? 'sobota (6)' : 'pracovní den (X)'));
  return {
    iso: formatDatumIso(date),
    cs: `${date.getDate()}.${date.getMonth() + 1}.${date.getFullYear()}`,
    denNazev: dny[dow],
    dow,
    jeSvatek: svatek,
    jePracovni: !svatek && dow >= 1 && dow <= 5,
    jeSobota: !svatek && dow === 6,
    jeNedeleNeboSvatek: svatek || dow === 0,
    typText: typ
  };
}

function datumVSeznamuTextu(date, text) {
  const d = date.getDate();
  const m = date.getMonth() + 1;
  const y = date.getFullYear();
  const y2 = y % 100;
  const t = String(text || '');

  // 1. Rozsahy typu "28. – 31.12." nebo "28.12. – 31.12.26"
  const reRangeSameMonth = /\b(\d{1,2})\.\s*[–-]\s*(\d{1,2})\.(\d{1,2})\.(?:(\d{2,4}))?\b/g;
  let rm;
  while ((rm = reRangeSameMonth.exec(t)) !== null) {
    const d1 = Number(rm[1]);
    const d2 = Number(rm[2]);
    const mm = Number(rm[3]);
    const yy = rm[4] ? Number(rm[4]) : null;
    if (mm === m && d >= d1 && d <= d2 && (yy === null || yy === y || yy === y2)) {
      return true;
    }
  }

  // 2. Rozsahy s římskými měsíci typu "28. – 31.XII." nebo "8.II. – 9.VII."
  const reRomanRange = /\b(\d{1,2})\.(?:(XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)\.)?\s*[–-]\s*(\d{1,2})\.(XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)\./g;
  while ((rm = reRomanRange.exec(t)) !== null) {
    const d1 = Number(rm[1]);
    const m1 = rm[2] ? ROMAN_MONTHS[rm[2]] : ROMAN_MONTHS[rm[4]];
    const d2 = Number(rm[3]);
    const m2 = ROMAN_MONTHS[rm[4]];
    const cur = m * 100 + d;
    if (cur >= (m1 * 100 + d1) && cur <= (m2 * 100 + d2)) return true;
  }

  // 3. Jednotlivá data: "24.12.26", "1.1.27", "25.12.2026", "24.12.", "25., 26.12."
  const reListSameMonth = /\b((?:\d{1,2}\.,\s*)+)(\d{1,2})\.(\d{1,2})\.(?:(\d{2,4}))?\b/g;
  while ((rm = reListSameMonth.exec(t)) !== null) {
    const days = rm[1].match(/\d{1,2}/g).map(Number);
    days.push(Number(rm[2]));
    const mm = Number(rm[3]);
    const yy = rm[4] ? Number(rm[4]) : null;
    if (mm === m && days.includes(d) && (yy === null || yy === y || yy === y2)) return true;
  }

  const reSingle = /\b(\d{1,2})\.(\d{1,2})\.(?:(\d{2,4}))?\b/g;
  while ((rm = reSingle.exec(t)) !== null) {
    const dd = Number(rm[1]);
    const mm = Number(rm[2]);
    const yy = rm[3] ? Number(rm[3]) : null;
    if (dd === d && mm === m && (yy === null || yy === y || yy === y2)) return true;
  }

  // 4. Římské datum jednotlivé: "25.XII.", "1.I."
  const reRomanSingle = /\b(\d{1,2})\.(XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)\./g;
  while ((rm = reRomanSingle.exec(t)) !== null) {
    if (Number(rm[1]) === d && ROMAN_MONTHS[rm[2]] === m) return true;
  }

  return false;
}

/**
 * Vyhodnotí, zda spoj jede v zadaný den na základě jeho kódů poznámek a jejich vysvětlivek.
 * @param {Date} date
 * @param {string[]} poznKody - např. ["10", "X", "6+"]
 * @param {Object} poznamkyMapa - např. { "10": "nejede 25.12.26, 1.1.27", "16": "jede 25.12.26, 1.1.27" }
 * @param {string} inlinePoznText - volitelný sloučený text z indexu (např. "10: nejede 25.12.26, 1.1.27")
 */
function vyhodnotJizduVDen(date, poznKody = [], poznamkyMapa = {}, inlinePoznText = '') {
  const info = popisDne(date);
  const kody = Array.isArray(poznKody)
    ? poznKody.map(k => String(k || '').trim()).filter(Boolean)
    : String(poznKody || '').split(',').map(k => k.trim()).filter(Boolean);

  // 1. Standardní denní značky v kódech (X, 6, +, 6+, XH, 1+)
  let maDennniOmezeni = false;
  let splnilDenni = false;
  const denniKody = [];

  for (const rawK of kody) {
    const k = rawK.replace(/H$/i, ''); // H = nízkopodlažní / bezbariérový, ne denní omezení
    if (/^[X6+]+$/.test(k)) {
      maDennniOmezeni = true;
      denniKody.push(k);
      if (k.includes('X') && info.jePracovni) splnilDenni = true;
      if (k.includes('6') && info.jeSobota) splnilDenni = true;
      if (k.includes('+') && info.jeNedeleNeboSvatek) splnilDenni = true;
    }
  }
  if (maDennniOmezeni && !splnilDenni) {
    return {
      jede: false,
      duvod: `Jede jen v ${denniKody.join('/')} (vybraný den: ${info.typText})`
    };
  }

  // 2. Textové poznámky (z poznamkyMapa nebo z inlinePoznText)
  const texty = [];
  for (const k of kody) {
    if (poznamkyMapa && poznamkyMapa[k]) texty.push(poznamkyMapa[k]);
  }
  if (!texty.length && inlinePoznText) {
    for (const part of String(inlinePoznText).split(';')) {
      const cleaned = part.replace(/^\s*[\w+]+\s*:\s*/, '').trim();
      if (cleaned) texty.push(cleaned);
    }
  }

  for (const txt of texty) {
    // Rozdělit na věty/klauzule "jede ..." a "nejede ..."
    const mNejede = txt.match(/nejede\s+([^;]+)/i);
    if (mNejede && datumVSeznamuTextu(date, mNejede[1])) {
      return { jede: false, duvod: `Nejede (${txt})` };
    }

    // Pokud text začíná čistě "jede <konkrétní data>" (bez "jede v pracovních dnech / v sobotu"), jede POUZE v ta data!
    const mJedeJen = txt.match(/^jede\s+((?:jen\s+|pouze\s+)?\d{1,2}\..+)$/i);
    if (mJedeJen) {
      if (!datumVSeznamuTextu(date, mJedeJen[1])) {
        return { jede: false, duvod: `Jede jen v jiné dny (${txt})` };
      }
    }

    // Slovní "jede v pracovních dnech / v sobotu / v neděli"
    if (/^jede\s+v\s+pracovn/i.test(txt) && !info.jePracovni) {
      return { jede: false, duvod: `Jede jen v pracovní dny (${txt})` };
    }
    if (/^jede\s+v\s+sobotu\s*$/i.test(txt) && !info.jeSobota) {
      return { jede: false, duvod: `Jede jen v sobotu (${txt})` };
    }
    if (/^jede\s+v\s+neděli/i.test(txt) && !info.jeNedeleNeboSvatek) {
      return { jede: false, duvod: `Jede jen v neděli/svátky (${txt})` };
    }
  }

  return { jede: true, duvod: texty.length ? texty.join('; ') : '' };
}

module.exports = {
  jeCeskySvatek,
  parsujDatumIso,
  formatDatumIso,
  popisDne,
  vyhodnotJizduVDen
};
