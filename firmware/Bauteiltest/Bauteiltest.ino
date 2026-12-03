/*
  Pflanzenlabor – Bauteiltest für den Adafruit Feather nRF52840 Sense
  ---------------------------------------------------------------------
  Zum Prüfen und Eichen von Bodensensoren, Pumpen, Leck- und Tanksensor
  und der Uhr DS3231, Bauteil für Bauteil. Bedienung über den Seriellen
  Monitor (115200 Baud, Zeilenende "Neue Zeile").

  Befehle:
    hilfe                          diese Liste
    werte                          alle Sensoren einmal anzeigen
    dauer                          Werte jede Sekunde anzeigen, nochmals "dauer" = aus
    pumpe 1 10                     Pumpe 1 zehn Sekunden vorwärts (höchstens 30 s)
    pumpe 1 5 rueck                Pumpe 1 fünf Sekunden rückwärts (Schlauch leeren)
    zeit                           Uhrzeit der DS3231 anzeigen
    zeit 2026-12-03 18:45:00       Uhr stellen
    scan                           alle Geräte am I2C-Bus auflisten

  Eine laufende Pumpe stoppt sofort, wenn du irgendetwas schickst (Enter genügt).
  Keine Bluetooth-Funktion: Nach dem Test kommt wieder die Labor-Firmware drauf.

  Anschlüsse (siehe Verkabelungsseite):
    Bodensensoren 1–5   A0–A4 (3,3 V)
    Lecksensor          Signal A5, Plus an SCK (nur beim Messen an)
    Tanksensor          Signal D2, Plus an TX  (nur beim Messen an)
    Pumpen 1–4          Signal D5, D6, D9, D10 (5 V vom Netzteil)
    Uhr DS3231          SDA, SCL (3,3 V)
*/

#include <Wire.h>

const uint8_t PUMPE[4]   = {5, 6, 9, 10};
const char*   PFLANZE[5] = {"Granatapfel", "Ficus", "Portulacaria", "Kaffee", "Anzucht"};
const uint8_t BODEN[5]   = {A0, A1, A2, A3, A4};
const uint8_t LECK_S     = A5;
const uint8_t LECK_PLUS  = PIN_SPI_SCK;      // Pin "SCK"
const uint8_t TANK_S     = 2;                // Pin "D2"
const uint8_t TANK_PLUS  = PIN_SERIAL1_TX;   // Pin "TX"
const uint8_t RTC_ADR    = 0x68;

const uint16_t PULS_VOR   = 500;    // µs: volle Kraft vorwärts
const uint16_t PULS_STOPP = 1500;   // µs: Stillstand
const uint16_t PULS_RUECK = 2500;   // µs: volle Kraft rückwärts

bool     dauer = false;
uint32_t letzteAusgabe = 0;
char     zeile[64];
uint8_t  zeilenLaenge = 0;

// ---------------------------------------------------------------------
uint16_t mV(int roh) { return (uint32_t)roh * 3600 / 4095; }   // 12 Bit, Bereich 0–3,6 V

uint16_t analogMittel(uint8_t pin) {
  uint32_t s = 0;
  for (int i = 0; i < 16; i++) s += analogRead(pin);
  return mV(s / 16);
}

// Wassersensoren bekommen nur kurz Strom, damit sie nicht korrodieren.
uint16_t leckLesen() {
  digitalWrite(LECK_PLUS, HIGH);
  delay(30);
  uint16_t v = analogMittel(LECK_S);
  digitalWrite(LECK_PLUS, LOW);
  return v;
}

int tankLesen() {
  digitalWrite(TANK_PLUS, HIGH);
  delay(30);
  int v = digitalRead(TANK_S);
  digitalWrite(TANK_PLUS, LOW);
  return v;
}

// ---------------------------------------------------------------------
// Uhr DS3231, direkt über I2C (keine Bibliothek nötig)
uint8_t bcd2dez(uint8_t b) { return (b >> 4) * 10 + (b & 0x0F); }
uint8_t dez2bcd(uint8_t d) { return ((d / 10) << 4) | (d % 10); }

