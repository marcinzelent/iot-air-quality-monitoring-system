/**
 * iBeacon Sensor Node — MQ135/MQ2 + DHT22
 *
 * Reads CO2 (MQ135/MQ2 analog) and temperature (DHT22), packs them into the
 * iBeacon major/minor fields, advertises for ~500 ms, then deep-sleeps 100 s.
 *
 * iBeacon payload:
 *   major (uint16_t) = CO2 in ppm  (mapped from 12-bit ADC, 400–5000 ppm range)
 *   minor (uint16_t) = temperature × 10, cast from int16_t  (e.g. 22.5°C → 225)
 *
 * Humidity is available from the DHT22 but cannot fit in the remaining iBeacon
 * fields without a protocol change. It is logged to serial for now.
 *
 * @author https://github.com/h2zero/NimBLE-Arduino/blob/master/examples/NimBLE_iBeacon/NimBLE_iBeacon.ino
 */

#include <Arduino.h>
#include "sys/time.h"
#include "esp_sleep.h"
#include <NimBLEDevice.h>
#include <NimBLEBeacon.h>
#include <DHTesp.h>

// ================================
// Configuration
// ================================
#define GPIO_DEEP_SLEEP_DURATION 30  // seconds between wake-ups
#define BEACON_ADVERTISING_TIME  160  // iBeacon advertising interval units (~100 ms)

#define MQ_PIN  35  // MQ135/MQ2 analog output (ADC1_CH6 — stable on ESP32)
#define DHT_PIN 14  // DHT22 data pin

const char* iBeaconUUID = "42ec58b2-9744-4c47-a9ba-642c61b86563";

// ================================
// Peripherals
// ================================
DHTesp dht;

RTC_DATA_ATTR static time_t   last;
RTC_DATA_ATTR static uint32_t bootcount;

// ================================
// Sensor reading
// ================================
void readSensor(uint16_t &outMajor, uint16_t &outMinor) {
    // MQ135/MQ2 — 12-bit ADC (0–4095) mapped to an approximate ppm range.
    // Accurate CO2 ppm requires a sensor warm-up period and a calibration curve
    // (Rs/R0 ratio). Without calibration this gives a proportional reading
    // suitable for trend detection and relative comparison.
    uint16_t raw    = analogRead(MQ_PIN);
    uint16_t co2Ppm = (uint16_t)map(raw, 0, 4095, 400, 5000); // 400 ppm = ambient baseline

    // DHT22 — temperature and humidity (DHTesp uses ESP32-optimised RMT timing)
    TempAndHumidity data = dht.getTempAndHumidity();
    float temperature = data.temperature;
    float humidity    = data.humidity;

    // Multiply by 10 to keep one decimal place in a uint16_t.
    // Receiver must cast minor back to int16_t to recover the sign.
    int16_t tempTimes10 = isnan(temperature) ? 0 : (int16_t)(temperature * 10.0f);

    outMajor = co2Ppm;
    outMinor = (uint16_t)tempTimes10;

    Serial.printf("[SENSOR] CO2: %d ppm | Temp: %.1f C | Humidity: %.1f%%\n",
                  co2Ppm, temperature, humidity);
}

// ================================
// Setup (runs once per wake cycle)
// ================================
void setup() {
    Serial.begin(115200);
    delay(500);

    // Initialise DHT22 — DHTesp uses ESP32-native RMT peripheral for reliable timing
    dht.setup(DHT_PIN, DHTesp::DHT11);
    delay(2000); // DHT22 needs 2 s after power-on before first valid reading

    // 1. Read sensors
    uint16_t co2Major, tempMinor;
    readSensor(co2Major, tempMinor);

    // 2. Boot diagnostics
    struct timeval now;
    gettimeofday(&now, NULL);
    Serial.printf("\n--- Boot %d | uptime %lds ---\n", bootcount++, now.tv_sec - last);
    last = now.tv_sec;

    // 3. Build and broadcast iBeacon
    NimBLEDevice::init("SensorNode_1");

    NimBLEBeacon beacon;
    beacon.setMajor(co2Major);
    beacon.setMinor(tempMinor);
    beacon.setSignalPower(0xC5);
    beacon.setProximityUUID(BLEUUID(iBeaconUUID));

    NimBLEAdvertisementData adData;
    adData.setFlags(0x04);
    adData.setManufacturerData(beacon.getData());

    NimBLEAdvertising* advertising = NimBLEDevice::getAdvertising();
    advertising->setAdvertisingInterval(BEACON_ADVERTISING_TIME);
    advertising->setAdvertisementData(adData);
    advertising->start();
    Serial.println("[BLE] Advertising started");
    delay(500);
    advertising->stop();

    NimBLEDevice::deinit();
    delay(50);

    // 4. Deep sleep
    Serial.printf("[SLEEP] Going to sleep for %d s\n", GPIO_DEEP_SLEEP_DURATION);
    Serial.flush();
    esp_sleep_enable_timer_wakeup(1000000ULL * GPIO_DEEP_SLEEP_DURATION);
    esp_deep_sleep_start();
}

void loop() {}
