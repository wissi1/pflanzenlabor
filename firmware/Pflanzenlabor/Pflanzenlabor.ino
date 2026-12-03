/*
  Pflanzenlabor – Firmware für den Adafruit Feather nRF52840 Sense
  ---------------------------------------------------------------------
  Klima (eingebauter SHT-Sensor), 5 Bodensensoren, Leck- und Tanksensor,
  Uhr DS3231 und 4 Schlauchpumpen. Livebetrieb: Fällt ein Topf unter seine
  Schwelle, beginnt ein Giessgang: einen Schluck pumpen, einwirken lassen,
  nachmessen, bis die Zielfeuchte erreicht ist oder die Tagesmenge aufgebraucht.
  Nur im Giessfenster, nie bei Leck, nie zwei Pumpen gleichzeitig,
  höchstens 60 s am Stück.

  Bodenfeuchte in %: 0 = "trocken", 100 = "frisch gegossen", beides im Topf
  geeicht (Messwerte.md: in Luft/Wasser geeicht zeigt der Sensor auch in
  frisch gegossener Kokoserde nur 20 %).

  Board:      "Adafruit Feather Bluefruit Sense" (Boardpaket "Adafruit nRF52")
  Bibliothek: keine zusätzliche nötig (Wire, Bluefruit, LittleFS sind im Boardpaket)

  Anschlüsse (siehe docs/verkabelung.html):
    Bodensensoren 1–5   A0–A4 (3,3 V)
    Lecksensor          Signal A5, Plus an SCK (nur beim Messen an)
    Tanksensor          Signal D2, Plus an TX  (nur beim Messen an)
    Pumpen 1–4          Signal D5, D6, D9, D10 (5 V vom Netzteil)
    Uhr DS3231          SDA, SCL (3,3 V)

  Bluetooth, Service 7e1a0001-8c3b-4f0e-9a2d-6b8c1f00a1b2, Zahlen little-endian.

  Klima (Protokoll 1, unverändert von PflanzenlaborKlima):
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

  Konsole (Labor):
    befehl   ...0005  write: eine Textzeile, z. B. "#7 pumpe 1 10".
                      "#7 " ist eine Nummer, die in der Antwort als "id":7 zurückkommt.
    antwort  ...0006  notify: Textzeilen mit JSON, jede endet mit \n und kann über
                      mehrere Pakete verteilt sein. Antworten auf Befehle tragen "id",
                      der Status kommt zusätzlich alle 10 s und bei jeder Änderung von selbst.
    Dieselben Befehle gehen auch über den Seriellen Monitor (115200 Baud, "Neue Zeile").
    Liste: Befehl "hilfe".

  Sicherheit:
    - Pumpenimpulse kommen aus der PWM-Hardware. Hängt das Programm, startet
      der Watchdog den Feather nach 8 s neu, dabei hören die Impulse auf: Pumpe steht.
    - Leck nass: alle Pumpen stopp, Livebetrieb gesperrt, bis die App entsperrt.
    - Steigt die Feuchte nach drei Schlucken gar nicht, oder bringen zwei
      Giessgänge in Folge kaum etwas, schaltet sich die Automatik für diesen
      Topf aus (Schlauch nicht im Topf? Sensor nicht in der Erde?).
    - Höchstmenge pro Tag und Topf, auch beim Giessen von Hand bis zum Ziel.
*/

#include <bluefruit.h>
#include <Wire.h>
#include <Adafruit_LittleFS.h>
#include <InternalFileSystem.h>
#include <stdarg.h>

using namespace Adafruit_LittleFS_Namespace;

// ---------- Einstellungen ----------
const uint16_t INTERVALL_S   = 300;   // ein gespeicherter Klimawert alle 5 Minuten
const uint16_t MESSEN_ALLE_S = 10;    // so oft wird gemessen und der Status gesendet
const uint16_t SPEICHER      = 4032;  // 14 Tage x 288 Werte pro Tag = 16 KB RAM
const char*    GERAETENAME   = "Pflanzenlabor";
const char*    FW_VERSION    = "2.0";

const uint32_t MAX_PUMPEN_MS = 60000; // höchstens 60 s am Stück
const uint8_t  BESTAETIGEN   = 3;     // so viele Messungen in Folge unter der Schwelle
const uint8_t  WIRKUNG_MIN   = 5;     // ein Giessgang muss die Feuchte um so viele Prozentpunkte heben
const uint32_t RUHE_NACH_STOPP_S = 3600; // nach "stopp" startet die Automatik 1 h lang keinen Giessgang

// ---------- Anschlüsse ----------
const uint8_t PUMPE[4]  = {5, 6, 9, 10};
const uint8_t BODEN[5]  = {A0, A1, A2, A3, A4};
const uint8_t LECK_S    = A5;
const uint8_t LECK_PLUS = PIN_SPI_SCK;       // Pin "SCK"
const uint8_t TANK_S    = 2;                 // Pin "D2"
const uint8_t TANK_PLUS = PIN_SERIAL1_TX;    // Pin "TX"
const uint8_t RTC_ADR   = 0x68;

// Gravity-Pumpe: Servo-Impuls alle 20 ms. PWM-Takt 125 kHz = 8 µs pro Schritt.
const uint16_t PWM_TOP   = 2500;             // 2500 x 8 µs = 20 ms
const uint16_t PULS_VOR  = 63;               // 504 µs: volle Kraft vorwärts
const uint16_t PULS_STOP = 188;              // 1504 µs: Stillstand
const uint16_t PULS_RUECK = 312;             // 2496 µs: volle Kraft rückwärts

// ---------- UUIDs (Bytes rückwärts, wie Bluefruit sie will) ----------
#define LAB_UUID(n) {0xB2,0xA1,0x00,0x1F,0x8C,0x6B,0x2D,0x9A,0x0E,0x4F,0x3B,0x8C,n,0x00,0x1A,0x7E}
const uint8_t UUID_SVC[16]  = LAB_UUID(0x01);
const uint8_t UUID_LIVE[16] = LAB_UUID(0x02);
const uint8_t UUID_CTRL[16] = LAB_UUID(0x03);
const uint8_t UUID_DATA[16] = LAB_UUID(0x04);
const uint8_t UUID_RX[16]   = LAB_UUID(0x05);
const uint8_t UUID_TX[16]   = LAB_UUID(0x06);

BLEService        labService(UUID_SVC);
BLECharacteristic liveChr(UUID_LIVE);
BLECharacteristic ctrlChr(UUID_CTRL);
BLECharacteristic dataChr(UUID_DATA);
BLECharacteristic rxChr(UUID_RX);
BLECharacteristic txChr(UUID_TX);
BLEDis            bledis;

// =====================================================================
// Einstellungen, im Flash gespeichert
// =====================================================================
struct Topf {
  char     name[16];
  uint8_t  sensor;      // 1 = Bodensensor angeschlossen
  uint8_t  pumpe;       // 1 = Pumpe angeschlossen (nur Topf 1–4)
  uint8_t  autom;       // 1 = im Livebetrieb automatisch giessen
  uint8_t  schwelle;    // % : darunter beginnt ein Giessgang
  uint16_t trocken;     // mV im trockenen Topf (Eichung, = 0 %)
  uint16_t nass;        // mV im frisch gegossenen Topf (Eichung, = 100 %)
  uint16_t ml;          // Menge pro Schluck
  uint16_t mls;         // Pumpleistung ml/s x 100, 0 = noch nicht gemessen
  uint8_t  einwirkMin;  // so lange nach jedem Schluck warten, dann nachmessen
  uint8_t  ziel;        // % : bis hierhin wird gegossen
  uint8_t  maxTag10;    // höchstens so viel pro Tag, in 10 ml
  uint8_t  reserve;
};

struct Konfig {
  uint32_t magic;
  uint8_t  version;
  uint8_t  live;        // Livebetrieb (automatisch giessen) an
  uint8_t  leck;        // Lecksensor verwendet
  uint8_t  tank;        // Tanksensor verwendet
  uint8_t  vonH, bisH;  // Giessfenster, Ortszeit
  uint8_t  sperre;      // 0 = frei, sonst Grund (siehe SPERRE)
  uint8_t  reserve;
  uint16_t leckMv;      // ab hier gilt der Lecksensor als nass
  uint16_t reserve2;
  Topf     topf[5];
};

