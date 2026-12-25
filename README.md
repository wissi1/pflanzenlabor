# Pflanzenlabor

Klima, Bodenfeuchte und Bewässerung mit dem Adafruit Feather nRF52840 Sense und die Labor-App für Android und PC.

```
pflanzenlabor/
├── firmware/Pflanzenlabor/Pflanzenlabor.ino             Programm für den Feather: Klima, Sensoren, Pumpen, Livebetrieb
├── firmware/Bauteiltest/Bauteiltest.ino                 Testprogramm für den Seriellen Monitor
├── firmware/PflanzenlaborKlima/PflanzenlaborKlima.ino   altes Programm, nur Klima (Reserve)
└── app/                                                 Web-App (PWA), läuft in Chrome und Edge
```

## So funktioniert es

- Der Feather misst alle **10 Sekunden** Temperatur und Luftfeuchte mit dem eingebauten SHT-Sensor.
- Alle **5 Minuten** speichert er den Mittelwert. Im Speicher haben **14 Tage** Platz.
- Die App verbindet sich per **Bluetooth** (Web Bluetooth). Beim Verbinden holt sie nach, was ihr fehlt, und speichert alles im Browser.
- Die **Bodenfeuchte** speichert die App bei jedem Verbinden und danach alle 5 Minuten, solange sie verbunden ist.
  Der Feather selbst merkt sie sich nicht: Ohne Verbindung entsteht eine Lücke. Kurven und CSV auf der Seite *Bewässerung*.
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
6. `firmware/Pflanzenlabor/Pflanzenlabor.ino` öffnen und **Hochladen**.
   Eine zusätzliche Bibliothek braucht es nicht.
7. **Serieller Monitor** auf 115200 Baud, Zeilenende "Neue Zeile". Beim Start erscheint
   `Pflanzenlabor 2.0, Klimasensor: SHT3x, Uhr: ok, Pumpen-PWM: ok`, danach alle 10 Sekunden eine Zeile wie
   `2026-12-03 19:40:10  21.84 °C 52.3 %  Boden 48% – – – –  Leck ok  Tank –  Live aus`.
   `hilfe` zeigt die Befehle (dieselben, die die App schickt).

Klappt das Hochladen nicht: zweimal schnell die Reset-Taste drücken (der Feather wird dann als Laufwerk `FTHRSNSBOOT` sichtbar) und nochmals hochladen.

## 1b. Bauteile testen (Sensoren, Pumpen, Uhr)

Verkabelung: siehe Verkabelungsseite. Für den Test kommt vorübergehend `firmware/Bauteiltest/Bauteiltest.ino` auf den Feather
(gleiches Board, keine zusätzliche Bibliothek). Danach wieder `Pflanzenlabor` aufspielen.
Dieselben Tests gehen inzwischen auch ohne Kabel in der App auf der Seite **Bauteile**.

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

## 3. Bauteile prüfen und Livebetrieb einschalten

Reihenfolge beim ersten Mal, alles in der App:

1. **Bauteile**: Die Liste zeigt, was der Feather sieht. Mit dem Schalter pro Zeile einträgst du, welcher
   Bodensensor, welche Pumpe und ob Leck- und Tanksensor angeschlossen sind. Ein eingeschalteter Bodensensor
   ohne Stecker meldet «kein Signal».
2. **Pumpe testen**: 10 Sekunden in den Messbecher pumpen, Menge eintragen, *Als Pumpleistung speichern*.
   Ohne gemessene Leistung giesst der Feather mit dieser Pumpe nicht.
3. **Bodensensor im Topf eichen**: einmal trocken (kurz bevor die Pflanze Wasser braucht), einmal eine Stunde
   nach kräftigem Giessen. Nicht in Luft und Wasser: So geeicht zeigt der Sensor auch in frisch gegossener
   Erde nur etwa 20 % (Giesstest in `Messwerte.md`). Die Werte lassen sich auch direkt in mV eintragen.
4. **Bewässerung**: Pro Topf *Einstellen*: giessen unter (Schwelle) und bis (Ziel) in %, Schluck in ml,
   Einwirkzeit in Minuten, Höchstmenge pro Tag, Automatik ein.
   *Ein Schluck* gibt einmal die Schluckmenge, *Bis zum Ziel giessen* startet sofort einen Giessgang.
