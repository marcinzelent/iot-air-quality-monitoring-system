#pragma once
#include <Arduino.h>
#include <HardwareSerial.h>

#if defined(__INTELLISENSE__)
#define TX_FAIL    0
#define TX_SUCCESS 1
#define TX_WITH_RX 2
class rn2xx3 {
public:
    rn2xx3(Stream&) {}
    String hweui()                       { return ""; }
    String sysver()                      { return ""; }
    bool   initOTAA(String, String)      { return false; }
    bool   init()                        { return false; }
    void   setDR(int)                    {}
    int    txBytes(uint8_t*, uint8_t)    { return TX_FAIL; }
    String getRx()                       { return ""; }
    String base16decode(String)          { return ""; }
};
#else
#include <rn2xx3.h>
#endif

#include "LoRaHandler.h"
#include "NetworkStack.h"

class LoRaWanHandler {
private:
    HardwareSerial* modemSerial;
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
            Serial.println("Communication with RN2xx3 unsuccessful. Power cycle the board.");
            Serial.println(hweui);
            delay(10000);
            hweui = modem.hweui();
        }

        Serial.println("DevEUI: " + hweui);
        Serial.println("RN2xx3 firmware: " + modem.sysver());
        Serial.println("Joining Cibicom via OTAA...");

        bool joinResult = modem.initOTAA(_appEui, _appKey);
        while (!joinResult) {
            Serial.println("Join failed. Retrying in 60s...");
            delay(60000);
            joinResult = modem.init();
        }

        modem.setDR(5); // Lock to DR5 (SF7BW125) after OTAA
        Serial.println("Joined Cibicom. DR locked to DR5 (SF7).");
    }

public:
    LoRaWanHandler(HardwareSerial* modemSerial, String appEui, String appKey)
        : modemSerial(modemSerial), _appEui(appEui), _appKey(appKey), modem(*modemSerial) {}

    void init(uint8_t rxPin, uint8_t txPin, uint8_t rstPin) {
        _rxQueue = xQueueCreate(1, sizeof(LoRaRXData));
        if (_rxQueue == nullptr)
            Serial.println("LoRaWAN RX Queue creation failed!");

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
        Serial.print("TX LoRaWAN: ");
        Serial.println(hexPayload);

        uint8_t bytes[64];
        uint8_t len = 0;
        for (uint8_t i = 0; i + 1 < hexPayload.length() && len < sizeof(bytes); i += 2)
            bytes[len++] = (uint8_t)strtol(hexPayload.substring(i, i + 2).c_str(), nullptr, 16);

        switch (modem.txBytes(bytes, len)) {
        case TX_FAIL:
            Serial.println("TX failed or not acknowledged");
            break;
        case TX_SUCCESS:
            Serial.println("TX acknowledged");
            break;
        case TX_WITH_RX: {
            String received = modem.getRx();
            LoRaRXData rawData{};
            strncpy(rawData.hexPayload, received.c_str(), sizeof(rawData.hexPayload) - 1);
            xQueueOverwrite(_rxQueue, &rawData);
            Serial.println("TX acknowledged + downlink received: " + modem.base16decode(received));
            break;
        }
        default:
            Serial.println("Unknown TX response");
            break;
        }
    }
};
