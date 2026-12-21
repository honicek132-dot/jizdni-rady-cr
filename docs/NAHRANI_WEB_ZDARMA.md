# 🚀 Jak spustit tento web ZDARMA 24/7 na internetu (Render.com)

Celý web (Jízdní řády, Infotabule, Živá GPS mapa 5 300+ vozidel, Živé výluky, Vývěska A4 i Admin za PINem) je už připravený ve složce `deploy_cloud/` — má jen cca **13 MB** a poběží zdarma 24/7 i když je váš počítač vypnutý (bez platební karty).

## Krok 1: Nahrát na GitHub (zdarma)
1. Otevřete [github.com](https://github.com) a přihlaste se (nebo vytvořte účet zdarma).
2. Klikněte vpravo nahoře na **+** → **New repository**.
3. Pojmenujte ho např. `jizdni-rady-cr`, nechte **Public** (nebo Private) a klikněte **Create repository**.
4. Klikněte na odkaz **uploading an existing file**.
5. Otevřete u sebe složku `deploy_cloud/` a **přetáhněte celý její obsah** (složky `src`, `public`, `docs`, `data` a soubory `package.json`, `render.yaml`, `.gitignore`) do okna prohlížeče a klikněte **Commit changes**.

## Krok 2: Spustit zdarma na Render.com
1. Otevřete [render.com](https://render.com) a klikněte **Get Started for Free** → přihlaste se přes **GitHub**.
2. Klikněte **New +** → **Blueprint** (nebo **Web Service**) a vyberte svůj repozitář `jizdni-rady-cr`.
3. Render automaticky načte nastavení z `render.yaml` (`Free` tarif, region Frankfurt, `npm run start:cloud`).
4. V sekci **Environment Variables** zadejte hodnotu pro `ADMIN_PIN` (váš tajný administrátorský PIN).
5. Klikněte **Apply / Create Web Service**.

## Krok 3: Hotovo! 🎉
Za cca 1–2 minuty dostanete vlastní veřejnou HTTPS adresu, např.:
`https://jizdni-rady-cr.onrender.com`

Tu můžete poslat komukoli na mobil nebo si ji přidat na plochu telefonu jako aplikaci (PWA).

> **Tip pro aktualizaci:** Kdykoli něco vylepšíte na svém PC, spusťte příkaz `npm run build:cloud`, čímž se znovu vygeneruje čerstvá složka `deploy_cloud/`.