const uint32_t KFG_MAGIC   = 0x4C41424F;   // "LABO"
const uint8_t  KFG_VERSION = 2;
const char*    KFG_DATEI   = "/labor.cfg";
const char*    LOG_DATEI   = "/giessen.log";
const char*    SPERRE[]    = {"", "Leck gemeldet", "Leck beim Giessen"};

// Wohin eine Antwort geht. Steht hier oben, weil die Arduino-IDE die
// Funktions-Prototypen vor die erste Funktion setzt und den Typ dort kennen muss.
enum Quelle { SERIELL, BLUETOOTH };

Konfig kfg;

void kfgStandard() {
  memset(&kfg, 0, sizeof kfg);
  kfg.magic = KFG_MAGIC; kfg.version = KFG_VERSION;
  kfg.live = 0; kfg.leck = 1; kfg.tank = 0;
  kfg.vonH = 10; kfg.bisH = 17; kfg.leckMv = 300;
  const char* namen[5]    = {"Granatapfel", "Ficus", "Portulacaria", "Kaffee", "Anzucht"};
  const uint8_t schw[5]   = {30, 35, 20, 40, 45};
  const uint8_t ziel[5]   = {80, 80, 60, 85, 80};
  for (int i = 0; i < 5; i++) {
    Topf& t = kfg.topf[i];
    strncpy(t.name, namen[i], sizeof t.name - 1);
    t.sensor = (i == 0);                  // bis jetzt ist nur Sensor 1 angeschlossen
    t.pumpe  = (i == 0);                  // und Pumpe 1
    t.autom  = 0;
    t.schwelle = schw[i]; t.ziel = ziel[i];
    // Sensor 1: Kokostopf aus dem Giesstest (Messwerte.md), trocken 2150, frisch gegossen 1800 mV.
    // Die anderen: Luft/Wasser, bis sie im Topf geeicht sind.
    t.trocken = (i == 0) ? 2150 : 2267;
    t.nass    = (i == 0) ? 1800 : 0;
    t.ml = 40;                            // 51 s bei 0,78 ml/s
    t.einwirkMin = 20; t.maxTag10 = 30;   // 300 ml pro Tag
    t.mls = (i == 0) ? 78 : 0;            // Pumpe 1 gemessen: 0,78 ml/s (Messwerte.md), die anderen noch nicht
  }
}

bool kfgLaden() {
  File f(InternalFS);
  if (!f.open(KFG_DATEI, FILE_O_READ)) return false;
  Konfig k;
  bool ok = f.read(&k, sizeof k) == sizeof k && k.magic == KFG_MAGIC && (k.version == 1 || k.version == KFG_VERSION);
  f.close();
  if (!ok) return false;
  if (k.version == 1) {                   // Version 1 hatte "Pause in Stunden" statt Giessgang
    for (Topf& t : k.topf) {
      t.einwirkMin = 20; t.ziel = min(100, t.schwelle + 40); t.maxTag10 = 30; t.reserve = 0;
      if (t.ml < 10) t.ml = 40;
    }
    k.version = KFG_VERSION;
    kfg = k; kfgSpeichern();
  }
  kfg = k;
  return true;
}

void kfgSpeichern() {
  InternalFS.remove(KFG_DATEI);           // FILE_O_WRITE hängt sonst an
  File f(InternalFS);
  if (f.open(KFG_DATEI, FILE_O_WRITE)) { f.write((const uint8_t*)&kfg, sizeof kfg); f.close(); }
}

// ---------- Giessprotokoll (die letzten 40 Giessungen) ----------
struct Eintrag {
  uint32_t zeit;        // Unix-Zeit (UTC), 0 = unbekannt
  uint8_t  topf;        // 1–5
  uint8_t  grund;       // 1 = automatisch, 2 = von Hand ("giessen")
  uint8_t  pVorher;     // Bodenfeuchte vorher in %, 255 = unbekannt
  uint8_t  abbruch;     // 0 = normal, 1 = gestoppt, 2 = Leck
  uint16_t ms100;       // Laufzeit in Zehntelsekunden
  uint16_t ml;          // geschätzte Menge
};
const uint8_t LOG_N = 40;
struct Protokoll { uint32_t magic; uint8_t n, pos, r1, r2; uint32_t letzt[5]; Eintrag e[LOG_N]; };
Protokoll giessLog;

void logLaden() {
  memset(&giessLog, 0, sizeof giessLog);
  File f(InternalFS);
  if (!f.open(LOG_DATEI, FILE_O_READ)) return;
  Protokoll p;
  if (f.read(&p, sizeof p) == sizeof p && p.magic == KFG_MAGIC) giessLog = p;
  f.close();
}

void logSpeichern() {
  giessLog.magic = KFG_MAGIC;
  InternalFS.remove(LOG_DATEI);
  File f(InternalFS);
  if (f.open(LOG_DATEI, FILE_O_WRITE)) { f.write((const uint8_t*)&giessLog, sizeof giessLog); f.close(); }
}

// =====================================================================
// Zustand
// =====================================================================
// Klima-Ringspeicher
struct Wert { int16_t t; uint16_t h; };
Wert     verlauf[SPEICHER];
uint32_t naechsteSeq = 0;
uint32_t bootId      = 0;

uint32_t laufzeitS = 0, letzteMs = 0;
float    summeT = 0, summeH = 0;
uint16_t anzahlMessungen = 0;
uint32_t naechsteMessungS = 0;
int16_t  liveT = INT16_MIN;
uint16_t liveH = 0xFFFF;

// Sensoren
enum Signal : uint8_t { SIG_AUS = 0, SIG_OK = 1, SIG_OFFEN = 2 };
uint16_t bodenMv[5];
uint8_t  bodenP[5];           // %, 255 = unbekannt
uint8_t  bodenSig[5];
bool     bodenOffen[5];       // Eingang offen: kein Sensor eingesteckt
uint8_t  unterSchwelle[5];    // Messungen in Folge unter der Schwelle
uint16_t leckMv = 0;
bool     leckNass = false;
bool     tankWasser = false;
bool     shtDa = false;

// Uhr
bool     rtcDa = false, rtcGueltig = false;
uint32_t zeitBasis = 0;       // Unix-Zeit (UTC) bei zeitBasisMs, 0 = unbekannt
uint32_t zeitBasisMs = 0;
uint32_t naechsterUhrAbgleichS = 0;

// Pumpe (immer nur eine)
struct Lauf {
  uint8_t  nr;                // 1–4, 0 = keine
  bool     rueck;
  bool     stoppt;            // Stopp-Impulse laufen noch
  uint8_t  grund;             // 0 = Test, 1 = automatisch, 2 = von Hand
  uint8_t  pVorher;
  uint32_t startMs, dauerMs, stoppBisMs, letzteLeckPruefungMs;
} lauf = {};
HardwarePWM* pwm = nullptr;
const uint32_t PWM_TOKEN = 0x504D5550;   // "PUMP"

// Giessgang pro Topf: Schluck, einwirken, nachmessen, bis Ziel oder Tagesmenge
enum GangArt : uint8_t { GANG_KEIN = 0, GANG_AUTO = 1, GANG_HAND = 2 };
struct Gang {
  uint8_t  art;
  uint8_t  schlucke;          // so viele Schlucke in diesem Giessgang
  uint8_t  pStart;            // Feuchte beim Start
  uint32_t naechsterS;        // Laufzeit, ab der der nächste Schluck kommt
} gang[4];
uint8_t  ohneWirkung[4];      // Giessgänge in Folge, die die Feuchte kaum hoben
uint32_t ruheBisS = 0;        // nach "stopp": bis hier keine neuen automatischen Giessgänge
char     warnung[96] = "";

bool statusFaellig = false;

// Bluetooth
volatile bool     anfrageOffen = false;
volatile bool     nurKopf      = false;
volatile uint32_t anfrageAb    = 0;
uint16_t          verbindung   = BLE_CONN_HANDLE_INVALID;

