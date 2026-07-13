#include <WiFi.h>
#include <Firebase_ESP_Client.h>
#include <DHT.h>
#include <DallasTemperature.h>
#include <OneWire.h>

// ==========================
// WIFI & FIREBASE CREDENTIALS
// ==========================
#define WIFI_SSID     "GalaxyA14"
#define WIFI_PASSWORD "KCL@123#"

#define API_KEY       "AIzaSyBblRggTOwbCjHHIJO86vVCMCFgq6ryhug"
#define DATABASE_URL  "https://biomass-boiler-dashboard-default-rtdb.firebaseio.com"

// ==========================
// PIN DEFINITIONS (README Section 3)
// ==========================
#define MHZ19_RX_PIN 16 // ESP32 RX, connect to MH-Z19C TX
#define MHZ19_TX_PIN 17 // ESP32 TX, connect to MH-Z19C RX

#define DS18B20_OUTLET_PIN 4
#define DS18B20_BLOWDOWN_PIN 14

#define DHT_PIN 25
#define DHT_TYPE DHT22 

#define MQ135_PIN 34     // Analog input only
#define TURBIDITY_PIN 35 // Analog input only

#define FLOW_PIN 27
#define RELAY_PIN 26

// ==========================
// RELAY SETTINGS
// ==========================
// Most single-channel relay modules are active LOW.
// If your relay turns ON when GPIO is HIGH, change this to false.
const bool RELAY_ACTIVE_LOW = true;

// Normally closed solenoid valve:
// Relay ON  = valve powered = valve open
// Relay OFF = valve unpowered = valve closed

// ==========================
// SENSOR OBJECTS
// ==========================
HardwareSerial mhzSerial(2);

OneWire oneWireOutlet(DS18B20_OUTLET_PIN);
DallasTemperature tempOutletSensor(&oneWireOutlet);

OneWire oneWireBlowdown(DS18B20_BLOWDOWN_PIN);
DallasTemperature tempBlowdownSensor(&oneWireBlowdown);

DHT dht(DHT_PIN, DHT_TYPE);

// ==========================
// FLOW SENSOR SETTINGS
// ==========================
const float PULSES_PER_LITRE = 450.0;
volatile unsigned long flowPulseCount = 0;

float currentFlowLmin = 0.0;
float totalBlowdownVolumeL = 0.0;
float eventBlowdownVolumeL = 0.0;

// ==========================
// ANALOG SETTINGS
// ==========================
const float ESP32_ADC_REF = 3.3;
const int ADC_MAX = 4095;

const float MQ135_VOLTAGE_FACTOR = 1.0;
const float TURBIDITY_VOLTAGE_FACTOR = 1.0;

// ==========================
// ASSUMED CONSTANTS (Configurable on dashboard, defaults here)
// ==========================
const float TG_ASSUMED = 200.0; // °C, assumed flue gas temperature
const float O2_ASSUMED = 6.0;   // %, assumed oxygen concentration
const float CO_ASSUMED = 150.0; // ppm, assumed CO value
const float MF_ASSUMED = 0.010; // simplified moisture factor
const float H_ASSUMED = 0.06;   // 6% hydrogen content as decimal
const float TFW_ASSUMED = 30.0; // °C, assumed feedwater/reference temperature
const float CP_WATER = 4.186;   // kJ/kg°C
const float FUEL_RATE_KG_PER_MIN = 0.083; // about 5 kg/hour
const float GCV_ASSUMED = 16000.0;        // kJ/kg
const float CO2_FALLBACK = 5000.0;        // ppm if CO2 sensor fails

// ==========================
// BLOWDOWN CONTROL SETTINGS (Read from Firebase /controlSettings)
// ==========================
float ctrlTurbidityTrigger = 150.0;  // NTU - valve opens above this
float ctrlTurbiditySafe = 80.0;      // NTU - valve closes below this
int   ctrlMaxBlowdownTime = 10;      // seconds
bool  ctrlManualOverride = false;     // manual override mode
bool  ctrlManualValveOpen = false;    // manual valve open/close target
unsigned long lastControlRead = 0;
const unsigned long CONTROL_READ_INTERVAL = 2000; // read every 2s

