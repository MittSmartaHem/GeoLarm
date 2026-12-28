# GeoLarm

*[Read this in English](README.en.md)*

En väckarklocka som går på **plats** i stället för tid. Ställ in din hållplats och hur långt innan (t.ex. 1 km) eller hur många minuter före ankomst (t.ex. 15 min) du vill bli väckt. Blir bussen sen sover du bara längre.

<p align="center">
  <img src="docs/bilder/sv-valj-plats.png" width="24%" alt="Välj plats: Malmö C på kartan med en cirkel som visar larmavståndet 1 km, ljust tema">
  <img src="docs/bilder/sv-tid.png" width="24%" alt="Tidsläge: väck mig 15 minuter före beräknad ankomst">
  <img src="docs/bilder/sv-pa-vag.png" width="24%" alt="På väg: 3,4 km kvar till Malmö C, larmar om 2,4 km">
  <img src="docs/bilder/sv-larm.png" width="24%" alt="Larmet går: Dags att gå av snart, med knappar för att stänga av eller snooza">
</p>
<p align="center"><sub>Välj plats, välj avstånd eller tid, sov lugnt och bli väckt i tid. Kartor: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-bidragsgivare.</sub></p>

- **Webb** (PWA): öppna sidan i mobilens webbläsare och välj ”Lägg till på startskärmen”.
- **Android**: installera `GeoLarm-X.Y.Z.apk` från [senaste versionen](../../releases/latest). Fungerar med släckt skärm.

Gratis, utan konto och utan spårning. Gjord av [Mitt Smarta Hem](https://mittsmartahem.nu).

## Funktioner

- Sök adress/hållplats (OpenStreetMap/Nominatim), tryck på kartan eller välj en sparad plats.
- **Avståndsläge**: larmar när du är inom valt avstånd (100 m – 10 km).
- **Tidsläge**: larmar X minuter före beräknad ankomst. Restiden räknas fram både från vägnätet (OSRM/OpenStreetMap) och från din faktiska genomsnittsfart de senaste minuterna. Den tidigare av de två används, och appen larmar alltid senast 300 m före platsen.
- **Snooze**: larmar igen när en del av sträckan som var kvar återstår (standard 50 %).
- **Inställningar**: standardläge, standardavstånd och standardtid.
- **Mina platser**: visas som ★ på kartan och som snabbval.
- **Dela från Google Maps** till GeoLarm (Android-appen, eller webbappen installerad på hemskärmen). Platsen sparas direkt.
- **Import från Google Takeout**: Sparade platser (GeoJSON) och sparade listor (CSV).
- **Valfritt larmljud** från telefonen (Android), spelas på larmvolymen.
- **Tips och hjälp** under Inställningar.
- **Ljust och mörkt tema** (Automatiskt följer telefonen), i en ren nordisk stil.
- **Export/import** av platser och inställningar som JSON. Inga konton, ingen server: allt sparas lokalt.
- Larm med ljud, vibration och notis. I Android-appen upprepas notisen tills du stänger av larmet.

## Begränsningar i webbversionen

Webbläsare stänger av GPS när skärmen släcks eller fliken hamnar i bakgrunden. Webbversionen håller därför skärmen tänd (Wake Lock) och måste vara öppen. Android-appen använder en förgrundstjänst och fungerar med släckt skärm.

## Språk

Svenska och engelska finns från början. Telefonens språk väljs automatiskt, och kan ändras under Inställningar › Språk.

Lägg till ett språk:
1. Kopiera `www/i18n/en.js` till t.ex. `www/i18n/de.js` och översätt texterna.
2. Ändra första raden till `GeoLarmI18n.register('de', { name: 'Deutsch', locale: 'de-DE' }, {`.
3. Lägg till `<script src="i18n/de.js"></script>` i `www/index.html` efter de andra språkfilerna.

Saknas en text i ett språk används den engelska.

## Versioner

Versionen står i `package.json`. När den ändras och pushas till `main` skapar GitHub Actions taggen `vX.Y.Z` och en release "GeoLarm X.Y.Z" med APK:n. Övriga pushar blir testbyggen (pre-release) med versionen `X.Y.Z-dev.N`. Ändringar i bara dokumentationen (`*.md` och `docs/`) bygger ingenting.

## Länkar för stöd och YouTube

Länkarna till Mitt Smarta Hem (hemsida, YouTube, Buy me a coffee) och reklamrutan på startsidan styrs i `www/config.js`. Tomma värden döljs, och `showPromo: false` tar bort rutan.

## Utveckling

```bash
npm install
npm run serve            # webbversionen på http://localhost:8080
npx cap sync android     # kopiera www/ till Android-projektet (kräver Node 24+)
npx cap open android     # öppna i Android Studio
```

Pull requests provbyggs av `.github/workflows/check.yml`. Varje push till `main` som ändrar mer än dokumentationen bygger och publicerar en APK (`android.yml`). Webbversionen publiceras på GitHub Pages genom att `pages.yml` körs manuellt.

### Signering

APK:er från `main` signeras med en release-nyckel som bara finns i repots hemligheter: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD` och `ANDROID_KEY_ALIAS`. Saknas de, till exempel i en fork, används en tillfällig debug-nyckel. En sådan APK går inte att installera ovanpå den officiella versionen utan att avinstallera den först.

De officiella versionerna har certifikatets SHA-256-fingeravtryck:

```
66:35:88:B7:E6:ED:C7:2D:F1:C6:85:30:F2:BC:76:B8:23:4B:A9:FD:58:7B:F1:6F:D8:3F:5F:F1:A1:C5:01:6E
```

## Tjänster som används

- Kartor: © OpenStreetMap-bidragsgivare
- Adressökning: Nominatim (OpenStreetMap)
- Restider: OSRM demo-server (`router.project-osrm.org`). För många användare bör en egen OSRM-server eller betaltjänst användas.

Bygger du en egen version för andra, läs tjänsternas villkor och byt gärna till egna servrar.

## Licens

Koden är licensierad under [GPL-3.0](LICENSE), med ett tillägg som tillåter Googles positionsbibliotek i Android-appen. **Namnet GeoLarm, loggorna och appikonerna ingår inte i licensen.** Sprider du en ändrad version behöver den ett eget namn, egna ikoner och ett eget app-id. Allt står i [NOTICE.md](NOTICE.md).

Bidrag är välkomna och lämnas under samma licens. Biblioteken som används har egna licenser, se [www/licenses.txt](www/licenses.txt).
