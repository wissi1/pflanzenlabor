# Pflanzenlabor

Klima-Messung mit dem Adafruit Feather nRF52840 Sense und die Labor-App für Android und PC.

```
pflanzenlabor/
├── firmware/PflanzenlaborKlima/PflanzenlaborKlima.ino   Programm für den Feather
└── app/                                                 Web-App (PWA), läuft in Chrome und Edge
```

## So funktioniert es

- Der Feather misst alle **10 Sekunden** Temperatur und Luftfeuchte mit dem eingebauten SHT-Sensor.
- Alle **5 Minuten** speichert er den Mittelwert. Im Speicher haben **14 Tage** Platz.
- Die App verbindet sich per **Bluetooth** (Web Bluetooth). Beim Verbinden holt sie nach, was ihr fehlt, und speichert alles im Browser.
- Handy und PC speichern je ihre eigene Kopie. Weil der Feather 14 Tage hält, reicht es, wenn sich jedes Gerät ab und zu verbindet.
- Ohne Verbindung zeigt die App die gespeicherten Kurven trotzdem an, auch offline.
- Die blaue und die rote LED bleiben aus (Schlafzimmer). Die gelbe Lade-LED lässt sich nicht abschalten: Klebeband drüber.

Wichtig: Der Feather vergisst seinen Verlauf, wenn er den Strom verliert. Was die App schon geholt hat, bleibt in der App.

## 1. Feather einrichten (einmalig, etwa 15 Minuten)

1. **Arduino IDE 2** installieren: <https://www.arduino.cc/en/software>
2. In der IDE **Einstellungen** öffnen und bei *Zusätzliche Boardverwalter-URLs* eintragen:
   `https://adafruit.github.io/arduino-board-index/package_adafruit_index.json`
3. **Boardverwalter** öffnen, nach `Adafruit nRF52` suchen, installieren.
4. Feather mit einem **Daten-USB-Kabel** anschliessen (manche Kabel laden nur).
5. Board wählen: *Adafruit nRF52 Boards → Adafruit Feather Bluefruit Sense*, dazu den Port.
6. `firmware/PflanzenlaborKlima/PflanzenlaborKlima.ino` öffnen und **Hochladen**.
   Eine zusätzliche Bibliothek braucht es nicht.
7. **Serieller Monitor** auf 115200 Baud: Alle 10 Sekunden erscheint eine Zeile wie `21.84 °C  52.3 %`.
   Steht dort `Sensor antwortet nicht`, melde dich mit der Ausgabe.

Klappt das Hochladen nicht: zweimal schnell die Reset-Taste drücken (der Feather wird dann als Laufwerk `FTHRSNSBOOT` sichtbar) und nochmals hochladen.

## 1b. Bauteile testen (Sensoren, Pumpen, Uhr)

Verkabelung: siehe Verkabelungsseite. Für den Test kommt vorübergehend `firmware/Bauteiltest/Bauteiltest.ino` auf den Feather
(gleiches Board, keine zusätzliche Bibliothek). Danach wieder `PflanzenlaborKlima` aufspielen.

1. Hochladen, Seriellen Monitor auf 115200 Baud und Zeilenende "Neue Zeile" stellen.
2. `scan`: Die Uhr muss als `0x68` erscheinen (meist auch `0x57`, ihr Speicher).
3. `werte`: Bodensensor einmal in der Luft, einmal bis zur Linie im Wasserglas. Beide mV-Werte notieren (Eichung).
4. Netzteil erst jetzt einstecken. Schlauch der Pumpe in ein Glas Wasser, das andere Ende in den Messbecher.
   `pumpe 1 10`: Menge ablesen, geteilt durch 10 = ml pro Sekunde. Enter stoppt sofort.
5. Leck- und Tanksensor mit einem nassen Finger oder im Wasserglas prüfen.
6. `zeit 2026-12-03 18:45:00` (aktuelle Zeit) stellt die Uhr.

Gemessene Werte und Stolpersteine: [`firmware/Bauteiltest/Messwerte.md`](firmware/Bauteiltest/Messwerte.md).

## 2. App starten

Web Bluetooth braucht **Chrome oder Edge** und eine sichere Adresse (`https://` oder `localhost`).

**Am PC (Mac oder Windows) zum Ausprobieren:**

```bash
cd pflanzenlabor/app && python3 -m http.server 8781
```

Dann in Chrome `http://localhost:8781` öffnen, auf **Verbinden** klicken und *Pflanzenlabor* wählen.
Am Mac muss Chrome in *Systemeinstellungen → Datenschutz & Sicherheit → Bluetooth* erlaubt sein.

**Auf dem Android-Handy** (und auch am PC) läuft die App über GitHub Pages:
<https://wissi1.github.io/pflanzenlabor/app/>
In Chrome öffnen, Menü **⋮ → App installieren**. Sie liegt danach wie eine normale App auf dem Startbildschirm, auf dem PC genauso (Symbol in der Adressleiste).

Ohne Feather lässt sich die Ansicht mit **Demo-Daten** ausprobieren.

## 3. Temperatur abgleichen

Der Sensor sitzt auf der Platine und wird vom Chip und vom Laden leicht mitgeheizt, oft 1–2 °C.
Ein normales Thermometer daneben legen, nach einer Stunde vergleichen und die Differenz in der App unter
**Einstellungen → Temperatur-Korrektur** eintragen.

Tipp: Den Feather nicht direkt unter die Pflanzenlampe legen, sondern seitlich auf Höhe der Pflanzen, im Schatten.

## Wie die App wachsen soll

Die Reiter **Pflanzen**, **Bewässerung** und **Kamera** sind schon angelegt. Als Nächstes kommen dazu:

1. Bodenfeuchte A0–A4, Lecksensor A5, Tanksensor D2 (gleicher Feather, gleiches Bluetooth-Protokoll, neue Werte)
2. Pumpentest und Giessregeln pro Pflanze aus der App einstellen
3. Lichtsensor für die Kontrolle, ob die Lampe brennt
4. Kamera

## Technisches

- Bluetooth-Protokoll: Kommentar oben in der `.ino`-Datei.
- App ohne Build-Schritt und ohne externe Bibliotheken: `index.html`, `js/*.js` (ES-Module), `sw.js` für den Offline-Betrieb.
  Nach Änderungen an der App in `sw.js` die `VERSION` erhöhen, sonst zeigt das Handy die alte Version.
- Daten im Browser: IndexedDB `pflanzenlabor`, Export als CSV (Semikolon, für Excel).