5. **Livebetrieb** einschalten. Ab dann giesst der Feather selbständig, auch ohne App.

Ein **Giessgang** läuft so: einen Schluck pumpen, einwirken lassen, nachmessen und wiederholen, bis das Ziel
erreicht ist oder die Tagesmenge aufgebraucht. Der Sensor reagiert langsam und nur dort, wo er steckt; deshalb
gibt es Schlucke mit Einwirkzeit statt «pumpen, bis der Sensor nass meldet».

Voreinstellung für Topf 1 (Kokostopf aus dem Giesstest): trocken 2150 mV, frisch gegossen 1800 mV,
giessen unter 30 % bis 80 %, Schluck 40 ml (51 s bei 0,78 ml/s), 20 Minuten einwirken, höchstens 300 ml pro Tag.
Für einen anderen Topf: Schluck etwa 5 % des Topfvolumens, Tagesmenge etwa ein Viertel davon.

Was der Feather im Livebetrieb beachtet:

- nur im Giessfenster (Standard 10 bis 17 Uhr, Schweizer Zeit mit Sommerzeit), nie zwei Pumpen gleichzeitig.
  Ein Giessgang, den du von Hand startest, läuft auch ausserhalb des Fensters.
- erst wenn drei Messungen in Folge unter der Schwelle liegen
- höchstens 60 Sekunden am Stück, höchstens die Tagesmenge pro Topf
- nach *Stopp* startet die Automatik eine Stunde lang keinen neuen Giessgang
- Lecksensor nass: Pumpe stoppt, Livebetrieb bleibt gesperrt, bis du in der App freigibst
- Tanksensor eingeschaltet und Tank leer: es wird nicht gegossen
- steigt die Feuchte nach drei Schlucken gar nicht, oder heben zwei Giessgänge in Folge sie um weniger als
  5 Prozentpunkte, schaltet er die Automatik für diesen Topf aus (Schlauch nicht im Topf, Sensor nicht in der Erde)
- hängt das Programm, startet ein Watchdog den Feather nach 8 Sekunden neu, die Pumpe steht dann

Einstellungen und Giessprotokoll liegen im Flash des Feathers und überleben einen Stromausfall.
Die Uhrzeit kommt von der DS3231. Die App stellt sie beim Verbinden, wenn sie mehr als 3 Sekunden abweicht.

Ohne Feather lässt sich alles mit **Ohne Feather ausprobieren** (Simulation) durchspielen.

## 4. Temperatur abgleichen

Der Sensor sitzt auf der Platine und wird vom Chip und vom Laden leicht mitgeheizt, oft 1–2 °C.
Ein normales Thermometer daneben legen, nach einer Stunde vergleichen und die Differenz in der App unter
**Einstellungen → Temperatur-Korrektur** eintragen.

Tipp: Den Feather nicht direkt unter die Pflanzenlampe legen, sondern seitlich auf Höhe der Pflanzen, im Schatten.

## Wie die App wachsen soll

1. Bodenfeuchte auch im Feather speichern, damit ohne Verbindung keine Lücken entstehen
2. Verlauf im Flash des Feathers, damit er einen Stromausfall übersteht
3. Lichtsensor für die Kontrolle, ob die Lampe brennt
4. Pflanzenkarten und Kamera

## Technisches

- Bluetooth-Protokoll: Kommentar oben in `firmware/Pflanzenlabor/Pflanzenlabor.ino`. Klima binär wie bisher,
  Sensoren und Pumpen als Textbefehle mit JSON-Antworten (`status`, `cfg`, `pumpe 1 10`, `live 1`, …).
- Die Firmware wurde ohne Feather geprüft: Syntax mit clang, Abläufe in einer Simulation auf dem PC
  (Pumpentest, Eichung, Livebetrieb, Leck, Neustart). Am echten Feather noch zu bestätigen:
  Übersetzen in der Arduino-IDE, Pumpen-Impulse aus der PWM-Hardware, Erkennung «kein Signal» bei Bodensensoren.
- App ohne Build-Schritt und ohne externe Bibliotheken: `index.html`, `js/*.js` (ES-Module), `sw.js` für den Offline-Betrieb.
  Nach Änderungen an der App in `sw.js` die `VERSION` erhöhen, sonst zeigt das Handy die alte Version.
- Daten im Browser: IndexedDB `pflanzenlabor`, Export als CSV (Semikolon, für Excel).