// Safety constants
const float MIN_FLOW_WHEN_OPEN_LPM = 0.15; // fault if valve open but no flow
const float MAX_EVENT_LOSS_KJ = 20.0;      // safety limit for prototype

// ==========================
// STATE VARIABLES
// ==========================
bool valveOpen = false;
unsigned long valveOpenStartTime = 0;

float eventBlowdownLossKJ = 0.0;
float totalBlowdownLossKJ = 0.0;

unsigned long lastReadTime = 0;
const unsigned long READ_INTERVAL_MS = 2000;

// ==========================
// FIREBASE OBJECTS & WATCHDOG
// ==========================
FirebaseData fbdo;
FirebaseData fbdoRead;
FirebaseAuth auth;
FirebaseConfig config;
bool firebaseReady = false;
unsigned long lastSuccessfulSync = 0;
const unsigned long RESTART_TIMEOUT = 180000; // 3 minutes

// ==========================
// FLOW INTERRUPT
// ==========================
void IRAM_ATTR flowPulseISR() { flowPulseCount++; }

// ==========================
// RELAY / VALVE CONTROL
// ==========================
void setValve(bool openValve) {
  valveOpen = openValve;

  if (RELAY_ACTIVE_LOW) {
    digitalWrite(RELAY_PIN, openValve ? LOW : HIGH);
  } else {
    digitalWrite(RELAY_PIN, openValve ? HIGH : LOW);
  }

  if (openValve) {
    valveOpenStartTime = millis();
    eventBlowdownLossKJ = 0.0;
    eventBlowdownVolumeL = 0.0;
  }
}

// ==========================
// ANALOG AVERAGING
// ==========================
int readAnalogAverage(int pin, int samples = 20) {
  long total = 0;
  for (int i = 0; i < samples; i++) {
    total += analogRead(pin);
    delay(3);
  }
  return total / samples;
}

float adcToVoltage(int adcValue, float factor) {
  float espVoltage = (adcValue * ESP32_ADC_REF) / ADC_MAX;
  return espVoltage * factor;
}

// ==========================
// MH-Z19C CO2 READING
// ==========================
int readMHZ19CO2() {
  byte command[9] = {0xFF, 0x01, 0x86, 0x00, 0x00, 0x00, 0x00, 0x00, 0x79};
  byte response[9];

  while (mhzSerial.available()) {
    mhzSerial.read();
  }

  mhzSerial.write(command, 9);
  mhzSerial.flush();

  unsigned long startTime = millis();
  int index = 0;

  while (millis() - startTime < 1000) {
    if (mhzSerial.available()) {
      response[index++] = mhzSerial.read();
      if (index == 9)
        break;
    }
  }

  if (index != 9) return -1;
  if (response[0] != 0xFF || response[1] != 0x86) return -1;

  byte checksum = 0;
  for (int i = 1; i < 8; i++) {
    checksum += response[i];
  }
  checksum = 0xFF - checksum + 1;

  if (checksum != response[8]) return -1;

  int ppm = response[2] * 256 + response[3];
  return ppm;
}

// ==========================
// TURBIDITY ESTIMATION
// ==========================
float estimateTurbidityNTU(float sensorVoltage) {
  if (sensorVoltage <= 0 || sensorVoltage > 2.5) return 0.0;
  float ntu = (2.5 - sensorVoltage) * 500.0;
  if (ntu < 0) ntu = 0.0;
  return ntu;
}

// ==========================
// FLOW CALCULATION
// ==========================
float calculateFlowRateLmin(unsigned long intervalMs, float &intervalVolumeL) {
  static unsigned long lastPulseCount = 0;

  noInterrupts();
  unsigned long currentPulses = flowPulseCount;
  interrupts();

  unsigned long intervalPulses = currentPulses - lastPulseCount;
  lastPulseCount = currentPulses;

  intervalVolumeL = (float)intervalPulses / PULSES_PER_LITRE;

  float intervalMinutes = (float)intervalMs / 60000.0;
  float flowLmin = 0.0;

  if (intervalMinutes > 0) {
    flowLmin = intervalVolumeL / intervalMinutes;
  }

  return flowLmin;
}

// ==========================
// TEMPERATURE VALIDATION
// ==========================
bool validTemperature(float t) {
  if (t == DEVICE_DISCONNECTED_C) return false;
  if (t < -40 || t > 125) return false;
  return true;
}

