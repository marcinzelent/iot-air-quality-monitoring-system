#pragma once
#include <Arduino.h>
#include <HardwareSerial.h>
#include <rn2xx3.h>

#include "LoRaHandler.h"
#include "NetworkStack.h"

class LoRaWanHandler {
private:
    HardwareSerial* modemSerial;
    NetworkStack*   _protocol; // we keep a pointer to the LoRa mesh network protocol here, but just for logging purposes 
    String          _appEui;
    String          _appKey;
    rn2xx3          modem;
    QueueHandle_t   _rxQueue = nullptr;

    void reset(uint8_t rstPin) {
        pinMode(rstPin, OUTPUT);
        digitalWrite(rstPin, LOW);
        delay(100);
        digitalWrite(rstPin, HIGH);
        delay(100);
        modemSerial->flush();
    }

    void initializeRadio(uint8_t rstPin) {
        reset(rstPin);

        String hweui = modem.hweui();
        while (hweui.length() != 16) {
            Serial.printf("slot=%d t=%lu net=%lu [ERROR] Communication with RN2xx3 unsuccessful. Power cycle the board. hweui=%s\n", _protocol->getCurrentSlot(), millis(), _protocol->getCurrentNetworkTime(), hweui.c_str());
            delay(10000);
            hweui = modem.hweui();
        }

        // Serial.println("DevEUI: " + hweui);
        // Serial.println("RN2xx3 firmware: " + modem.sysver());
        // Serial.println("Joining Cibicom via OTAA...");

        bool joinResult = modem.initOTAA(_appEui, _appKey);
        while (!joinResult) {
            Serial.printf("slot=%d t=%lu net=%lu [ERROR] LoRaWAN join failed. Retrying in 60s...\n", _protocol->getCurrentSlot(), millis(), _protocol->getCurrentNetworkTime());
            for (int i = 0; i < 60; i++) delay(1000); // yield each second to feed watchdog
            joinResult = modem.init();
        }

        modem.setDR(5); // Lock to DR5 (SF7BW125) after OTAA
        // Serial.println("Joined Cibicom. DR locked to DR5 (SF7).");
    }

public:
    LoRaWanHandler(HardwareSerial* modemSerial, NetworkStack* protocol, String appEui, String appKey)
        : modemSerial(modemSerial), _protocol(protocol), _appEui(appEui), _appKey(appKey), modem(*modemSerial) {}

    void init(uint8_t rxPin, uint8_t txPin, uint8_t rstPin) {
        _rxQueue = xQueueCreate(1, sizeof(LoRaRXData));
        if (_rxQueue == nullptr)
            Serial.printf("slot=%d t=%lu net=%lu [ERROR] LoRaWAN RX Queue creation failed!\n", _protocol->getCurrentSlot(), millis(), _protocol->getCurrentNetworkTime());

        modemSerial->begin(NetworkStack::LORA_BAUDRATE, SERIAL_8N1, rxPin, txPin);
        initializeRadio(rstPin);
    }

    bool hasNewData() {
        if (_rxQueue == nullptr) return false;
        return uxQueueMessagesWaiting(_rxQueue) > 0;
    }

    bool getNewData(LoRaRXData* outData) {
        return xQueueReceive(_rxQueue, outData, 0) == pdTRUE;
    }

    void transmit(const String& hexPayload) {
        // Serial.print("TX LoRaWAN: ");
        // Serial.println(hexPayload);

        uint8_t bytes[64];
        uint8_t len = 0;
        for (uint8_t i = 0; i + 1 < hexPayload.length() && len < sizeof(bytes); i += 2)
            bytes[len++] = (uint8_t)strtol(hexPayload.substring(i, i + 2).c_str(), nullptr, 16);

        switch (modem.txBytes(bytes, len)) {
        case TX_FAIL:
            Serial.printf("slot=%d t=%lu net=%lu [ERROR] LoRaWAN TX failed or not acknowledged\n", _protocol->getCurrentSlot(), millis(), _protocol->getCurrentNetworkTime());
            break;
        case TX_SUCCESS:
            // Serial.println("TX acknowledged");
            break;
        case TX_WITH_RX: {
            String received = modem.getRx();
            LoRaRXData rawData{};
            strncpy(rawData.hexPayload, received.c_str(), sizeof(rawData.hexPayload) - 1);
            xQueueOverwrite(_rxQueue, &rawData);
            // Serial.println("TX acknowledged + downlink received: " + modem.base16decode(received));
            break;
        }
        default:
            Serial.printf("slot=%d t=%lu net=%lu [ERROR] LoRaWAN unknown TX response\n", _protocol->getCurrentSlot(), millis(), _protocol->getCurrentNetworkTime());
            break;
        }
    }
};