// Befehle aus der App (kommen im Bluetooth-Task an, werden im loop ausgeführt)
const uint8_t BEF_N = 4, BEF_LEN = 120;
char             befehle[BEF_N][BEF_LEN];
volatile uint8_t befKopf = 0, befEnde = 0;

// Befehle vom Seriellen Monitor
char    zeile[BEF_LEN];
uint8_t zeilenLaenge = 0;

// =====================================================================
// Watchdog und alles, was auch während langer Übertragungen laufen muss
// =====================================================================
void wdtStarten() {
  NRF_WDT->CONFIG = (WDT_CONFIG_HALT_Pause << WDT_CONFIG_HALT_Pos) | (WDT_CONFIG_SLEEP_Run << WDT_CONFIG_SLEEP_Pos);
  NRF_WDT->CRV = 8 * 32768;                      // 8 Sekunden
  NRF_WDT->RREN = WDT_RREN_RR0_Msk;
  NRF_WDT->TASKS_START = 1;
}
void wdtFuettern() { NRF_WDT->RR[0] = WDT_RR_RR_Reload; }

void pumpeNachfuehren();
void pumpeStoppen(uint8_t abbruch);
volatile bool stoppSofort = false;
void nebenbei() {
  wdtFuettern();
  if (stoppSofort) { stoppSofort = false; pumpeStoppen(1); }
  pumpeNachfuehren();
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

uint16_t mV(uint32_t roh) { return roh * 3600 / 4095; }   // 12 Bit, Bereich 0–3,6 V
uint16_t analogMittel(uint8_t pin) {
  uint32_t s = 0;
  for (int i = 0; i < 16; i++) s += analogRead(pin);
  return mV(s / 16);
}

// =====================================================================
// Datum und Zeit (UTC im Feather, Schweizer Ortszeit fürs Giessfenster)
// =====================================================================
int32_t tageAusDatum(int y, int m, int d) {          // Tage seit 1.1.1970
  y -= m <= 2;
  const int era = (y >= 0 ? y : y - 399) / 400;
  const int yoe = y - era * 400;
  const int doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
  const int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return era * 146097 + doe - 719468;
}

void datumAusTagen(int32_t z, int& y, int& m, int& d) {
  z += 719468;
  const int era = (z >= 0 ? z : z - 146096) / 146097;
  const int doe = z - era * 146097;
  const int yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
  const int doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  const int mp = (5 * doy + 2) / 153;
  d = doy - (153 * mp + 2) / 5 + 1;
  m = mp < 10 ? mp + 3 : mp - 9;
  y = yoe + era * 400 + (m <= 2);
}

// Sommerzeit: letzter Sonntag im März 01:00 UTC bis letzter Sonntag im Oktober 01:00 UTC
uint32_t ortszeit(uint32_t utc) {
  int y, m, d;
  datumAusTagen(utc / 86400, y, m, d);
  int32_t mz = tageAusDatum(y, 3, 31);  mz -= (mz + 4) % 7;   // 1.1.1970 war ein Donnerstag
  int32_t okt = tageAusDatum(y, 10, 31); okt -= (okt + 4) % 7;
  uint32_t ab = (uint32_t)mz * 86400 + 3600, bis = (uint32_t)okt * 86400 + 3600;
  return utc + 3600 + ((utc >= ab && utc < bis) ? 3600 : 0);
}

uint32_t jetztUnix() {
  if (!zeitBasis) return 0;
  return zeitBasis + (millis() - zeitBasisMs) / 1000;
}

void zeitText(uint32_t utc, char* buf, size_t n) {
  if (!utc) { snprintf(buf, n, "unbekannt"); return; }
  uint32_t l = ortszeit(utc);
  int y, m, d;
  datumAusTagen(l / 86400, y, m, d);
  uint32_t s = l % 86400;
  snprintf(buf, n, "%04d-%02d-%02d %02lu:%02lu:%02lu", y, m, d,
           (unsigned long)(s / 3600), (unsigned long)(s / 60 % 60), (unsigned long)(s % 60));
}

// ---------- Uhr DS3231 (direkt über I2C, die Uhr läuft in UTC) ----------
uint8_t bcd2dez(uint8_t b) { return (b >> 4) * 10 + (b & 0x0F); }
uint8_t dez2bcd(uint8_t d) { return ((d / 10) << 4) | (d % 10); }

bool i2cDa(uint8_t adr) { Wire.beginTransmission(adr); return Wire.endTransmission() == 0; }

bool uhrLesen(uint32_t& utc, bool& gueltig) {
  Wire.beginTransmission(RTC_ADR);
  Wire.write(0x00);
  if (Wire.endTransmission() != 0) return false;
  if (Wire.requestFrom(RTC_ADR, (uint8_t)7) != 7) return false;
  uint8_t r[7];
  for (int i = 0; i < 7; i++) r[i] = Wire.read();
  int s = bcd2dez(r[0] & 0x7F), mi = bcd2dez(r[1]), h = bcd2dez(r[2] & 0x3F);
  int t = bcd2dez(r[4]), mo = bcd2dez(r[5] & 0x1F), j = 2000 + bcd2dez(r[6]);
  Wire.beginTransmission(RTC_ADR); Wire.write(0x0F);
  if (Wire.endTransmission() != 0 || Wire.requestFrom(RTC_ADR, (uint8_t)1) != 1) return false;
  gueltig = !(Wire.read() & 0x80) && j >= 2024 && mo >= 1 && mo <= 12 && t >= 1 && t <= 31;
  utc = (uint32_t)tageAusDatum(j, mo, t) * 86400 + h * 3600 + mi * 60 + s;
  return true;
}

bool uhrStellen(uint32_t utc) {
  int j, mo, t;
  datumAusTagen(utc / 86400, j, mo, t);
  uint32_t s = utc % 86400;
  Wire.beginTransmission(RTC_ADR);
  Wire.write(0x00);
  Wire.write(dez2bcd(s % 60)); Wire.write(dez2bcd(s / 60 % 60)); Wire.write(dez2bcd(s / 3600));
  Wire.write(1);                                   // Wochentag, wird nicht gebraucht
  Wire.write(dez2bcd(t)); Wire.write(dez2bcd(mo)); Wire.write(dez2bcd(j - 2000));
  if (Wire.endTransmission() != 0) return false;
  Wire.beginTransmission(RTC_ADR);                 // Status löschen: Zeit gilt wieder
  Wire.write(0x0F); Wire.write(0x00);
  return Wire.endTransmission() == 0;
}

void uhrAbgleichen() {
  uint32_t utc; bool ok = false;
  rtcDa = uhrLesen(utc, ok);
  rtcGueltig = rtcDa && ok;
  if (rtcGueltig) { zeitBasis = utc; zeitBasisMs = millis(); }
}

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
  for (uint8_t i = 0; i + 2 < n; i += 3) {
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
    const uint8_t cmd[2] = {0x24, 0x00};
    if (!shtSenden(cmd, 2)) return false;
    delay(20);
  } else {
    const uint8_t cmd[1] = {0xFD};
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
// Boden, Leck, Tank
// =====================================================================
// Ist überhaupt ein Sensor angeschlossen? Ein offener Eingang folgt sofort dem
// eingebauten Pull-up (13 kOhm) und Pull-down. Ein angeschlossener Sensor hält
// seine Spannung. Die Pulls sind nur 0,2 ms an und verfälschen den Wert nicht.
bool eingangOffen(uint8_t pin) {
  pinMode(pin, INPUT_PULLUP);   delayMicroseconds(200);
  uint16_t hoch = mV(analogRead(pin));
  pinMode(pin, INPUT_PULLDOWN); delayMicroseconds(200);
  uint16_t tief = mV(analogRead(pin));
  pinMode(pin, INPUT);
  return hoch > 3000 && tief < 300;
}

uint8_t prozent(const Topf& t, uint16_t mv) {
  if (t.trocken <= t.nass + 100) return 255;              // Eichung unbrauchbar
  if (mv >= t.trocken) return 0;
  if (mv <= t.nass) return 100;
  return (uint8_t)((uint32_t)(t.trocken - mv) * 100 / (t.trocken - t.nass));
}

void bodenMessen() {
  for (int i = 0; i < 5; i++) {
    bodenMv[i] = analogMittel(BODEN[i]);
    bool offen = bodenOffen[i] = eingangOffen(BODEN[i]);
    if (!kfg.topf[i].sensor) { bodenSig[i] = SIG_AUS; bodenP[i] = 255; continue; }
    bodenSig[i] = offen ? SIG_OFFEN : SIG_OK;
    bodenP[i] = offen ? 255 : prozent(kfg.topf[i], bodenMv[i]);
    if (bodenSig[i] == SIG_OK && bodenP[i] != 255 && bodenP[i] < kfg.topf[i].schwelle) {
      if (unterSchwelle[i] < 255) unterSchwelle[i]++;
    } else {
      unterSchwelle[i] = 0;
    }
  }
}

// Wassersensoren bekommen nur kurz Strom, damit sie nicht korrodieren.
void leckMessen() {
  digitalWrite(LECK_PLUS, HIGH);
  delay(30);
  leckMv = analogMittel(LECK_S);
  digitalWrite(LECK_PLUS, LOW);
  leckNass = leckMv > kfg.leckMv;
}

void tankMessen() {
  digitalWrite(TANK_PLUS, HIGH);
  delay(30);
  tankWasser = digitalRead(TANK_S) == HIGH;
  digitalWrite(TANK_PLUS, LOW);
}

// =====================================================================
// Pumpen
// =====================================================================
void pumpenVorbereiten() {
  for (uint8_t p : PUMPE) { pinMode(p, OUTPUT); digitalWrite(p, LOW); }   // kein Impuls = Pumpe steht
  for (int i = HWPWM_MODULE_NUM - 1; i >= 0 && !pwm; i--) {
    if (HwPWMx[i]->takeOwnership(PWM_TOKEN)) pwm = HwPWMx[i];
  }
  if (!pwm) return;
  pwm->setMaxValue(PWM_TOP);
  pwm->setClockDiv(PWM_PRESCALER_PRESCALER_DIV_128);     // 16 MHz / 128 = 125 kHz
  for (uint8_t p : PUMPE) pwm->addPin(p);
  pwm->begin();
  for (uint8_t p : PUMPE) pwm->writePin(p, 0);           // 0 = dauernd LOW, keine Impulse
}

void pumpeSignal(uint8_t nr, uint16_t wert) { if (pwm && nr >= 1 && nr <= 4) pwm->writePin(PUMPE[nr - 1], wert); }

void protokollieren(uint8_t abbruch) {
  if (lauf.grund == 0) return;                           // Tests nicht protokollieren
  uint32_t ms = millis() - lauf.startMs;
  const Topf& t = kfg.topf[lauf.nr - 1];
  Eintrag& e = giessLog.e[giessLog.pos];
  e.zeit = jetztUnix(); e.topf = lauf.nr; e.grund = lauf.grund; e.pVorher = lauf.pVorher;
  e.abbruch = abbruch; e.ms100 = ms / 100;
  e.ml = t.mls ? (uint16_t)((uint32_t)t.mls * ms / 100000) : 0;
  giessLog.pos = (giessLog.pos + 1) % LOG_N;
  if (giessLog.n < LOG_N) giessLog.n++;
  logSpeichern();
}

void pumpeStoppen(uint8_t abbruch) {
  if (!lauf.nr || lauf.stoppt) return;
  pumpeSignal(lauf.nr, PULS_STOP);                       // eine halbe Sekunde Stopp-Impulse
  lauf.stoppt = true;
  lauf.stoppBisMs = millis() + 500;
  protokollieren(abbruch);
  statusFaellig = true;
}

void pumpeNachfuehren() {
  if (!lauf.nr) return;
  uint32_t jetzt = millis();
  if (lauf.stoppt) {
    if ((int32_t)(jetzt - lauf.stoppBisMs) >= 0) {
      pumpeSignal(lauf.nr, 0);
      lauf.nr = 0; lauf.stoppt = false;
      statusFaellig = true;
    }
    return;
  }
  if (jetzt - lauf.startMs >= lauf.dauerMs) { pumpeStoppen(0); return; }
  // Während des Pumpens jede Sekunde auf Leck prüfen
  if (kfg.leck && !lauf.rueck && jetzt - lauf.letzteLeckPruefungMs >= 1000) {
    lauf.letzteLeckPruefungMs = jetzt;
    leckMessen();
    if (leckNass) {
      pumpeStoppen(2);
      kfg.sperre = 2; kfgSpeichern();
      snprintf(warnung, sizeof warnung, "Leck beim Giessen mit Pumpe %d, Pumpe gestoppt", lauf.nr);
    }
  }
}

// Liefert nullptr bei Erfolg, sonst den Grund.
const char* pumpeStarten(uint8_t nr, uint32_t ms, bool rueck, uint8_t grund) {
  if (nr < 1 || nr > 4) return "Pumpe 1 bis 4";
  if (!pwm) return "PWM nicht verfügbar";
  if (!kfg.topf[nr - 1].pumpe) return "Pumpe ist nicht als angeschlossen eingetragen";
  if (!rueck && kfg.leck) { leckMessen(); if (leckNass) return "Lecksensor meldet Wasser"; }
  if (ms < 200) ms = 200;
  if (ms > MAX_PUMPEN_MS) ms = MAX_PUMPEN_MS;
  if (lauf.nr) {                                         // laufende Pumpe sofort beenden
    if (!lauf.stoppt) protokollieren(1);
    pumpeSignal(lauf.nr, 0);
    lauf.nr = 0;
  }
  lauf.nr = nr; lauf.rueck = rueck; lauf.stoppt = false; lauf.grund = grund;
  lauf.pVorher = bodenP[nr - 1];
  lauf.startMs = millis(); lauf.dauerMs = ms; lauf.letzteLeckPruefungMs = lauf.startMs;
  pumpeSignal(nr, rueck ? PULS_RUECK : PULS_VOR);
  if (grund) {
    uint32_t jetzt = jetztUnix();
    giessLog.letzt[nr - 1] = jetzt ? jetzt : 1;              // 1 = gegossen, Zeit unbekannt
  }
  statusFaellig = true;
  return nullptr;
}

uint32_t dosisMs(const Topf& t) {
  if (!t.mls) return 0;
  uint32_t ms = (uint32_t)t.ml * 100000 / t.mls;
  return ms > MAX_PUMPEN_MS ? MAX_PUMPEN_MS : ms;
}

// =====================================================================
// Livebetrieb
// =====================================================================
char warteGrund[64] = "";

bool imFenster(uint32_t utc) {
  uint32_t h = ortszeit(utc) % 86400 / 3600;
  return h >= kfg.vonH && h < kfg.bisH;
}

uint32_t tagNr(uint32_t utc) { return ortszeit(utc) / 86400; }

// Heute (Ortszeit) gegossene Menge, aus dem Protokoll. Ohne Uhrzeit: nur der laufende Giessgang.
uint16_t mlHeute(int i, uint32_t jetzt) {
  if (!jetzt) return gang[i].schlucke * kfg.topf[i].ml;
  uint32_t tag = tagNr(jetzt), summe = 0;
  for (int k = 0; k < giessLog.n; k++) {
    const Eintrag& e = giessLog.e[(giessLog.pos + LOG_N - 1 - k) % LOG_N];
    if (e.topf == i + 1 && e.zeit && tagNr(e.zeit) == tag) summe += e.ml;
  }
  return summe > 65535 ? 65535 : summe;
}

void gangEnde(int i, const char* grund) {
  Gang& g = gang[i];
  if (!g.art) return;
  const Topf& t = kfg.topf[i];
  Serial.printf("Giessgang %s beendet: %s (%d Schlucke, %d %% -> %d %%)\n", t.name, grund, g.schlucke, g.pStart, bodenP[i]);
  // Hat der ganze Giessgang die Feuchte kaum gehoben? Zweimal in Folge: Automatik aus.
  if (g.schlucke && bodenP[i] != 255 && bodenP[i] < g.pStart + WIRKUNG_MIN) {
    if (++ohneWirkung[i] >= 2 && t.autom) {
      kfg.topf[i].autom = 0; kfgSpeichern();
      snprintf(warnung, sizeof warnung, "%s: zwei Giessgänge ohne Wirkung, Automatik aus", t.name);
    }
  } else if (g.schlucke) {
    ohneWirkung[i] = 0;
  }
  g = Gang{};
  unterSchwelle[i] = 0;
  statusFaellig = true;
}

// Liefert nullptr, wenn der Topf bereit ist, sonst den Grund.
const char* topfBereit(int i) {
  const Topf& t = kfg.topf[i];
  if (i > 3 || !t.pumpe) return "keine Pumpe eingetragen";
  if (!t.mls) return "Pumpleistung noch nicht gemessen";
  if (!t.sensor) return "kein Bodensensor eingetragen";
  if (bodenSig[i] != SIG_OK || bodenP[i] == 255) return "Bodensensor ohne Signal oder nicht geeicht";
  if (t.ziel <= t.schwelle) return "Ziel muss über der Schwelle liegen";
  return nullptr;
}

const char* gangStarten(int i, uint8_t art) {
  const char* f = topfBereit(i);
  if (f) return f;
  if (bodenP[i] >= kfg.topf[i].ziel) return "Ziel ist schon erreicht";
  if (mlHeute(i, jetztUnix()) + kfg.topf[i].ml > kfg.topf[i].maxTag10 * 10) return "Tagesmenge schon erreicht";
  Gang& g = gang[i];
  g.art = art; g.schlucke = 0; g.pStart = bodenP[i]; g.naechsterS = 0;
  Serial.printf("Giessgang %s beginnt bei %d %%, Ziel %d %%\n", kfg.topf[i].name, bodenP[i], kfg.topf[i].ziel);
  statusFaellig = true;
  return nullptr;
}

void livebetrieb() {
  warteGrund[0] = 0;
  if (kfg.leck && leckNass && !kfg.sperre && !lauf.nr) {
    kfg.sperre = 1; kfgSpeichern(); statusFaellig = true;
  }
  uint32_t jetzt = jetztUnix();
  bool fenster = jetzt && imFenster(jetzt);
  const char* hindernis = kfg.sperre ? SPERRE[kfg.sperre] : (kfg.tank && !tankWasser) ? "Tank leer" : nullptr;

  for (int i = 0; i < 4; i++) {
    const Topf& t = kfg.topf[i];
    Gang& g = gang[i];

    // Automatisch beginnen: im Livebetrieb, im Fenster, mehrmals unter der Schwelle
    if (!g.art && kfg.live && t.autom && fenster && !hindernis && laufzeitS >= ruheBisS &&
        unterSchwelle[i] >= BESTAETIGEN && !topfBereit(i) && mlHeute(i, jetzt) + t.ml <= t.maxTag10 * 10) {
      gangStarten(i, GANG_AUTO);
    }
    if (!g.art) continue;

    const char* f = topfBereit(i);
    if (f) { gangEnde(i, f); continue; }
    if (g.art == GANG_AUTO && (!kfg.live || !t.autom)) { gangEnde(i, "Automatik aus"); continue; }
    if (bodenP[i] >= t.ziel) { gangEnde(i, "Ziel erreicht"); continue; }
    if (hindernis || lauf.nr || laufzeitS < g.naechsterS) continue;
    if (g.art == GANG_AUTO && !fenster) continue;            // von Hand gestartet: auch ausserhalb
    if (mlHeute(i, jetzt) + t.ml > t.maxTag10 * 10) { gangEnde(i, "Tagesmenge erreicht"); continue; }
    if (g.schlucke >= 3 && bodenP[i] <= g.pStart) {         // drei Schlucke, Sensor merkt nichts
      gangEnde(i, "Feuchte steigt nicht");
      kfg.topf[i].autom = 0; kfgSpeichern();
      snprintf(warnung, sizeof warnung, "%s: Feuchte stieg nach 3 Schlucken nicht, Automatik aus. Schlauch und Sensor prüfen", t.name);
      continue;
    }
    uint32_t ms = dosisMs(t);
    if (pumpeStarten(i + 1, ms, false, g.art) == nullptr) {
      g.schlucke++;
      g.naechsterS = laufzeitS + ms / 1000 + 1 + (uint32_t)t.einwirkMin * 60;
      Serial.printf("Giesse %s, Schluck %d (%d %%, Ziel %d %%)\n", t.name, g.schlucke, bodenP[i], t.ziel);
    }
  }

  if (!kfg.live) return;
  if (hindernis) snprintf(warteGrund, sizeof warteGrund, "%s%s", kfg.sperre ? "gesperrt: " : "", hindernis);
  else if (!jetzt) snprintf(warteGrund, sizeof warteGrund, "Uhrzeit unbekannt");
  else if (laufzeitS < ruheBisS) snprintf(warteGrund, sizeof warteGrund, "nach Stopp noch %lu min Pause", (unsigned long)((ruheBisS - laufzeitS + 59) / 60));
  else if (!fenster) snprintf(warteGrund, sizeof warteGrund, "ausserhalb %d–%d Uhr", kfg.vonH, kfg.bisH);
}

void alleGaengeBeenden(const char* grund) {
  for (int i = 0; i < 4; i++) gangEnde(i, grund);
}

// =====================================================================
// Antworten (JSON-Zeilen) an Seriell oder Bluetooth
// =====================================================================
char   aus[1600];
size_t ausN = 0;

void A(const char* fmt, ...) {
  if (ausN >= sizeof aus - 1) return;
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(aus + ausN, sizeof aus - ausN, fmt, ap);
  va_end(ap);
  if (n > 0) ausN = min(ausN + (size_t)n, sizeof aus - 1);
}

bool verbunden() { return verbindung != BLE_CONN_HANDLE_INVALID && Bluefruit.connected(verbindung); }

bool sicherSenden(BLECharacteristic& chr, const uint8_t* buf, uint16_t len) {
  for (int versuch = 0; versuch < 50; versuch++) {
    if (!verbunden() || !chr.notifyEnabled(verbindung)) return false;
    if (chr.notify(verbindung, buf, len)) return true;
    nebenbei();
    delay(10);                                   // Sendepuffer voll, kurz warten
  }
  return false;
}

void zeileSenden(Quelle q) {
  aus[ausN] = 0;
  if (q != BLUETOOTH) Serial.println(aus);
  if (q != SERIELL && verbunden() && txChr.notifyEnabled(verbindung)) {
    aus[ausN] = '\n';
    uint16_t mtu = Bluefruit.Connection(verbindung)->getMtu();
    uint16_t platz = min((uint16_t)(mtu - 3), (uint16_t)244);
    size_t gesamt = ausN + 1;
    for (size_t o = 0; o < gesamt; o += platz) {
      if (!sicherSenden(txChr, (const uint8_t*)aus + o, (uint16_t)min((size_t)platz, gesamt - o))) break;
    }
    aus[ausN] = 0;
  }
  ausN = 0;
}

void kopf(int32_t id, const char* typ) {
  ausN = 0;
  A("{\"typ\":\"%s\"", typ);
  if (id >= 0) A(",\"id\":%ld", (long)id);
}

void statusJson(int32_t id) {
  kopf(id, "status");
  uint32_t jetzt = jetztUnix();
  A(",\"fw\":\"%s\",\"laufzeit\":%lu,\"zeit\":%lu,\"rtc\":%d,\"rtcOk\":%d", FW_VERSION,
    (unsigned long)laufzeitS, (unsigned long)jetzt, rtcDa, rtcGueltig);
  A(",\"sht\":%d,\"t\":%d,\"h\":%u", shtDa, liveT, liveH);
  A(",\"live\":%d,\"sperre\":\"%s\",\"warte\":\"%s\",\"warnung\":\"%s\"", kfg.live, SPERRE[kfg.sperre], warteGrund, warnung);
  A(",\"fenster\":%d", jetzt ? imFenster(jetzt) : 0);
  A(",\"boden\":[");
  for (int i = 0; i < 5; i++) {
    A("%s{\"mv\":%u,\"p\":%d,\"sig\":%d,\"offen\":%d,\"letzt\":%lu", i ? "," : "", bodenMv[i],
      bodenP[i] == 255 ? -1 : bodenP[i], bodenSig[i], bodenOffen[i], (unsigned long)(i < 4 ? giessLog.letzt[i] : 0));
    if (i < 4) {
      const Gang& g = gang[i];
      A(",\"gang\":%d,\"schluck\":%d,\"naechst\":%lu,\"heute\":%u", g.art, g.schlucke,
        (unsigned long)(g.art && g.naechsterS > laufzeitS ? g.naechsterS - laufzeitS : 0), mlHeute(i, jetzt));
    }
    A("}");
  }
  A("],\"leck\":{\"an\":%d,\"mv\":%u,\"nass\":%d}", kfg.leck, leckMv, leckNass);
  A(",\"tank\":{\"an\":%d,\"wasser\":%d}", kfg.tank, tankWasser);
  uint32_t rest = 0;
  bool laeuft = lauf.nr && !lauf.stoppt;
  if (laeuft) {
    uint32_t vorbei = millis() - lauf.startMs;
    rest = vorbei < lauf.dauerMs ? (lauf.dauerMs - vorbei + 999) / 1000 : 0;
  }
  A(",\"pumpe\":{\"nr\":%d,\"rueck\":%d,\"rest\":%lu,\"grund\":%d,\"pwm\":%d}}",
    laeuft ? lauf.nr : 0, laeuft && lauf.rueck, (unsigned long)rest, laeuft ? lauf.grund : 0, pwm != nullptr);
}

void kfgJson(int32_t id) {
  kopf(id, "cfg");
  A(",\"live\":%d,\"leck\":%d,\"tank\":%d,\"von\":%d,\"bis\":%d,\"leckmv\":%u,\"topf\":[",
    kfg.live, kfg.leck, kfg.tank, kfg.vonH, kfg.bisH, kfg.leckMv);
  for (int i = 0; i < 5; i++) {
    const Topf& t = kfg.topf[i];
    A("%s{\"name\":\"%s\",\"sensor\":%d,\"pumpe\":%d,\"auto\":%d,\"schwelle\":%d,\"ziel\":%d,\"trocken\":%u,"
      "\"nass\":%u,\"ml\":%u,\"mls\":%u,\"einwirken\":%d,\"maxtag\":%d}",
      i ? "," : "", t.name, t.sensor, t.pumpe, t.autom, t.schwelle, t.ziel, t.trocken, t.nass, t.ml, t.mls,
      t.einwirkMin, t.maxTag10 * 10);
  }
  A("]}");
}

void logJson(int32_t id) {
  kopf(id, "log");
  A(",\"e\":[");
  for (int k = 0; k < giessLog.n; k++) {                     // neueste zuerst
    const Eintrag& e = giessLog.e[(giessLog.pos + LOG_N - 1 - k) % LOG_N];
    A("%s[%lu,%d,%d,%d,%d,%u,%u]", k ? "," : "", (unsigned long)e.zeit, e.topf, e.grund,
      e.pVorher == 255 ? -1 : e.pVorher, e.abbruch, e.ms100, e.ml);
  }
  A("]}");
}

void fehler(int32_t id, const char* text) {
  kopf(id, "antwort");
  A(",\"ok\":0,\"fehler\":\"%s\"}", text);
}

void erledigt(int32_t id) {
  kopf(id, "antwort");
  A(",\"ok\":1}");
}

// Eine lesbare Zeile für den Seriellen Monitor
void zusammenfassung() {
  char z[24];
  zeitText(jetztUnix(), z, sizeof z);
  Serial.printf("%s  ", z);
  if (liveT != INT16_MIN) Serial.printf("%d.%02d °C %u.%u %%", liveT / 100, abs(liveT % 100), liveH / 100, liveH % 100 / 10);
  else Serial.print("Klima –");
  Serial.print("  Boden");
  for (int i = 0; i < 5; i++) {
    if (bodenSig[i] == SIG_OK && bodenP[i] != 255) Serial.printf(" %d%%", bodenP[i]);
    else Serial.print(bodenSig[i] == SIG_OFFEN ? " ?" : " –");
  }
  Serial.printf("  Leck %s  Tank %s  Live %s%s%s\n", kfg.leck ? (leckNass ? "NASS" : "ok") : "–",
                kfg.tank ? (tankWasser ? "ok" : "LEER") : "–", kfg.live ? "an" : "aus",
                warteGrund[0] ? ", " : "", warteGrund);
}

// =====================================================================
// Befehle
// =====================================================================
void messenAlles();

void hilfe() {
  Serial.println();
  Serial.println("Pflanzenlabor, Befehle (Antwort als JSON):");
  Serial.println("  status | cfg | log | messen | scan");
  Serial.println("  pumpe 1 10 [rueck]          Test: Pumpe 1 zehn Sekunden (höchstens 60)");
  Serial.println("  giessen 1                   Topf 1: ein Schluck");
  Serial.println("  giessen 1 ziel              Topf 1: Giessgang bis zur Zielfeuchte");
  Serial.println("  stopp                       alle Pumpen sofort stoppen");
  Serial.println("  live 1 | live 0             automatisch giessen an/aus");
  Serial.println("  entsperren                  Sperre nach Leck aufheben");
  Serial.println("  zeit 1765000000             Uhr stellen (Unix-Zeit, UTC)");
  Serial.println("  eichen 1 trocken|nass       aktuellen Wert als trocken / frisch gegossen");
  Serial.println("  topf 1 sensor=1 pumpe=1 auto=1 schwelle=30 ziel=80 ml=40 einwirken=20 maxtag=300");
  Serial.println("       mls=78 trocken=2150 nass=1800 name=Granatapfel");
  Serial.println("       (ml = pro Schluck, einwirken in min, maxtag in ml, mls = ml pro Sekunde x 100,");
  Serial.println("        trocken/nass = mV im trockenen und im frisch gegossenen Topf)");
  Serial.println("  set leck=1 tank=0 von=10 bis=17 leckmv=300");
  Serial.println("  werkseinstellung");
  Serial.println();
}

void scanJson(int32_t id) {
  kopf(id, "scan");
  A(",\"i2c\":[");
  int n = 0;
  for (uint8_t a = 1; a < 127; a++) {
    if ((a & 15) == 0) nebenbei();
    if (i2cDa(a)) A("%s%d", n++ ? "," : "", a);
  }
  A("]}");
}

// Werte "key=wert" auf Topf oder Konfiguration anwenden. Gibt Fehlertext oder nullptr.
const char* topfSetzen(Topf& t, int nr, const char* k, const char* v) {
  long x = atol(v);
  if (!strcmp(k, "name")) {
    size_t j = 0;
    for (const char* p = v; *p && j < sizeof t.name - 1; p++) {
      char c = *p;
      t.name[j++] = (c == '"' || c == '\\' || (uint8_t)c < 32) ? '_' : c;
    }
    t.name[j] = 0;
  }
  else if (!strcmp(k, "sensor"))   t.sensor = x ? 1 : 0;
  else if (!strcmp(k, "pumpe"))    { if (nr == 5 && x) return "Topf 5 hat keine Pumpe"; t.pumpe = x ? 1 : 0; }
  else if (!strcmp(k, "auto"))     { if (nr == 5 && x) return "Topf 5 hat keine Pumpe"; t.autom = x ? 1 : 0; }
  else if (!strcmp(k, "schwelle")) t.schwelle = constrain(x, 0, 95);
  else if (!strcmp(k, "ziel"))     t.ziel = constrain(x, 5, 100);
  else if (!strcmp(k, "einwirken")) t.einwirkMin = constrain(x, 2, 240);
  else if (!strcmp(k, "maxtag"))   t.maxTag10 = constrain((x + 5) / 10, 1, 255);
  else if (!strcmp(k, "trocken"))  t.trocken = constrain(x, 0, 3600);
  else if (!strcmp(k, "nass"))     t.nass = constrain(x, 0, 3600);
  else if (!strcmp(k, "ml"))       t.ml = constrain(x, 1, 200);
  else if (!strcmp(k, "mls"))      t.mls = constrain(x, 0, 2000);
  else return "unbekannter Wert";
  return nullptr;
}

const char* globalSetzen(const char* k, const char* v) {
  long x = atol(v);
  if (!strcmp(k, "leck"))        kfg.leck = x ? 1 : 0;
  else if (!strcmp(k, "tank"))   kfg.tank = x ? 1 : 0;
  else if (!strcmp(k, "von"))    kfg.vonH = constrain(x, 0, 23);
  else if (!strcmp(k, "bis"))    kfg.bisH = constrain(x, 1, 24);
  else if (!strcmp(k, "leckmv")) kfg.leckMv = constrain(x, 50, 3000);
  else return "unbekannter Wert";
  return nullptr;
}

// Zerlegt "a=1 b=2". topf = nullptr: allgemeine Einstellungen.
const char* paare(char* rest, Topf* topf, int nr) {
  for (char* tok = strtok(rest, " "); tok; tok = strtok(nullptr, " ")) {
    char* gl = strchr(tok, '=');
    if (!gl) return "Format: name=wert";
    *gl = 0;
    const char* f = topf ? topfSetzen(*topf, nr, tok, gl + 1) : globalSetzen(tok, gl + 1);
    if (f) return f;
  }
  return nullptr;
}

void befehl(char* z, Quelle q) {
  int32_t id = -1;
  while (*z == ' ') z++;
  if (*z == '#') { id = atol(z + 1); while (*z && *z != ' ') z++; while (*z == ' ') z++; }
  char* ende = z + strlen(z);
  while (ende > z && (ende[-1] == ' ' || ende[-1] == '\r' || ende[-1] == '\n')) *--ende = 0;
  if (!*z) return;

  char wort[24];
  size_t n = 0;
  while (z[n] && z[n] != ' ' && n < sizeof wort - 1) { wort[n] = tolower(z[n]); n++; }
  wort[n] = 0;
  char* rest = z + n;
  while (*rest == ' ') rest++;

  if (!strcmp(wort, "hilfe") || !strcmp(wort, "?")) { if (q == SERIELL) hilfe(); erledigt(id); }
  else if (!strcmp(wort, "status")) statusJson(id);
  else if (!strcmp(wort, "cfg")) kfgJson(id);
  else if (!strcmp(wort, "log")) logJson(id);
  else if (!strcmp(wort, "scan")) scanJson(id);
  else if (!strcmp(wort, "messen")) { messenAlles(); statusJson(id); }
  else if (!strcmp(wort, "stopp")) {
    pumpeStoppen(1);
    alleGaengeBeenden("gestoppt");
    ruheBisS = laufzeitS + RUHE_NACH_STOPP_S;
    erledigt(id);
  }
  else if (!strcmp(wort, "pumpe")) {
    int nr = 0, sek = 0; char r[8] = "";
    if (sscanf(rest, "%d %d %7s", &nr, &sek, r) < 2) fehler(id, "Format: pumpe 1 10 [rueck]");
    else {
      const char* f = pumpeStarten(nr, (uint32_t)constrain(sek, 1, 60) * 1000, !strcmp(r, "rueck"), 0);
      if (f) fehler(id, f); else erledigt(id);
    }
  }
  else if (!strcmp(wort, "giessen") && strstr(rest, "ziel")) {   // "giessen 1 ziel": Giessgang bis zum Ziel
    int nr = atoi(rest);
    if (nr < 1 || nr > 4) fehler(id, "Topf 1 bis 4");
    else if (kfg.sperre) fehler(id, SPERRE[kfg.sperre]);
    else if (kfg.tank && (tankMessen(), !tankWasser)) fehler(id, "Tank leer");
    else {
      const char* f = gangStarten(nr - 1, GANG_HAND);
      if (f) fehler(id, f);
      else { livebetrieb(); erledigt(id); }               // erster Schluck sofort
    }
  }
  else if (!strcmp(wort, "giessen")) {                    // "giessen 1": ein Schluck
    int nr = atoi(rest);
    if (nr < 1 || nr > 4) fehler(id, "Topf 1 bis 4");
    else if (!kfg.topf[nr - 1].mls) fehler(id, "Pumpleistung noch nicht gemessen");
    else if (kfg.tank && (tankMessen(), !tankWasser)) fehler(id, "Tank leer");
    else {
      const char* f = pumpeStarten(nr, dosisMs(kfg.topf[nr - 1]), false, 2);
      if (f) fehler(id, f); else erledigt(id);
    }
  }
  else if (!strcmp(wort, "live")) {
    kfg.live = atoi(rest) ? 1 : 0;
    if (!kfg.live) warteGrund[0] = 0;
    kfgSpeichern(); statusFaellig = true; erledigt(id);
  }
  else if (!strcmp(wort, "entsperren")) {
    if (kfg.leck) leckMessen();
    if (kfg.leck && leckNass) fehler(id, "Lecksensor ist noch nass");
    else { kfg.sperre = 0; warnung[0] = 0; kfgSpeichern(); statusFaellig = true; erledigt(id); }
  }
  else if (!strcmp(wort, "zeit")) {
    uint32_t utc = strtoul(rest, nullptr, 10);
    if (utc < 1700000000UL) fehler(id, "Format: zeit <Unix-Zeit>");
    else {
      zeitBasis = utc; zeitBasisMs = millis();
      bool gestellt = uhrStellen(utc);
      uhrAbgleichen();
      if (!rtcGueltig) { zeitBasis = utc; zeitBasisMs = millis(); }   // ohne Uhr: weiterzählen
      statusFaellig = true;
      if (gestellt) erledigt(id); else fehler(id, "Uhr antwortet nicht, Zeit gilt bis zum Neustart");
    }
  }
  else if (!strcmp(wort, "eichen")) {
    int nr = 0; char was[10] = "";
    if (sscanf(rest, "%d %9s", &nr, was) != 2 || nr < 1 || nr > 5) fehler(id, "Format: eichen 1 trocken|nass");
    else {
      Topf& t = kfg.topf[nr - 1];
      uint16_t v = analogMittel(BODEN[nr - 1]);
      if (!strcmp(was, "trocken")) t.trocken = v;
      else if (!strcmp(was, "nass")) t.nass = v;
      else { fehler(id, "trocken oder nass"); zeileSenden(q); return; }
      kfgSpeichern(); bodenMessen(); kfgJson(id);
    }
  }
  else if (!strcmp(wort, "topf")) {
    int nr = atoi(rest);
    char* p = strchr(rest, ' ');
    if (nr < 1 || nr > 5 || !p) fehler(id, "Format: topf 1 schwelle=35 ...");
    else {
      Topf neu = kfg.topf[nr - 1];
      const char* f = paare(p + 1, &neu, nr);
      if (!f && nr <= 4 && neu.ziel <= neu.schwelle) f = "Ziel muss über der Schwelle liegen";
      if (f) fehler(id, f);
      else { kfg.topf[nr - 1] = neu; kfgSpeichern(); bodenMessen(); kfgJson(id); }
    }
  }
  else if (!strcmp(wort, "set")) {
    Konfig alt = kfg;
    const char* f = paare(rest, nullptr, 0);
    if (f) { kfg = alt; fehler(id, f); }
    else if (kfg.vonH >= kfg.bisH) { kfg = alt; fehler(id, "von muss vor bis liegen"); }
    else { kfgSpeichern(); kfgJson(id); }
  }
  else if (!strcmp(wort, "werkseinstellung")) {
    pumpeStoppen(1); alleGaengeBeenden("Werkseinstellung"); kfgStandard(); kfgSpeichern(); kfgJson(id);
  }
  else fehler(id, "unbekannter Befehl");
  zeileSenden(q);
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

void rxGeschrieben(uint16_t conn, BLECharacteristic* chr, uint8_t* d, uint16_t len) {
  (void)conn; (void)chr;
  uint8_t naechster = (befEnde + 1) % BEF_N;
  // "stopp" wirkt sofort, auch wenn der loop gerade Verlauf sendet
  const char* p = (const char*)d;
  const char* e = p + len;
  if (p < e && *p == '#') while (p < e && *p != ' ') p++;
  while (p < e && *p == ' ') p++;
  if (e - p >= 5 && !memcmp(p, "stopp", 5)) stoppSofort = true;
  if (naechster == befKopf) return;                      // voll: App wartet auf Antworten, sollte nie passieren
  uint16_t n = min(len, (uint16_t)(BEF_LEN - 1));
  memcpy(befehle[befEnde], d, n);
  befehle[befEnde][n] = 0;
  befEnde = naechster;
}

void bluetoothStarten() {
  Bluefruit.autoConnLed(false);                  // blaue LED bleibt aus (Schlafzimmer)
  Bluefruit.configPrphBandwidth(BANDWIDTH_MAX);
  Bluefruit.begin();
  Bluefruit.setTxPower(0);
  Bluefruit.setName(GERAETENAME);
  Bluefruit.Periph.setConnectCallback(beimVerbinden);
  Bluefruit.Periph.setDisconnectCallback(beimTrennen);

  bledis.setManufacturer("Adafruit");
  bledis.setModel("Feather nRF52840 Sense");
  bledis.setFirmwareRev(FW_VERSION);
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

  rxChr.setProperties(CHR_PROPS_WRITE | CHR_PROPS_WRITE_WO_RESP);
  rxChr.setPermission(SECMODE_NO_ACCESS, SECMODE_OPEN);
  rxChr.setMaxLen(BEF_LEN - 1);
  rxChr.setWriteCallback(rxGeschrieben);
  rxChr.begin();

  txChr.setProperties(CHR_PROPS_NOTIFY);
  txChr.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
  txChr.setMaxLen(244);
  txChr.begin();

  Bluefruit.Advertising.addFlags(BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE);
  Bluefruit.Advertising.addTxPower();
  Bluefruit.Advertising.addService(labService);
  Bluefruit.ScanResponse.addName();
  Bluefruit.Advertising.restartOnDisconnect(true);
  Bluefruit.Advertising.setInterval(160, 800);
  Bluefruit.Advertising.setFastTimeout(30);
  Bluefruit.Advertising.start(0);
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
  uint32_t bis = naechsteSeq;
  uint32_t erste = ersteSeq();

  uint8_t buf[244];
  buf[0] = 0x01; buf[1] = 1;
  put16(buf + 2, INTERVALL_S);
  put32(buf + 4, bootId);
  put32(buf + 8, laufzeitS);
  put32(buf + 12, erste);
  put32(buf + 16, bis);
  if (!sicherSenden(dataChr, buf, 20) || nurKopf) return;

  uint16_t mtu = Bluefruit.Connection(verbindung)->getMtu();
  uint16_t platz = min((uint16_t)(mtu - 3), (uint16_t)244);
  uint8_t  proPaket = min((platz - 6) / 4, 255);

  uint32_t seq = max((uint32_t)anfrageAb, erste);
  while (seq < bis) {
    uint8_t n = (uint8_t)min((uint32_t)proPaket, bis - seq);
    buf[0] = 0x02; buf[1] = n;
    put32(buf + 2, seq);
    for (uint8_t i = 0; i < n; i++) {
      const Wert& w = verlauf[(seq + i) % SPEICHER];
      put16(buf + 6 + i * 4, (uint16_t)w.t);
      put16(buf + 8 + i * 4, w.h);
    }
    if (!sicherSenden(dataChr, buf, 6 + n * 4)) return;
    seq += n;
  }
  buf[0] = 0x03; buf[1] = 0;
  put32(buf + 2, bis);
  sicherSenden(dataChr, buf, 6);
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
// Messen
// =====================================================================
void klimaMessen() {
  float t, h;
  shtDa = shtMessen(t, h);
  if (shtDa) {
    liveT = (int16_t)lroundf(t * 100);
    liveH = (uint16_t)lroundf(h * 100);
    summeT += t; summeH += h; anzahlMessungen++;
  } else {
    liveT = INT16_MIN; liveH = 0xFFFF;
  }
}

// Alles messen, auch Sensoren, die als "nicht verwendet" eingetragen sind (für den Test).
void messenAlles() {
  bodenMessen();
  leckMessen();
  tankMessen();
}

void zyklus() {
  klimaMessen();
  liveAktualisieren();
  bodenMessen();
  if (kfg.leck) leckMessen(); else leckNass = false;
  if (kfg.tank) tankMessen();
  livebetrieb();
  statusFaellig = true;
  zusammenfassung();
}

// =====================================================================
void setup() {
  pumpenVorbereiten();                           // zuerst: Pumpen sicher aus
  pinMode(LED_RED, OUTPUT);
  digitalWrite(LED_RED, LOW);
  pinMode(LECK_PLUS, OUTPUT); digitalWrite(LECK_PLUS, LOW);
  pinMode(TANK_PLUS, OUTPUT); digitalWrite(TANK_PLUS, LOW);
  pinMode(TANK_S, INPUT_PULLDOWN);
  analogReadResolution(12);
  for (int i = 0; i < 5; i++) { bodenP[i] = 255; bodenSig[i] = SIG_AUS; }

  Serial.begin(115200);
  for (uint32_t t0 = millis(); !Serial && millis() - t0 < 3000; ) delay(10);

  Wire.begin();
  shtErkennen();
  shtDa = shtTyp != SHT_KEINER;

  InternalFS.begin();
  if (!kfgLaden()) { kfgStandard(); kfgSpeichern(); }
  logLaden();
  uhrAbgleichen();

  bluetoothStarten();
  bootIdErzeugen();
  wdtStarten();

  letzteMs = millis();
  naechsterUhrAbgleichS = 3600;
  Serial.printf("Pflanzenlabor %s, Klimasensor: %s, Uhr: %s, Pumpen-PWM: %s\n", FW_VERSION,
                shtTyp == SHT_3X ? "SHT3x" : shtTyp == SHT_4X ? "SHT4x" : "nicht gefunden",
                rtcGueltig ? "ok" : rtcDa ? "nicht gestellt" : "nicht gefunden", pwm ? "ok" : "FEHLT");
  Serial.println("\"hilfe\" zeigt die Befehle.");
}

void loop() {
  nebenbei();
  zeitNachfuehren();

  if (laufzeitS >= naechsteMessungS) {
    naechsteMessungS = laufzeitS + MESSEN_ALLE_S;
    zyklus();
  }

  // Intervall vorbei: Klima-Mittelwert speichern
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

  // Einmal pro Stunde die Uhr lesen (millis() driftet ein wenig)
  if (laufzeitS >= naechsterUhrAbgleichS) {
    naechsterUhrAbgleichS = laufzeitS + 3600;
    uint32_t alt = zeitBasis, altMs = zeitBasisMs;
    uhrAbgleichen();
    if (!rtcGueltig && alt) { zeitBasis = alt; zeitBasisMs = altMs; }   // von der App gestellt, ohne Uhr
  }

  // Befehle aus der App
  while (befKopf != befEnde) {
    char z[BEF_LEN];
    memcpy(z, befehle[befKopf], BEF_LEN);
    befKopf = (befKopf + 1) % BEF_N;
    befehl(z, BLUETOOTH);
  }

  // Befehle vom Seriellen Monitor
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n' || c == '\r') {
      zeile[zeilenLaenge] = 0;
      if (zeilenLaenge) befehl(zeile, SERIELL);
      zeilenLaenge = 0;
    } else if (zeilenLaenge < sizeof(zeile) - 1) {
      zeile[zeilenLaenge++] = c;
    }
  }

  if (statusFaellig) {
    statusFaellig = false;
    if (verbunden() && txChr.notifyEnabled(verbindung)) { statusJson(-1); zeileSenden(BLUETOOTH); }
  }

  if (anfrageOffen) {
    anfrageOffen = false;
    verlaufSenden();
  }

  delay(20);
}
