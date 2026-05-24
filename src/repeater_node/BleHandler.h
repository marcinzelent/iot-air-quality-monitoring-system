/**
 * BLE Functionality for Receiving iBeacon Data from Sensor Node
 *
 * The implementation is based on the Example from the NimBLE-Arduino library
 * @author https://github.com/h2zero/NimBLE-Arduino/blob/master/examples/BLE_Beacon_Scanner/BLE_Beacon_Scanner.ino
 * @author sxxxx
 */

#pragma once
#include <Arduino.h>
#include <NimBLEDevice.h>
#include <NimBLEAdvertisedDevice.h>
#include "NimBLEEddystoneTLM.h"
#include "NimBLEBeacon.h"

// BLE iBeacon uses big-endian format, ESP32 is little-endian, so we need to swap the byte order
#define ENDIAN_CHANGE_U16(x) ((((x) & 0xFF00) >> 8) + (((x) & 0xFF) << 8))

#define SCAN_FOREVER 0

struct BleData {
    char payload[25]; // length of iBeacon manufacturer data
};

class BLEHandler : public NimBLEScanCallbacks {
private:
    NimBLEScan* _pBLEScan;
    QueueHandle_t _dataQueue; // FreeRTOS Queue to store incoming BLE data in thread-safe way
    NimBLEUUID* _sensorSatteliteID;

    // Method is called by FreeRTOS as background task
    void onResult(const NimBLEAdvertisedDevice* advertisedDevice) override {
        // Serial.println("BLE Advertised Device found");
        // Check only for devices that have manufacturer data (iBeacon data is in the manufacturer data field)
        if (advertisedDevice->haveManufacturerData() == true) {
            std::string strManufacturerData = advertisedDevice->getManufacturerData();
            // check if the manufacturer data has the correct length and starts with Apple's company ID (0x004C) for iBeacons
            if (strManufacturerData.length() == 25 && strManufacturerData[0] == 0x00 && strManufacturerData[1] == 0x4C){
                BleData data{};
                memcpy(data.payload, 
                        strManufacturerData.data(),
                        strManufacturerData.length());
                xQueueOverwrite(_dataQueue, &data);

                NimBLEBeacon oBeacon = NimBLEBeacon();
                oBeacon.setData(reinterpret_cast<const uint8_t *>(strManufacturerData.data()), strManufacturerData.length());

                // UUID-Filter: print only if the UUID matches our target UUID
                if (oBeacon.getProximityUUID().equals(*_sensorSatteliteID)){
                    BleData data{};
                    memcpy(data.payload, 
                        strManufacturerData.data(),
                        strManufacturerData.length());
                    xQueueOverwrite(_dataQueue, &data);
                }
            }
        }
    }

public:
    BLEHandler(NimBLEUUID* targetUUID) : _sensorSatteliteID(targetUUID) {}

    /**
     * Initializes the BLE scanning functionality to run in the background and filter for iBeacons with the target UUID. 
     * Matching iBeacon data is stored in a FreeRTOS queue for thread-safe access from the main loop.
     */
    void init() {
        _dataQueue = xQueueCreate(1, sizeof(BleData)); // Queue for 1 BleData item
        if (_dataQueue == nullptr) {
            Serial.println("Queue creation failed!");
        }
        NimBLEDevice::setScanFilterMode(CONFIG_BTDM_SCAN_DUPL_TYPE_DATA_DEVICE);
        NimBLEDevice::init("Beacon-Scanner");
        _pBLEScan = NimBLEDevice::getScan();
        _pBLEScan->setScanCallbacks(this);
        _pBLEScan->setDuplicateFilter(false); // We only want one callback per cycle
        _pBLEScan->setActiveScan(false); // iBeacon data is in the advertisement
        // Scan with 100% duty cycle (interval = window)
        _pBLEScan->setInterval(100);
        _pBLEScan->setWindow(100);
        _pBLEScan->start(SCAN_FOREVER, false, true);
    }

    bool hasNewData() { return uxQueueMessagesWaiting(_dataQueue) > 0; }

    /**
     * Pushes the latest BLE data from the queue into outData, returns true if data was available, false otherwise
     */
    bool getNewData(BleData* outData) {
        return (xQueueReceive(_dataQueue, outData, 0) == pdTRUE);
    }
};