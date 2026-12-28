# GeoLarm

*[Läs på svenska](README.md)*

An alarm clock that goes off by **place** instead of time. Choose your stop and how far ahead (say 1 km) or how many minutes before arrival (say 15) you want to be woken. If the bus is late, you simply sleep longer.

<p align="center">
  <img src="docs/bilder/en-place.png" width="24%" alt="Choose a place: Malmö C on the map with a circle showing the 1 km alarm distance">
  <img src="docs/bilder/en-time.png" width="24%" alt="Time mode: wake me 15 minutes before estimated arrival">
  <img src="docs/bilder/en-on-the-way.png" width="24%" alt="On the way: 5.5 km to Malmö C, alarm in 4.5 km">
  <img src="docs/bilder/en-alarm.png" width="24%" alt="The alarm: Time to get off soon, with buttons to turn off or snooze">
</p>
<p align="center"><sub>Choose a place, pick a distance or a time, sleep, and wake up before your stop. Maps: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors.</sub></p>

- **Web** (PWA): open the page in your phone's browser and choose "Add to Home Screen". The screen has to stay on.
- **Android**: install `GeoLarm-X.Y.Z.apk` from the [latest release](../../releases/latest). Works with the screen off.

Free, with no account and no tracking. Places and settings are stored on your device. The app is available in Swedish and English. Made by [Mitt Smarta Hem](https://mittsmartahem.nu).

## Development

```bash
npm install
npm run serve            # web version at http://localhost:8080
npx cap sync android     # copy www/ to the Android project (requires Node 24+)
npx cap open android     # open in Android Studio
```

To add a language, copy `www/i18n/en.js`, translate the texts, change the language code on the first line and add the file to `www/index.html`.

Without the signing secrets, for example in a fork, GitHub Actions signs the APK with a temporary debug key. Such an APK cannot be installed over the official version.

## Services

Maps and address search use OpenStreetMap and Nominatim (© OpenStreetMap contributors). Travel times come from the OSRM demo server. If you build your own version for others, read the services' terms and consider running your own servers.

## License

The code is licensed under [GPL-3.0](LICENSE), with an additional permission for Google's location library in the Android app. **The GeoLarm name, the logos and the app icons are not covered by the license.** A modified version that you distribute needs its own name, icons and application ID. See [NOTICE.md](NOTICE.md).

Contributions are welcome under the same license. Third-party components keep their own licenses, see [www/licenses.txt](www/licenses.txt).
