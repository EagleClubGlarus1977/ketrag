# KETRAG

Weblösung, mit der registrierte Teilnehmerinnen und Teilnehmer an ihrer aktuellen Position eine Einschränkung (z. B. ein Hindernis) dokumentieren können.

## Ziel

- **Karte als Basis:** Eine Karte mit Strassen und Wegen bildet die Grundlage.
- **Aktuelle Position:** Die eigene Position ist auf der Karte sichtbar und nachvollziehbar.
- **Einschränkungen erfassen:** An der aktuellen Position kann eine Einschränkung (Hindernis o. Ä.) mit Bild und weiteren Angaben dokumentiert werden.
- **Registrierte Teilnehmende:** Nur angemeldete Benutzer können Einträge erfassen.

## Was die App heute kann (MVP)

- **Registrieren und Anmelden** mit E-Mail und Passwort. Die erste registrierte Person ist Administrator.
- **Karte** mit OpenStreetMap, swisstopo-Landeskarte, Luftbild und Wanderwegen (umschaltbar oben rechts).
- **Eigene Position** live auf der Karte (blauer Punkt mit Genauigkeitskreis). Der Knopf ◎ zentriert die Karte wieder auf die Position.
- **Spur:** Mit dem Schalter «Spur» wird der zurückgelegte Weg aufgezeichnet und als blaue Linie gezeigt (letzte 24 Stunden). Ohne Netz werden die Punkte auf dem Handy zwischengespeichert und später hochgeladen. Die Spur sieht nur die Person selbst und kann im Menü gelöscht werden.
- **Hindernis melden:** Knopf «Hindernis melden» → Art wählen, Beschreibung, Foto (Handykamera). Die Meldung wird an der aktuellen GPS-Position gespeichert. Fotos werden vor dem Hochladen verkleinert.
- **Meldungen auf der Karte:** Orange Marker mit Foto, Beschreibung, Person und Zeit. Wer gemeldet hat (oder ein Admin) kann eine Meldung als «erledigt» markieren oder löschen. Erledigte lassen sich im Menü ausblenden.

## Technik

- Server: Node.js (Express), Datenbank SQLite (eine Datei), Fotos im Ordner `data/uploads`.
- Oberfläche: eine einfache Webseite mit [Leaflet](https://leafletjs.com/), fürs Handy optimiert. Kann auf dem Handy als App zum Startbildschirm hinzugefügt werden.
- Alle Daten liegen im Ordner `data/` (bzw. in `DATA_DIR`). Für ein Backup genügt es, diesen Ordner zu kopieren.

## Lokal starten

```bash
npm install
npm start
# → http://localhost:3000
```

Tests: `npm test`

Hinweis: Handys geben die Position nur über **HTTPS** frei. Für echte Tests unterwegs muss die App also auf einem Server mit HTTPS laufen.

## Einstellungen (Umgebungsvariablen)

| Variable | Bedeutung | Standard |
| --- | --- | --- |
| `PORT` | Port des Servers | `3000` |
| `DATA_DIR` | Ordner für Datenbank und Fotos | `./data` |
| `INVITE_CODE` | Wenn gesetzt, braucht man diesen Code zum Registrieren | leer (offen) |
| `COOKIE_SECURE` | `1` setzen, wenn die App über HTTPS läuft | leer |

## Betrieb (Hosting)

Die App braucht einen kleinen Server mit dauerhaftem Speicher (für Datenbank und Fotos). Ein `Dockerfile` liegt bei. Passende, günstige Varianten sind z. B. ein kleiner VPS (Infomaniak, Hetzner, ca. 4–6 CHF/Monat) oder Fly.io / Railway mit einem Volume für `/data`.

```bash
docker build -t ketrag .
docker run -p 3000:3000 -v ketrag-data:/data -e INVITE_CODE=geheim -e COOKIE_SECURE=1 ketrag
```

Davor gehört ein HTTPS-Proxy (z. B. Caddy), damit Handys die Position freigeben.
