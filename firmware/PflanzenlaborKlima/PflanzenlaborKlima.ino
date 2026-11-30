/*
  Pflanzenlabor – Klima-Logger für den Adafruit Feather nRF52840 Sense
  ---------------------------------------------------------------------
  Misst Temperatur und Luftfeuchte mit dem eingebauten SHT-Sensor,
  speichert alle 5 Minuten einen Mittelwert (14 Tage im Speicher)
  und gibt Live-Werte und Verlauf per Bluetooth LE an die Labor-App.

  Board:      "Adafruit Feather Bluefruit Sense" (Boardpaket "Adafruit nRF52")
  Bibliothek: keine zusätzliche nötig (nur Wire und Bluefruit aus dem Boardpaket)

  Bluetooth-Protokoll (Version 1), alle Zahlen little-endian:
    Service  7e1a0001-8c3b-4f0e-9a2d-6b8c1f00a1b2
    live     ...0002  read/notify, 12 Bytes, alle 10 s:
               int16 temp*100, uint16 feuchte*100, uint32 laufzeit_s, uint32 naechsteSeq
    ctrl     ...0003  write:
               [0x00]                    -> nur Kopfpaket senden
               [0x01, uint32 abSeq]      -> Verlauf ab Seq senden
    data     ...0004  notify, Antworten auf ctrl:
               Kopf   [0x01, ver, uint16 intervall_s, uint32 bootId, uint32 laufzeit_s,
                       uint32 ersteSeq, uint32 naechsteSeq]                       (20 Bytes)
               Werte  [0x02, anzahl, uint32 startSeq, anzahl x (int16 temp, uint16 feuchte)]
               Ende   [0x03, 0, uint32 naechsteSeq]
  Messwert Nummer k (Seq) gehört zur Laufzeit (k+1) * intervall_s.
  Ungültige Werte: temp = -32768, feuchte = 65535.
*/

#include <bluefruit.h>
#include <Wire.h>

// ---------- Einstellungen ----------
const uint16_t INTERVALL_S   = 300;   // ein gespeicherter Wert alle 5 Minuten
const uint16_t MESSEN_ALLE_S = 10;    // so oft wird gemessen und live gesendet
const uint16_t SPEICHER      = 4032;  // 14 Tage x 288 Werte pro Tag = 16 KB RAM
const char*    GERAETENAME   = "Pflanzenlabor";

// ---------- UUIDs (Bytes rückwärts, wie Bluefruit sie will) ----------
const uint8_t UUID_SVC[16]  = {0xB2,0xA1,0x00,0x1F,0x8C,0x6B,0x2D,0x9A,0x0E,0x4F,0x3B,0x8C,0x01,0x00,0x1A,0x7E};
const uint8_t UUID_LIVE[16] = {0xB2,0xA1,0x00,0x1F,0x8C,0x6B,0x2D,0x9A,0x0E,0x4F,0x3B,0x8C,0x02,0x00,0x1A,0x7E};
const uint8_t UUID_CTRL[16] = {0xB2,0xA1,0x00,0x1F,0x8C,0x6B,0x2D,0x9A,0x0E,0x4F,0x3B,0x8C,0x03,0x00,0x1A,0x7E};
const uint8_t UUID_DATA[16] = {0xB2,0xA1,0x00,0x1F,0x8C,0x6B,0x2D,0x9A,0x0E,0x4F,0x3B,0x8C,0x04,0x00,0x1A,0x7E};

BLEService        labService(UUID_SVC);
BLECharacteristic liveChr(UUID_LIVE);
BLECharacteristic ctrlChr(UUID_CTRL);
BLECharacteristic dataChr(UUID_DATA);
BLEDis            bledis;

// ---------- Ringspeicher ----------
struct Wert { int16_t t; uint16_t h; };
Wert     verlauf[SPEICHER];
uint32_t naechsteSeq = 0;           // Anzahl gespeicherter Werte seit dem Start
uint32_t bootId      = 0;           // Zufallszahl, damit die App einen Neustart erkennt

// ---------- Zeit ----------
uint32_t laufzeitS = 0;
uint32_t letzteMs  = 0;

