/* GeoLarm språkstöd.
 * Lägg till ett nytt språk: kopiera en.js till t.ex. de.js, översätt texterna,
 * byt koden i GeoLarmI18n.register('de', ...) och lägg till <script src="i18n/de.js"> i index.html.
 * Nycklar som slutar på _html får innehålla enkel HTML (<strong>, <a>, <code> …).
 * {namn} i en text byts ut mot ett värde från koden.
 */
(function () {
  const langs = {};
  window.GeoLarmI18n = {
    langs,
    /** code: 'sv', meta: { name: 'Svenska', locale: 'sv-SE' }, dict: { nyckel: 'text' } */
    register(code, meta, dict) { langs[code] = { code, ...meta, dict }; },
  };
})();