bool uhrLesen(int& j, int& mo, int& t, int& h, int& mi, int& s, bool& gueltig) {
  Wire.beginTransmission(RTC_ADR);
  Wire.write(0x00);
  if (Wire.endTransmission() != 0) return false;
  if (Wire.requestFrom(RTC_ADR, (uint8_t)7) != 7) return false;
  uint8_t r[7];
  for (int i = 0; i < 7; i++) r[i] = Wire.read();
  s = bcd2dez(r[0] & 0x7F); mi = bcd2dez(r[1]); h = bcd2dez(r[2] & 0x3F);
  t = bcd2dez(r[4]); mo = bcd2dez(r[5] & 0x1F); j = 2000 + bcd2dez(r[6]);
  // Statusregister: Bit 7 = Oszillator war gestoppt (Zeit ungültig)
  Wire.beginTransmission(RTC_ADR); Wire.write(0x0F); Wire.endTransmission();
  Wire.requestFrom(RTC_ADR, (uint8_t)1);
  gueltig = !(Wire.read() & 0x80);
  return true;
}

bool uhrStellen(int j, int mo, int t, int h, int mi, int s) {
  Wire.beginTransmission(RTC_ADR);
  Wire.write(0x00);
  Wire.write(dez2bcd(s)); Wire.write(dez2bcd(mi)); Wire.write(dez2bcd(h));
  Wire.write(1);                                   // Wochentag, wird nicht gebraucht
  Wire.write(dez2bcd(t)); Wire.write(dez2bcd(mo)); Wire.write(dez2bcd(j - 2000));
  if (Wire.endTransmission() != 0) return false;
  Wire.beginTransmission(RTC_ADR);                 // Status löschen: Zeit gilt wieder
  Wire.write(0x0F); Wire.write(0x00);
  return Wire.endTransmission() == 0;
}

void uhrZeigen() {
  int j, mo, t, h, mi, s; bool ok;
  if (!uhrLesen(j, mo, t, h, mi, s, ok)) { Serial.println("Uhr:      antwortet nicht (SDA/SCL/VCC prüfen)"); return; }
  Serial.printf("Uhr:      %04d-%02d-%02d %02d:%02d:%02d%s\n", j, mo, t, h, mi, s,
                ok ? "" : "  (ungültig: Uhr stellen, Knopfzelle prüfen)");
}

// ---------------------------------------------------------------------
void werteZeigen() {
  Serial.println("---------------------------------------------");
  for (int i = 0; i < 5; i++) {
    Serial.printf("Boden %d (A%d, %s): %4u mV\n", i + 1, i, PFLANZE[i], analogMittel(BODEN[i]));
  }
  uint16_t l = leckLesen();
  Serial.printf("Leck (A5):  %4u mV  %s\n", l, l > 300 ? "-> NASS" : "-> trocken");
  int tk = tankLesen();
  Serial.printf("Tank (D2):  %d       %s\n", tk, tk ? "-> Wasser da" : "-> kein Wasser");
  uhrZeigen();
}

void scan() {
  Serial.println("I2C-Geräte:");
  int n = 0;
  for (uint8_t a = 1; a < 127; a++) {
    Wire.beginTransmission(a);
    if (Wire.endTransmission() == 0) {
      const char* name = a == 0x68 ? "Uhr DS3231" : a == 0x57 ? "Speicher AT24C32 (auf dem Uhrmodul)" :
                         a == 0x44 ? "Klimasensor SHT (Feather)" : a == 0x77 ? "Luftdruck BMP280 (Feather)" :
                         a == 0x39 ? "Licht/Gesten APDS9960 (Feather)" : a == 0x6A ? "Beschleunigung LSM6DS (Feather)" :
                         a == 0x1C ? "Magnetfeld LIS3MDL (Feather)" : "unbekannt";
      Serial.printf("  0x%02X  %s\n", a, name);
      n++;
    }
  }
  if (n == 0) Serial.println("  keine gefunden");
}

// ---------------------------------------------------------------------
// Die Gravity-Pumpe wird wie ein Servo gesteuert: alle 20 ms ein Impuls.
void impuls(uint8_t pin, uint16_t us) {
  digitalWrite(pin, HIGH);
  delayMicroseconds(us);
  digitalWrite(pin, LOW);
  delayMicroseconds(20000 - us);
}