// ==========================
// WIFI CONNECTION
// ==========================
const char* wifiStatusToString(wl_status_t status) {
  switch (status) {
    case WL_IDLE_STATUS:     return "IDLE";
    case WL_NO_SSID_AVAIL:   return "NO_SSID_AVAIL (SSID not found - check WIFI_SSID / router in range)";
    case WL_SCAN_COMPLETED:  return "SCAN_COMPLETED";
    case WL_CONNECTED:       return "CONNECTED";
    case WL_CONNECT_FAILED:  return "CONNECT_FAILED (usually wrong password)";
    case WL_CONNECTION_LOST: return "CONNECTION_LOST";
    case WL_DISCONNECTED:    return "DISCONNECTED";
    default:                 return "UNKNOWN";
  }
}

void connectWiFi() {
  Serial.print("\n[WiFi] Connecting to: ");
  Serial.println(WIFI_SSID);

  WiFi.disconnect();
  delay(100);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  int retryCount = 0;
  while (WiFi.status() != WL_CONNECTED && retryCount < 20) {
    delay(500);
    Serial.printf(" [%d] status=%s\n", retryCount, wifiStatusToString(WiFi.status()));
    retryCount++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("[WiFi] Connected successfully!");
    Serial.print("[WiFi] IP Address: ");
    Serial.println(WiFi.localIP());
    Serial.print("[WiFi] Gateway: ");
    Serial.println(WiFi.gatewayIP());
    Serial.print("[WiFi] Signal Strength (RSSI): ");
    Serial.print(WiFi.RSSI());
    Serial.println(" dBm");
  } else {
    Serial.print("[WiFi] Connection FAILED. Final status: ");
    Serial.println(wifiStatusToString(WiFi.status()));
  }
}

// ==========================
// READ CONTROL SETTINGS
// ==========================
void readControlSettings() {
  if (!firebaseReady || !Firebase.ready()) return;
  if (millis() - lastControlRead < CONTROL_READ_INTERVAL) return;
  lastControlRead = millis();

  if (Firebase.RTDB.getJSON(&fbdoRead, "/controlSettings")) {
    FirebaseJson &json = fbdoRead.jsonObject();
    FirebaseJsonData result;

    if (json.get(result, "turbidityTrigger") && result.success) {
      ctrlTurbidityTrigger = result.to<float>();
    }
    if (json.get(result, "turbiditySafe") && result.success) {
      ctrlTurbiditySafe = result.to<float>();
    }
    if (json.get(result, "maxBlowdownTime") && result.success) {
      ctrlMaxBlowdownTime = result.to<int>();
    }
    if (json.get(result, "manualOverride") && result.success) {
      ctrlManualOverride = result.to<bool>();
    }
    if (json.get(result, "manualValveOpen") && result.success) {
      ctrlManualValveOpen = result.to<bool>();
    }
  }
}

// ==========================
// SETUP
// ==========================
void setup() {
  Serial.begin(115200);
  delay(1000);

  Serial.println();
  Serial.println("Biomass Boiler Monitoring Prototype Starting...");

  pinMode(RELAY_PIN, OUTPUT);
  setValve(false);

  pinMode(FLOW_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(FLOW_PIN), flowPulseISR, RISING);

  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);

  mhzSerial.begin(9600, SERIAL_8N1, MHZ19_RX_PIN, MHZ19_TX_PIN);

  tempOutletSensor.begin();
  tempBlowdownSensor.begin();

  dht.begin();

  connectWiFi();

  Serial.println("[Firebase] Initializing configuration...");
  config.api_key = API_KEY;
  config.database_url = DATABASE_URL;

  Serial.println("[Firebase] Signing in anonymously...");
  if (Firebase.signUp(&config, &auth, "", "")) {
    Serial.println("[Firebase] Sign-up successful.");
  } else {
    Serial.printf("[Firebase] Sign-up FAILED: %s\n", config.signer.signupError.message.c_str());
  }

  Firebase.begin(&config, &auth);
  Firebase.reconnectNetwork(true);

  firebaseReady = true;
  lastReadTime = millis();
  lastSuccessfulSync = millis();

  Serial.println("System ready.");
  Serial.println("Valve status: CLOSED");
}