// ---------- Mittelwert des laufenden Intervalls ----------
float    summeT = 0, summeH = 0;
uint16_t anzahlMessungen = 0;
uint32_t naechsteMessungS = 0;

// ---------- Letzte Messung (live) ----------
int16_t  liveT = INT16_MIN;
uint16_t liveH = 0xFFFF;

// ---------- Anfrage aus der App ----------
volatile bool     anfrageOffen = false;
volatile bool     nurKopf      = false;
volatile uint32_t anfrageAb    = 0;
uint16_t          verbindung   = BLE_CONN_HANDLE_INVALID;

// =====================================================================
// SHT-Sensor (SHT3x, zur Sicherheit auch SHT4x), Adresse 0x44
// =====================================================================
const uint8_t SHT_ADR = 0x44;
enum ShtTyp { SHT_KEINER, SHT_3X, SHT_4X };
ShtTyp shtTyp = SHT_KEINER;

uint8_t crc8(const uint8_t* d, int n) {
  uint8_t crc = 0xFF;
  for (int i = 0; i < n; i++) {
    crc ^= d[i];
    for (int b = 0; b < 8; b++) crc = (crc & 0x80) ? (crc << 1) ^ 0x31 : (crc << 1);
  }
  return crc;
}

bool shtSenden(const uint8_t* cmd, uint8_t n) {
  Wire.beginTransmission(SHT_ADR);
  Wire.write(cmd, n);
  return Wire.endTransmission() == 0;
}

bool shtLesen(uint8_t* buf, uint8_t n) {
  if (Wire.requestFrom(SHT_ADR, n) != n) return false;
  for (uint8_t i = 0; i < n; i++) buf[i] = Wire.read();
  for (uint8_t i = 0; i + 2 < n; i += 3) {       // je 2 Datenbytes + 1 Prüfbyte
    if (crc8(buf + i, 2) != buf[i + 2]) return false;
  }
  return true;
}

void shtErkennen() {
  uint8_t b[6];
  const uint8_t status3x[2] = {0xF3, 0x2D};
  if (shtSenden(status3x, 2)) {
    delay(2);
    if (shtLesen(b, 3)) { shtTyp = SHT_3X; return; }
  }
  const uint8_t serie4x[1] = {0x89};
  if (shtSenden(serie4x, 1)) {
    delay(2);
    if (shtLesen(b, 6)) { shtTyp = SHT_4X; return; }
  }
  shtTyp = SHT_KEINER;
}

bool shtMessen(float& t, float& h) {
  if (shtTyp == SHT_KEINER) { shtErkennen(); if (shtTyp == SHT_KEINER) return false; }
  if (shtTyp == SHT_3X) {
    const uint8_t cmd[2] = {0x24, 0x00};       // einmal messen, hohe Genauigkeit
    if (!shtSenden(cmd, 2)) return false;
    delay(20);
  } else {
    const uint8_t cmd[1] = {0xFD};             // SHT4x: hohe Genauigkeit
    if (!shtSenden(cmd, 1)) return false;
    delay(10);
  }
  uint8_t b[6];
  if (!shtLesen(b, 6)) return false;
  uint16_t rohT = (b[0] << 8) | b[1];
  uint16_t rohH = (b[3] << 8) | b[4];
  t = -45.0f + 175.0f * rohT / 65535.0f;
  h = (shtTyp == SHT_3X) ? 100.0f * rohH / 65535.0f : -6.0f + 125.0f * rohH / 65535.0f;
  if (h < 0) h = 0;
  if (h > 100) h = 100;
  return true;
}

// =====================================================================
// Hilfsfunktionen
// =====================================================================
void put16(uint8_t* p, uint16_t v) { p[0] = v; p[1] = v >> 8; }
void put32(uint8_t* p, uint32_t v) { p[0] = v; p[1] = v >> 8; p[2] = v >> 16; p[3] = v >> 24; }

uint32_t ersteSeq() { return naechsteSeq > SPEICHER ? naechsteSeq - SPEICHER : 0; }

