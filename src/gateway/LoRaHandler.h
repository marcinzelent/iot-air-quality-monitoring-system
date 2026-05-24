#pragma once
#include <Arduino.h>
#include <HardwareSerial.h>

#include "NetworkStack.h"

#define TASK_STACK_SIZE_LORA_LISTENER 4096
#define TASK_PRIORITY_LORA_LISTENER   1
#define TASK_CORE_LORA_LISTENER       0

struct LoRaRXData {
    char     hexPayload[128];
    int      receivedAtSlot;   // TDMA slot active when this packet arrived
    uint32_t receivedAtTimeMs; // millis() timestamp of arrival
};

class LoRaHandler {
private:
    HardwareSerial* modemSerial;
    NetworkStack*   protocol;

    QueueHandle_t    _rxQueue;
    volatile bool    _isTransmitting = false;

    void backgroundListenerTask() {
        while (true) {
            if (modemSerial->available()) {
                String response = modemSerial->readStringUntil('\n');
                response.trim();
                // Serial.println("LoRa modem response: " + response +  " isTransmitting flag: " + String(_isTransmitting));
                if (response.startsWith("radio_rx")) {
                    int dataStart = response.indexOf("radio_rx") + 8;
                    String payloadStr = response.substring(dataStart);
                    payloadStr.trim();

                    LoRaRXData rawData{};
                    strncpy(rawData.hexPayload, payloadStr.c_str(), sizeof(rawData.hexPayload) - 1);
                    rawData.receivedAtSlot   = protocol->getCurrentSlot();
                    rawData.receivedAtTimeMs = millis();
                    // Serial.println("Received LoRa data: " + payloadStr);
                    xQueueOverwrite(_rxQueue, &rawData);
                     modemSerial->println("radio rx 0");
                }
                else if (response.startsWith("radio_tx_ok")) {
                    _isTransmitting = false;
                    modemSerial->println("radio rx 0");
                }
                else if (response.startsWith("radio_err") && !_isTransmitting) {
                    modemSerial->println("radio rx 0");
                }
            }
            vTaskDelay(10 / portTICK_PERIOD_MS);
        }
    }

    static void taskBridge(void* pvParameters) {
        static_cast<LoRaHandler*>(pvParameters)->backgroundListenerTask();
    }

public:
    LoRaHandler(HardwareSerial* modemSerial, NetworkStack* protocol)
        : modemSerial(modemSerial), protocol(protocol), _rxQueue(nullptr) {}

    void init(uint8_t rxPin, uint8_t txPin, uint8_t rstPin) {
        _rxQueue = xQueueCreate(1, sizeof(LoRaRXData));
        if (_rxQueue == nullptr)
            Serial.printf("slot=%d t=%lu net=%lu [ERROR] LoRa RX Queue creation failed!\n", protocol->getCurrentSlot(), millis(), protocol->getCurrentNetworkTime());

        pinMode(rstPin, OUTPUT);
        modemSerial->begin(NetworkStack::LORA_BAUDRATE, SERIAL_8N1, rxPin, txPin);

        digitalWrite(rstPin, LOW);
        delay(200);
        digitalWrite(rstPin, HIGH);
        delay(1000);
        while (modemSerial->available())
            modemSerial->read();

        protocol->initLoRaModem(*modemSerial);

        xTaskCreate(taskBridge, "LoRaListener",
                    TASK_STACK_SIZE_LORA_LISTENER, this,
                    TASK_PRIORITY_LORA_LISTENER, NULL);
    }

    bool hasNewData() {
        if (_rxQueue == nullptr) return false;
        return uxQueueMessagesWaiting(_rxQueue) > 0;
    }



    bool getNewData(LoRaRXData* outData) {
        return xQueueReceive(_rxQueue, outData, 0) == pdTRUE;
    }

    void transmit(const String& hexPayload) {
        // Serial.println("Transmitting LoRa packet: " + hexPayload + "isTransmitting flag: " + String(_isTransmitting));
        modemSerial->println("radio rxstop"); // Stop RX before TX to avoid busy response
        _isTransmitting = true;
        modemSerial->print("radio tx ");
        modemSerial->println(hexPayload);
    }
};