// ==========================
// MAIN LOOP
// ==========================
void loop() {
  // Watchdog
  if (millis() - lastSuccessfulSync > RESTART_TIMEOUT) {
    Serial.println("\n[Watchdog] No successful sync for 3 minutes. Connection stuck. Restarting ESP32...");
    delay(1000);
    ESP.restart();
  }

  // WiFi health
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[Warning] WiFi connection lost! Reconnecting...");
    connectWiFi();
  }

  unsigned long now = millis();

  if (now - lastReadTime >= READ_INTERVAL_MS) {
    unsigned long intervalMs = now - lastReadTime;
    lastReadTime = now;

    // Read control settings first
    readControlSettings();

    // Read DHT humidity sensor
    float humidity = dht.readHumidity();
    float ambientTemp = dht.readTemperature();

    if (isnan(humidity)) humidity = -1;
    if (isnan(ambientTemp)) ambientTemp = TFW_ASSUMED;

    // Read DS18B20 sensors
    tempOutletSensor.requestTemperatures();
    tempBlowdownSensor.requestTemperatures();

    float waterOutletTemp = tempOutletSensor.getTempCByIndex(0);
    float blowdownTemp = tempBlowdownSensor.getTempCByIndex(0);

    if (!validTemperature(waterOutletTemp)) {
      waterOutletTemp = -127;
    }
    if (!validTemperature(blowdownTemp)) {
      blowdownTemp = ambientTemp;
    }

    // Read CO2 sensor
    int co2ppm = readMHZ19CO2();
    bool co2Valid = true;

    if (co2ppm < 0) {
      co2Valid = false;
      co2ppm = CO2_FALLBACK;
    }

    // Read MQ gas sensor
    int mqRaw = readAnalogAverage(MQ135_PIN);
    float mqVoltage = adcToVoltage(mqRaw, MQ135_VOLTAGE_FACTOR);

    // Read turbidity sensor
    int turbidityRaw = readAnalogAverage(TURBIDITY_PIN);
    float turbidityVoltage = adcToVoltage(turbidityRaw, TURBIDITY_VOLTAGE_FACTOR);
    float turbidityNTU = estimateTurbidityNTU(turbidityVoltage);

    // Read flow sensor
    float intervalVolumeL = 0.0;
    currentFlowLmin = calculateFlowRateLmin(intervalMs, intervalVolumeL);

    // If valve is open, integrate blowdown volume and heat loss
    if (valveOpen) {
      totalBlowdownVolumeL += intervalVolumeL;
      eventBlowdownVolumeL += intervalVolumeL;

      float deltaT = blowdownTemp - TFW_ASSUMED;
      if (deltaT < 0) deltaT = 0;

      float intervalMassKg = intervalVolumeL; // water: 1 L ≈ 1 kg
      float intervalLossKJ = intervalMassKg * CP_WATER * deltaT;

      eventBlowdownLossKJ += intervalLossKJ;
      totalBlowdownLossKJ += intervalLossKJ;
    }

    // Dashboard loss calculations
    float Ta = ambientTemp;
    float Tg = TG_ASSUMED;
    float O2 = O2_ASSUMED;
    float CO = CO_ASSUMED;
    float CO2 = (float)co2ppm;

    float L1 = (Tg - Ta) / (21.0 - O2);
    float L2 = 0.0;
    if ((CO + CO2) > 0) {
      L2 = (CO / (CO + CO2)) * 100.0;
    }
    float L3 = MF_ASSUMED * (Tg - Ta);
    float L4 = 9.0 * H_ASSUMED * (Tg - Ta) * 0.00024 * 100.0;

    // L5 as percentage during active blowdown event
    float L5 = 0.0;
    unsigned long valveOpenTimeMs = valveOpen ? (now - valveOpenStartTime) : 0;

    if (valveOpen && valveOpenTimeMs > 0) {
      float openMinutes = (float)valveOpenTimeMs / 60000.0;
      float fuelEnergyKJ = FUEL_RATE_KG_PER_MIN * openMinutes * GCV_ASSUMED;
      if (fuelEnergyKJ > 0) {
        L5 = (eventBlowdownLossKJ / fuelEnergyKJ) * 100.0;
      }
    }

    float estimatedEfficiency = 100.0 - (L1 + L2 + L3 + L4 + L5);
    if (estimatedEfficiency < 0) estimatedEfficiency = 0;
    if (estimatedEfficiency > 100) estimatedEfficiency = 100;

    // Blowdown control logic (Using Dashboard Configuration)
    String systemStatus = "NORMAL";

    if (ctrlManualOverride) {
      // MANUAL OVERRIDE CONTROL
      bool desiredState = ctrlManualValveOpen;
      if (desiredState && !valveOpen) {
        setValve(true);
        systemStatus = "MANUAL_VALVE_OPEN";
      } else if (!desiredState && valveOpen) {
        setValve(false);
        systemStatus = "MANUAL_VALVE_CLOSED";
      } else {
        systemStatus = valveOpen ? "MANUAL_VALVE_OPEN" : "MANUAL_VALVE_CLOSED";
      }
    } else {
      // AUTOMATIC TURBIDITY CONTROL
      if (!valveOpen) {
        if (turbidityNTU >= ctrlTurbidityTrigger) {
          setValve(true);
          systemStatus = "HIGH_TURBIDITY_VALVE_OPEN";
        }
      } else {
        unsigned long openTimeMs = now - valveOpenStartTime;
        bool shouldClose = false;

        if (turbidityNTU <= ctrlTurbiditySafe) {
          shouldClose = true;
          systemStatus = "TURBIDITY_SAFE_VALVE_CLOSED";
        } else if (openTimeMs >= ((unsigned long)ctrlMaxBlowdownTime * 1000)) {
          shouldClose = true;
          systemStatus = "MAX_TIME_REACHED_VALVE_CLOSED";
        } else if (openTimeMs > 3000 && currentFlowLmin < MIN_FLOW_WHEN_OPEN_LPM) {
          shouldClose = true;
          systemStatus = "NO_FLOW_FAULT_VALVE_CLOSED";
        } else if (eventBlowdownLossKJ >= MAX_EVENT_LOSS_KJ) {
          shouldClose = true;
          systemStatus = "HIGH_BLOWDOWN_LOSS_VALVE_CLOSED";
        } else {
          systemStatus = "VALVE_OPEN_BLOWDOWN_ACTIVE";
        }

        if (shouldClose) {
          setValve(false);
        }
      }
    }

    // Serial dashboard output
    Serial.println("--------------------------------------------------");
    Serial.printf("CO2 ppm: %d%s\n", co2ppm, co2Valid ? "" : " SIM/FALLBACK");
    Serial.printf("MQ Gas Raw: %d | MQ Voltage: %.3f V\n", mqRaw, mqVoltage);
    Serial.printf("Humidity: %.2f %% | Ambient Temp: %.2f C\n", humidity, ambientTemp);
    Serial.printf("Water Outlet Temp: %.2f C\n", waterOutletTemp);
    Serial.printf("Blowdown Temp: %.2f C\n", blowdownTemp);
    Serial.printf("Turbidity Raw: %d | Voltage: %.3f V | NTU Est: %.2f\n", turbidityRaw, turbidityVoltage, turbidityNTU);
    Serial.printf("Flow Rate: %.3f L/min\n", currentFlowLmin);
    Serial.printf("Valve Status: %s | Control Mode: %s\n", valveOpen ? "OPEN" : "CLOSED", ctrlManualOverride ? "MANUAL" : "AUTO");
    Serial.printf("Thresholds: Trigger=%.0f NTU, Safe=%.0f NTU, MaxTime=%ds\n", ctrlTurbidityTrigger, ctrlTurbiditySafe, ctrlMaxBlowdownTime);
    Serial.printf("Event Volume: %.3f L | Total Volume: %.3f L\n", eventBlowdownVolumeL, totalBlowdownVolumeL);
    Serial.printf("Event Loss: %.3f kJ | Total Loss: %.3f kJ\n", eventBlowdownLossKJ, totalBlowdownLossKJ);
    Serial.printf("Estimated Boiler Efficiency: %.2f %%\n", estimatedEfficiency);
    Serial.printf("System Status: %s\n", systemStatus.c_str());

    // JSON-style line for dashboard use
    Serial.print("{");
    Serial.print("\"co2\":"); Serial.print(co2ppm);
    Serial.print(",\"mqRaw\":"); Serial.print(mqRaw);
    Serial.print(",\"mqVoltage\":"); Serial.print(mqVoltage, 3);
    Serial.print(",\"humidity\":"); Serial.print(humidity, 2);
    Serial.print(",\"ambientTemp\":"); Serial.print(ambientTemp, 2);
    Serial.print(",\"waterOutletTemp\":"); Serial.print(waterOutletTemp, 2);
    Serial.print(",\"blowdownTemp\":"); Serial.print(blowdownTemp, 2);
    Serial.print(",\"turbidityRaw\":"); Serial.print(turbidityRaw);
    Serial.print(",\"turbidityVoltage\":"); Serial.print(turbidityVoltage, 3);
    Serial.print(",\"turbidityNTU\":"); Serial.print(turbidityNTU, 2);
    Serial.print(",\"flowLmin\":"); Serial.print(currentFlowLmin, 3);
    Serial.print(",\"valve\":\""); Serial.print(valveOpen ? "OPEN" : "CLOSED");
    Serial.print("\",\"eventLossKJ\":"); Serial.print(eventBlowdownLossKJ, 3);
    Serial.print(",\"totalLossKJ\":"); Serial.print(totalBlowdownLossKJ, 3);
    Serial.print(",\"L1\":"); Serial.print(L1, 3);
    Serial.print(",\"L2\":"); Serial.print(L2, 5);
    Serial.print(",\"L3\":"); Serial.print(L3, 3);
    Serial.print(",\"L4\":"); Serial.print(L4, 3);
    Serial.print(",\"L5\":"); Serial.print(L5, 3);
    Serial.print(",\"efficiency\":"); Serial.print(estimatedEfficiency, 2);
    Serial.print(",\"status\":\""); Serial.print(systemStatus);
    Serial.println("\"}");

    // Send to Firebase
    if (firebaseReady && Firebase.ready()) {
      bool success = true;
      
      if (ambientTemp != TFW_ASSUMED) {
        if (!Firebase.RTDB.setFloat(&fbdo, "/sensorData/temperature", ambientTemp)) success = false;
      }
      if (humidity != -1) {
        if (!Firebase.RTDB.setFloat(&fbdo, "/sensorData/humidity", humidity)) success = false;
      }
      if (!Firebase.RTDB.setInt(&fbdo, "/sensorData/gasValue", mqRaw)) success = false;
      
      if (waterOutletTemp != -127.0) {
        if (!Firebase.RTDB.setFloat(&fbdo, "/sensorData/waterOutletTemp", waterOutletTemp)) success = false;
      }
      if (blowdownTemp != ambientTemp) {
        if (!Firebase.RTDB.setFloat(&fbdo, "/sensorData/blowdownTemp", blowdownTemp)) success = false;
      }

      if (co2ppm != CO2_FALLBACK) {
        if (!Firebase.RTDB.setInt(&fbdo, "/sensorData/co2ppm", co2ppm)) success = false;
      }

      if (!Firebase.RTDB.setFloat(&fbdo, "/sensorData/blowdownFlowRate", currentFlowLmin)) success = false;
      if (!Firebase.RTDB.setFloat(&fbdo, "/sensorData/turbidity", turbidityVoltage)) success = false;
      if (!Firebase.RTDB.setFloat(&fbdo, "/sensorData/blowdownHeatLoss", L5)) success = false;
      if (!Firebase.RTDB.setBool(&fbdo, "/sensorData/valveStatus", valveOpen)) success = false;
      if (!Firebase.RTDB.setTimestamp(&fbdo, "/sensorData/serverTime")) success = false;
      if (!Firebase.RTDB.setInt(&fbdo, "/sensorData/lastUpdated", (int)(millis() / 1000))) success = false;
      if (!Firebase.RTDB.setInt(&fbdo, "/sensorData/rssi", WiFi.RSSI())) success = false;

      if (success) {
        Serial.println("Cloud Sync: [DONE]");
        lastSuccessfulSync = millis();
      } else {
        Serial.printf("Cloud Sync: [FAILED] - %s\n", fbdo.errorReason().c_str());
      }
    } else {
      Serial.println("Cloud Sync: [ERROR - Firebase Not Ready]");
    }
  }
}