void zeitNachfuehren() {
  uint32_t jetzt = millis();
  while ((uint32_t)(jetzt - letzteMs) >= 1000) { letzteMs += 1000; laufzeitS++; }
}

bool verbunden() { return verbindung != BLE_CONN_HANDLE_INVALID && Bluefruit.connected(verbindung); }

bool sicherSenden(const uint8_t* buf, uint16_t len) {
  for (int versuch = 0; versuch < 50; versuch++) {
    if (!verbunden() || !dataChr.notifyEnabled(verbindung)) return false;
    if (dataChr.notify(verbindung, buf, len)) return true;
    delay(10);                                   // Sendepuffer voll, kurz warten
  }
  return false;
}

// =====================================================================
// Bluetooth
// =====================================================================
void beimVerbinden(uint16_t conn) {
  verbindung = conn;
  BLEConnection* c = Bluefruit.Connection(conn);
  c->requestPHY();
  c->requestDataLengthUpdate();
  c->requestMtuExchange(247);
  Serial.println("App verbunden");
}

void beimTrennen(uint16_t conn, uint8_t grund) {
  (void)conn; (void)grund;
  verbindung = BLE_CONN_HANDLE_INVALID;
  anfrageOffen = false;
  Serial.println("App getrennt");
}

void ctrlGeschrieben(uint16_t conn, BLECharacteristic* chr, uint8_t* d, uint16_t len) {
  (void)conn; (void)chr;
  if (len >= 1 && d[0] == 0x00) {
    nurKopf = true; anfrageAb = 0; anfrageOffen = true;
  } else if (len >= 5 && d[0] == 0x01) {
    nurKopf = false;
    anfrageAb = (uint32_t)d[1] | ((uint32_t)d[2] << 8) | ((uint32_t)d[3] << 16) | ((uint32_t)d[4] << 24);
    anfrageOffen = true;
  }
}

void bluetoothStarten() {
  Bluefruit.autoConnLed(false);                  // blaue LED bleibt aus (Schlafzimmer)
  Bluefruit.configPrphBandwidth(BANDWIDTH_MAX);  // grössere Pakete erlauben
  Bluefruit.begin();
  Bluefruit.setTxPower(0);
  Bluefruit.setName(GERAETENAME);
  Bluefruit.Periph.setConnectCallback(beimVerbinden);
  Bluefruit.Periph.setDisconnectCallback(beimTrennen);

  bledis.setManufacturer("Adafruit");
  bledis.setModel("Feather nRF52840 Sense");
  bledis.begin();

  labService.begin();

  liveChr.setProperties(CHR_PROPS_READ | CHR_PROPS_NOTIFY);
  liveChr.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
  liveChr.setFixedLen(12);
  liveChr.begin();

  ctrlChr.setProperties(CHR_PROPS_WRITE);
  ctrlChr.setPermission(SECMODE_NO_ACCESS, SECMODE_OPEN);
  ctrlChr.setMaxLen(20);
  ctrlChr.setWriteCallback(ctrlGeschrieben);
  ctrlChr.begin();

  dataChr.setProperties(CHR_PROPS_NOTIFY);
  dataChr.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
  dataChr.setMaxLen(244);
  dataChr.begin();

  Bluefruit.Advertising.addFlags(BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE);
  Bluefruit.Advertising.addTxPower();
  Bluefruit.Advertising.addService(labService);
  Bluefruit.ScanResponse.addName();
  Bluefruit.Advertising.restartOnDisconnect(true);
  Bluefruit.Advertising.setInterval(160, 800);   // 100 ms schnell, danach 500 ms (spart Strom)
  Bluefruit.Advertising.setFastTimeout(30);
  Bluefruit.Advertising.start(0);                // immer erreichbar
}

void bootIdErzeugen() {
  for (int i = 0; i < 100 && bootId == 0; i++) {
    uint32_t r = 0;
    if (sd_rand_application_vector_get((uint8_t*)&r, 4) == NRF_SUCCESS) bootId = r;
    else delay(2);
  }
  if (bootId == 0) bootId = micros() ^ 0xA5A5F00D;
}