void pumpen(int nr, int sek, bool rueck) {
  if (nr < 1 || nr > 4) { Serial.println("Pumpe 1 bis 4"); return; }
  if (sek < 1) sek = 1;
  if (sek > 30) { sek = 30; Serial.println("Höchstens 30 Sekunden."); }
  uint8_t pin = PUMPE[nr - 1];
  Serial.printf("Pumpe %d läuft %s, %d s ... (Enter = Stopp)\n", nr, rueck ? "rückwärts" : "vorwärts", sek);
  while (Serial.available()) Serial.read();

  uint32_t start = millis();
  bool abgebrochen = false;
  while (millis() - start < (uint32_t)sek * 1000) {
    impuls(pin, rueck ? PULS_RUECK : PULS_VOR);
    if (Serial.available()) { abgebrochen = true; break; }
  }
  for (int i = 0; i < 25; i++) impuls(pin, PULS_STOPP);   // eine halbe Sekunde Stopp-Signal
  digitalWrite(pin, LOW);
  while (Serial.available()) Serial.read();
  uint32_t ms = millis() - start;
  Serial.printf("Pumpe %d gestoppt nach %lu.%lu s%s.\n", nr, (unsigned long)(ms / 1000),
                (unsigned long)(ms % 1000 / 100), abgebrochen ? " (abgebrochen)" : "");
  Serial.println("Menge im Messbecher ablesen: ml / Sekunden = ml pro Sekunde.");
}

// ---------------------------------------------------------------------
void hilfe() {
  Serial.println();
  Serial.println("Pflanzenlabor Bauteiltest");
  Serial.println("  werte                      alle Sensoren anzeigen");
  Serial.println("  dauer                      jede Sekunde anzeigen (an/aus)");
  Serial.println("  pumpe 1 10                 Pumpe 1 zehn Sekunden vorwärts");
  Serial.println("  pumpe 1 5 rueck            Pumpe 1 fünf Sekunden rückwärts");
  Serial.println("  zeit                       Uhr anzeigen");
  Serial.println("  zeit 2026-12-03 18:45:00   Uhr stellen");
  Serial.println("  scan                       I2C-Geräte suchen");
  Serial.println("Nicht angeschlossene Sensoren zeigen zufällige Werte.");
  Serial.println();
}

void befehl(char* z) {
  for (char* p = z; *p; p++) *p = tolower(*p);
  int nr, j, mo, t, h, mi, s;
  int sek;
  char extra[12] = "";
  if (!strcmp(z, "hilfe") || !strcmp(z, "?")) hilfe();
  else if (!strcmp(z, "werte")) werteZeigen();
  else if (!strcmp(z, "dauer")) { dauer = !dauer; Serial.println(dauer ? "Dauerausgabe an" : "Dauerausgabe aus"); }
  else if (!strcmp(z, "scan")) scan();
  else if (!strcmp(z, "zeit")) uhrZeigen();
  else if (sscanf(z, "zeit %d-%d-%d %d:%d:%d", &j, &mo, &t, &h, &mi, &s) == 6) {
    Serial.println(uhrStellen(j, mo, t, h, mi, s) ? "Uhr gestellt." : "Uhr antwortet nicht.");
    uhrZeigen();
  }
  else if (sscanf(z, "pumpe %d %d %11s", &nr, &sek, extra) >= 2) pumpen(nr, sek, !strcmp(extra, "rueck"));
  else if (*z) { Serial.print("Unbekannt: "); Serial.println(z); hilfe(); }
}

void setup() {
  pinMode(LED_RED, OUTPUT);
  digitalWrite(LED_RED, LOW);
  for (uint8_t p : PUMPE) { pinMode(p, OUTPUT); digitalWrite(p, LOW); }   // kein Impuls = Pumpe steht
  pinMode(LECK_PLUS, OUTPUT); digitalWrite(LECK_PLUS, LOW);
  pinMode(TANK_PLUS, OUTPUT); digitalWrite(TANK_PLUS, LOW);
  pinMode(TANK_S, INPUT_PULLDOWN);
  analogReadResolution(12);
  Wire.begin();

  Serial.begin(115200);
  while (!Serial && millis() < 5000) delay(10);
  hilfe();
}

void loop() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n' || c == '\r') {
      zeile[zeilenLaenge] = 0;
      befehl(zeile);
      zeilenLaenge = 0;
    } else if (zeilenLaenge < sizeof(zeile) - 1) {
      zeile[zeilenLaenge++] = c;
    }
  }
  if (dauer && millis() - letzteAusgabe >= 1000) {
    letzteAusgabe = millis();
    werteZeigen();
  }
  delay(5);
}
