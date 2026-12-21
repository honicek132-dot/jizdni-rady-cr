// Připraví lehký balíček deploy_cloud/ pro bezplatné nasazení 24/7 na Render.com (512 MB RAM)
// Všechny soubory mají pod 12 MB -> lze nahrát i přímo přes prohlížeč na GitHub bez instalace Gitu!

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'deploy_cloud');

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function main() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // 1. Kořenové konfigurační soubory
  for (const f of ['package.json', 'package-lock.json', 'render.yaml', '.gitignore']) {
    const src = path.join(ROOT, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(OUT_DIR, f));
  }

  // 2. Zdrojové kódy, veřejné stránky a odkazy
  copyDir(path.join(ROOT, 'src'), path.join(OUT_DIR, 'src'));
  copyDir(path.join(ROOT, 'public'), path.join(OUT_DIR, 'public'));
  if (fs.existsSync(path.join(ROOT, 'docs'))) {
    copyDir(path.join(ROOT, 'docs'), path.join(OUT_DIR, 'docs'));
  }

  // 3. Kompaktní složka data/ (bez obří pdf_cache a bez lokálního admin_config.json!)
  const outData = path.join(OUT_DIR, 'data');
  fs.mkdirSync(outData, { recursive: true });
  const dataFiles = [
    'idos_platnosti.json',
    'dszo_jr.json',
    'vlaky_sz.json',
    'ostatni_idos.json',
    'novinky_idos.json',
    'vlastni_odkazy.json',
    'vlastni_vyluky.json'
  ];
  for (const f of dataFiles) {
    const src = path.join(ROOT, 'data', f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(outData, f));
  }

  // 4. Vytvořit odlehčený komprimovaný pdf_index.json.gz (všech 5 359+ PDF a 46 376+ zastávek v ~1 MB!)
  const idxPath = path.join(ROOT, 'data', 'pdf_index.json');
  if (fs.existsSync(idxPath)) {
    const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    const slim = {};
    for (const [k, v] of Object.entries(idx)) {
      if (!v) continue;
      slim[k] = {
        kodLinky: v.kodLinky,
        zastavky: v.zastavky || [],
        hlavickaTrasa: v.hlavickaTrasa || '',
        platnostText: v.platnostText || '',
        platnostOd: v.platnostOd || '',
        platnostDo: v.platnostDo || '',
        pocetRadku: v.pocetRadku || 0,
        pocetSpoju: v.pocetSpoju || 0,
        schemaVersion: v.schemaVersion || 3
      };
    }
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(slim), 'utf8'), { level: 9 });
    fs.writeFileSync(path.join(outData, 'pdf_index.json.gz'), gz);
  }

  // Spočítat velikost výstupu
  let totalBytes = 0;
  let fileCount = 0;
  let maxFile = { name: '', bytes: 0 };
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const sz = fs.statSync(p).size;
        totalBytes += sz;
        fileCount++;
        if (sz > maxFile.bytes) maxFile = { name: path.relative(OUT_DIR, p), bytes: sz };
      }
    }
  };
  walk(OUT_DIR);

  console.log(`Hotovo: ${OUT_DIR}`);
  console.log(`Souborů: ${fileCount} | Celkem: ${(totalBytes / 1048576).toFixed(2)} MB | Největší soubor: ${maxFile.name} (${(maxFile.bytes / 1048576).toFixed(2)} MB)`);
}

main();
