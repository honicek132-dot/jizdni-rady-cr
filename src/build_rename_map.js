const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');

function cleanTitle(s) {
  return String(s || '')
    .replace(/[\\/:*?"<>|]+/g, ' - ')
    .replace(/\s+/g, ' ')
    .replace(/\s+-\s+-\s+/g, ' - ')
    .trim();
}

function buildReadableName(kod, trasa, platOd, platDo, fallbackPlatText) {
  const cKod = cleanTitle(kod);
  const cTrasa = cleanTitle(trasa).slice(0, 82).trim();
  let plat = '';
  if (platOd && platDo) {
    plat = `Platí od ${platOd} do ${platDo}`;
  } else if (platOd) {
    plat = `Platí od ${platOd}`;
  } else if (fallbackPlatText) {
    const m = String(fallbackPlatText).match(/plat[ií]\s+od\s+[\d.]+(?:\s+do\s+[\d.]+)?/i);
    if (m) plat = m[0].replace(/^plat/i, 'Plat');
  }
  const base = [cKod, cTrasa].filter(Boolean).join(' ') + (plat ? ` (${plat})` : '');
  return cleanTitle(base).slice(0, 140).trim() + '.pdf';
}

function main() {
  const pdfIdx = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'pdf_index.json'), 'utf8'));
  const idos = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'idos_platnosti.json'), 'utf8'));
  const vlakyRaw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'vlaky_sz.json'), 'utf8'));
  const vlaky = Array.isArray(vlakyRaw) ? vlakyRaw : (vlakyRaw.trate || vlakyRaw.vlaky || Object.values(vlakyRaw));

  const byOldName = {};
  const byFileId = {};
  const usedNames = new Map();

  function register(oldName, fileId, targetBase, extraId) {
    let finalName = targetBase;
    const upperTarget = finalName.toUpperCase();
    const ownerKey = String(oldName || fileId || '').toUpperCase();
    if (usedNames.has(upperTarget) && usedNames.get(upperTarget) !== ownerKey) {
      const suf = extraId ? ` [${extraId}]` : ' (v2)';
      finalName = targetBase.replace(/\.pdf$/i, '') + suf + '.pdf';
    }
    usedNames.set(finalName.toUpperCase(), ownerKey);
    if (oldName) byOldName[String(oldName).toUpperCase()] = finalName;
    if (fileId) byFileId[String(fileId)] = finalName;
    return finalName;
  }

  for (const p of idos) {
    if (!p) continue;
    const idx = p.url && pdfIdx[p.url];
    const kod = (idx && idx.hlavickaKod && /^\d{6}$/.test(idx.hlavickaKod)) ? idx.hlavickaKod : (p.kodLinky || '');
    if (!kod || kod === '000000') continue;
    const trasa = (idx && idx.hlavickaTrasa) || p.trasa || (`Linka ${kod}`);
    const platOd = (idx && idx.platnostOd) || p.datumPlatnosti || '';
    const platDo = (idx && idx.platnostDo) || '';
    const platTxt = (idx && idx.platnostText) || p.platnost || '';

    let oldName = p.nazevSouboru || '';
    if (!oldName && p.url) {
      const m = String(p.url).match(/\b(L\d{6}_\d{6}_\d+\.pdf)\b/i);
      if (m) oldName = m[1];
    }
    const mVer = String(oldName || p.url || '').match(/_(\d+)\.pdf$/i);
    const verId = mVer ? mVer[1] : '';

    const target = buildReadableName(kod, trasa, platOd, platDo, platTxt);
    register(oldName, p.souborId || '', target, verId);
  }

  for (const v of vlaky) {
    if (!v) continue;
    const idx = v.url && pdfIdx[v.url];
    const rawKod = (idx && idx.hlavickaKod) || String(v.linka || v.kodLinky || '').replace(/^SZ/i, '');
    if (!rawKod) continue;
    const trasa = (idx && idx.hlavickaTrasa) || v.trasa || (`Trať ${rawKod}`);
    const platOd = (idx && idx.platnostOd) || v.datumPlatnosti || '';
    const platDo = (idx && idx.platnostDo) || '';
    const platTxt = (idx && idx.platnostText) || v.platnost || '';
    const target = buildReadableName(rawKod, trasa, platOd, platDo, platTxt);

    const oldNames = new Set();
    if (v.nazevSouboru) oldNames.add(v.nazevSouboru);
    if (v.url) {
      try {
        const m = decodeURIComponent(String(v.url)).match(/\/([^/]+\.pdf)/i);
        if (m) oldNames.add(m[1]);
      } catch {}
    }
    oldNames.add(`k${rawKod.padStart(3, '0')}.pdf`);

    for (const on of oldNames) {
      register(on, v.souborId || '', target, '');
    }
  }

  const out = {
    vygenerovano: new Date().toISOString(),
    celkemOldNames: Object.keys(byOldName).length,
    celkemFileIds: Object.keys(byFileId).length,
    byOldName,
    byFileId
  };
  const outPath = path.join(DATA_DIR, 'prejmenovani_mapa.json');
  fs.writeFileSync(outPath, JSON.stringify(out), 'utf8');

  console.log(`Generated ${outPath}: ${out.celkemOldNames} byOldName | ${out.celkemFileIds} byFileId`);
  console.log('  000032:', byOldName['L000032_261213_439946.PDF']);
  console.log('  PID 129:', byOldName['L100129_261213_441570.PDF']);
  console.log('  Zlin 820811:', byOldName['L820811_261213_439658.PDF']);
  console.log('  Vlak k001:', byOldName['K001.PDF']);
  console.log('  Vlak k330:', byOldName['K330.PDF']);
}

main();
