# Messwerte aus dem Bauteiltest

Gemessen mit `Bauteiltest.ino` auf dem Feather nRF52840 Sense, Boardpaket `adafruit:nrf52` 1.7.0.
Spannungen in mV, Mittel aus 16 Messungen pro Wert (12 Bit, Bereich 0–3,6 V).

## 3.12.2026

### Bodenfeuchte (DFRobot SEN0308, 3,3 V)

| Sensor | Pin | Pflanze | Luft (trocken) | Wasser bis zur Linie |
|---|---|---|---:|---:|
| Boden 1 | A0 | Granatapfel | 2267 | 0 |
| Boden 2 | A1 | Ficus | – | – |
| Boden 3 | A2 | Portulacaria | – | – |
| Boden 4 | A3 | Kaffee | – | – |
| Boden 5 | A4 | Anzucht | – | – |

- Der Sensor hat **zwei schwarze Kabel**, beide sind GND (laut DFRobot-Wiki). Beide an GND anschliessen.
- Mit 3,3 V erreicht der Sensor im Wasserglas schon 0 mV. In sehr nasser Erde unterscheidet er darum
  «nass» und «klatschnass» nicht mehr. Für die Giessregeln später zusätzlich im Topf messen:
  einmal frisch gegossen, einmal kurz bevor die Pflanze Wasser braucht.
- Nach dem Herausnehmen bleibt der Wert tief, solange der Fühler nass ist. Erst trocken abwischen, dann messen.
- Offene Eingänge (Sensor nicht angeschlossen) zeigen zufällig 100–600 mV.

#### Giesstest im Kokostopf (Boden 1)

Trockene Kokosfaser in einem grösseren Topf, Sensor am Rand. Gegossen mit Pumpe 1 (0,78 ml/s),
der Schlauch nahe beim Sensor. «Luft → Wasser» rechnet so: (2267 − Wert) ÷ 2267.

| Zustand | Boden 1 | Luft → Wasser |
|---|---:|---:|
| trocken | 2152 | 5 % |
| 60 ml gepumpt | 2118 | 7 % |
| 160 ml | 2038 | 10 % |
| 160 ml, nach einigen Minuten Pause | 2023 | 11 % |
| 220 ml | 2020 | 11 % |
| 280 ml | 2000 | 12 % |
| 340 ml | 1989 | 12 % |
| 400 ml | 1975 | 13 % |
| danach von Hand kräftig gegossen | ≈ 1815 | 20 % |

- Der Sensor reagiert langsam und nur dort, wo er steckt: −177 mV für 400 ml, etwa 10–20 mV pro 60 ml.
  Der Wert ändert sich vor allem während des Pumpens. Ein Teil des Wassers kommt erst Minuten später beim Fühler an.
- Auch frisch gegossen zeigt er in Kokos nur etwa 20 %. Nutzbarer Bereich in diesem Topf:
  rund 1800 mV (frisch gegossen) bis 2150 mV (trocken).
- Für die Giessregeln: nie «pumpen, bis der Sensor nass meldet», sonst ist der Topf längst überwässert.
  Feste Mengen geben und frühestens nach einigen Stunden wieder messen.
- Die Schwelle «jetzt giessen» erst festlegen, wenn man über einige Tage verfolgt hat, wie der Topf austrocknet.
- Substrat rund um den Sensor leicht andrücken: Luftspalten an der Platte drücken den Wert nach oben.

### Lecksensor (A5, Plus an SCK)

| Zustand | mV |
|---|---:|
| trocken | 0 |
| nasser Finger über den Leiterbahnen | 500–650 |

Schwelle im Test: über 300 mV = nass. Passt.
Fehlt die Masse des Sensors, zeigt er trocken etwa 1200 mV und meldet dauernd «nass».

### Tanksensor (D2, Plus an TX)

Noch nicht angeschlossen. Prüfen, ob er im Wasser wirklich `1` meldet: Der Feather liest D2 digital
und erkennt «Ein» erst ab etwa 2,3 V. Bleibt er auch eingetaucht bei `0`, das Signal auf einen analogen
Pin legen (frei: A7, Pin «AREF»).

### Pumpen (Gravity-Schlauchpumpe, 5 V vom Netzteil)

| Pumpe | Pin | Ergebnis | ml pro Sekunde |
|---|---|---|---:|
| 1 | D5 | läuft, 3,3-V-Signal reicht | 0,78 |
| 2 | D6 | – | – |
| 3 | D9 | – | – |
| 4 | D10 | – | – |

- Pumpe 1: 7,8 ml in 10 s mit gefüllten Schläuchen, also 0,78 ml/s (etwa 47 ml/min).
  Für 40 ml (Granatapfel) braucht sie rund 51 s, das liegt unter der Grenze von 60 s pro Lauf.
  Kontrolle: 12,8 s (10 ml ÷ 0,78, Stopp per Enter) ergaben genau 10,0 ml. Laufzeit = ml ÷ 0,78.
  Im fertigen Aufbau (Förderhöhe, Schlauchlänge, Tropfer) nochmals prüfen.
- Ohne Impulse stehen die Pumpen still, auch mit eingestecktem Netzteil.
- Solange der Feather am PC hängt: 5 V vom Netzteil nur an die Pumpen, nicht an den USB-Pin des Feathers.
  GND von Netzteil und Feather verbinden.
- `pumpe 1 10` meldet etwa 10,5 s, weil die halbe Sekunde Stopp-Signal mitgezählt wird. Für ml/s durch 10 teilen.

### Uhr (DS3231, 3,3 V)

- `scan`: `0x68` (Uhr) und `0x57` (Speicher AT24C32) gefunden.
- Beim ersten Lesen ungültig (2000-01-01). Auf die PC-Zeit gestellt, läuft sekundengenau.
- Am Abend wieder «ungültig» (Statusbit «Oszillator war gestoppt»), obwohl die Zeit noch sekundengenau stimmte.
  Das kommt vor, wenn das Modul kurz ohne Strom war und keine volle Knopfzelle drin ist. Knopfzelle prüfen.