void verlaufSenden() {
  uint32_t bis = naechsteSeq;                    // Schnappschuss, damit alles zusammenpasst
  uint32_t erste = ersteSeq();

  uint8_t buf[244];
  buf[0] = 0x01; buf[1] = 1;
  put16(buf + 2, INTERVALL_S);
  put32(buf + 4, bootId);
  put32(buf + 8, laufzeitS);
  put32(buf + 12, erste);
  put32(buf + 16, bis);
  if (!sicherSenden(buf, 20) || nurKopf) return;

  uint16_t mtu = Bluefruit.Connection(verbindung)->getMtu();
  uint16_t platz = min((uint16_t)(mtu - 3), (uint16_t)244);
  uint8_t  proPaket = min((platz - 6) / 4, 255);

  uint32_t seq = max(anfrageAb, erste);
  while (seq < bis) {
    uint8_t n = (uint8_t)min((uint32_t)proPaket, bis - seq);
    buf[0] = 0x02; buf[1] = n;
    put32(buf + 2, seq);
    for (uint8_t i = 0; i < n; i++) {
      const Wert& w = verlauf[(seq + i) % SPEICHER];
      put16(buf + 6 + i * 4, (uint16_t)w.t);
      put16(buf + 8 + i * 4, w.h);
    }
    if (!sicherSenden(buf, 6 + n * 4)) return;
    seq += n;
  }
  buf[0] = 0x03; buf[1] = 0;
  put32(buf + 2, bis);
  sicherSenden(buf, 6);
}

void liveAktualisieren() {
  uint8_t buf[12];
  put16(buf, (uint16_t)liveT);
  put16(buf + 2, liveH);
  put32(buf + 4, laufzeitS);
  put32(buf + 8, naechsteSeq);
  liveChr.write(buf, 12);
  if (verbunden() && liveChr.notifyEnabled(verbindung)) liveChr.notify(verbindung, buf, 12);
}

// =====================================================================
void setup() {
  pinMode(LED_RED, OUTPUT);
  digitalWrite(LED_RED, LOW);                    // rote LED aus
  Serial.begin(115200);
  // USB-Seriell kurz abwarten, sonst geht die Startzeile verloren
  // (am Ladegerät ohne PC: nach 3 s geht es einfach weiter)
  for (uint32_t t0 = millis(); !Serial && millis() - t0 < 3000; ) delay(10);

  Wire.begin();
  shtErkennen();

  bluetoothStarten();
  bootIdErzeugen();

  letzteMs = millis();
  Serial.print("Pflanzenlabor Klima, Sensor: ");
  Serial.println(shtTyp == SHT_3X ? "SHT3x" : shtTyp == SHT_4X ? "SHT4x" : "nicht gefunden");
}

void loop() {
  zeitNachfuehren();

  if (laufzeitS >= naechsteMessungS) {
    naechsteMessungS = laufzeitS + MESSEN_ALLE_S;
    float t, h;
    if (shtMessen(t, h)) {
      liveT = (int16_t)lroundf(t * 100);
      liveH = (uint16_t)lroundf(h * 100);
      summeT += t; summeH += h; anzahlMessungen++;
      Serial.print(t, 2); Serial.print(" °C  "); Serial.print(h, 1); Serial.println(" %");
    } else {
      liveT = INT16_MIN; liveH = 0xFFFF;
      Serial.println("Sensor antwortet nicht");
    }
    liveAktualisieren();
  }

  // Intervall vorbei: Mittelwert speichern
  if (laufzeitS >= (naechsteSeq + 1) * (uint32_t)INTERVALL_S) {
    Wert w = { INT16_MIN, 0xFFFF };
    if (anzahlMessungen > 0) {
      w.t = (int16_t)lroundf(summeT / anzahlMessungen * 100);
      w.h = (uint16_t)lroundf(summeH / anzahlMessungen * 100);
    }
    verlauf[naechsteSeq % SPEICHER] = w;
    naechsteSeq++;
    summeT = summeH = 0; anzahlMessungen = 0;
  }

  if (anfrageOffen) {
    anfrageOffen = false;
    verlaufSenden();
  }

  delay(50);
}
