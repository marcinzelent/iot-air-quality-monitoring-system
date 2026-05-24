#pragma once
#include <Arduino.h>
#include <HardwareSerial.h>

#include "NetworkStack.h"

// ================================
// FreeRTOS Configuration
// ================================
#define TASK_STACK_SIZE_LORA_LISTENER 4096
#define TASK_PRIORITY_LORA_LISTENER 1
#define TASK_CORE_LORA_LISTENER 0

struct LoRaRXData {
    char     hexPayload[128]; // Raw data received from LoRa modem, adjust size as needed
    int      receivedAtSlot;  // TDMA slot active when this packet arrived
    uint32_t receivedAtTimeMs; // millis() timestamp of arrival
};

class LoRaHandler {
private:
    HardwareSerial* modemSerial;
    NetworkStack* protocol;

    SemaphoreHandle_t _dataMutex; // FreeRTOS Mutex to protect access to shared data structures
    QueueHandle_t _rxQueue; // FreeRTOS Queue to store incoming LoRa data in thread-safe way

    volatile bool _isTransmitting = false; // Flag to indicate if we are currently transmitting, used to avoid interrupting our own transmission

    void backgroundListenerTask() {
        while (true) {
            // Serial.print("b");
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
                    xQueueOverwrite(_rxQueue, &rawData);
                     modemSerial->println("radio rx 0");
                }
                else if (response.startsWith("radio_tx_ok")) {
                    _isTransmitting = false; // Transmission completed, we can go back to receiving
                    modemSerial->println("radio rx 0"); // Restart RX mode immediately after transmission
                }
                else if (response.startsWith("radio_err") && !_isTransmitting) {
                    // This means we received a corrupted packet, so we restart RX mode to be ready for the next one
                    modemSerial->println("radio rx 0");
                }
            }
            vTaskDelay(10 / portTICK_PERIOD_MS); // Small delay to prevent task starvation
        }
    }

    static void taskBridge(void* pvParameters) {
        LoRaHandler* handler = static_cast<LoRaHandler*>(pvParameters);
        handler->backgroundListenerTask();
    }

public:
    LoRaHandler(HardwareSerial* modemSerial, NetworkStack* protocol) : modemSerial(modemSerial), protocol(protocol) {}

    void init(uint8_t rxPin, uint8_t txPin, uint8_t rstPin){
        _rxQueue = xQueueCreate(1, sizeof(LoRaRXData)); // Queue for 1 LoRaRXData item
        if (_rxQueue == nullptr) {
            Serial.printf("slot=%d t=%lu net=%lu [ERROR] LoRa RX Queue creation failed!\n", protocol->getCurrentSlot(), millis(), protocol->getCurrentNetworkTime());
        }

        pinMode(rstPin, OUTPUT);
        modemSerial->begin(NetworkStack::LORA_BAUDRATE, SERIAL_8N1, rxPin, txPin);

        // Hard reset the LoRa modem to ensure it's in a known state
        digitalWrite(rstPin, LOW);
        delay(200);
        digitalWrite(rstPin, HIGH);
        delay(1000); // Wait for modem to boot up
        while(modemSerial->available()) {
            modemSerial->read(); // Clear any boot messages from the buffer
        }

        protocol->initLoRaModem(*modemSerial);

        while(modemSerial->available()) {
            modemSerial->read(); // Clear any boot messages from the buffer
        }


        // Start the background listener task
        xTaskCreate(
            taskBridge,                     // Task function
            "LoRaListener",                 // Name of the task
            TASK_STACK_SIZE_LORA_LISTENER,  // Stack size (adjust as needed)
            this,                           // Parameter to pass to the task (pointer to this handler)
            TASK_PRIORITY_LORA_LISTENER,    // Task priority
            NULL                            // Task handle (not needed here)
        );
    };

    bool hasNewData() { 
        if (_rxQueue == NULL) return false; // Sicherheits-Check
        return uxQueueMessagesWaiting(_rxQueue) > 0;
    }

    bool getNewData(LoRaRXData* outData) {
        return (xQueueReceive(_rxQueue, outData, 0) == pdTRUE);
    }

    void transmit(const String& hexPayload) {
        modemSerial->println("radio rxstop"); // Stop RX before TX to avoid busy response
        _isTransmitting = true;
        modemSerial->print("radio tx ");
        modemSerial->println(hexPayload);
    }

    void setRX(){
        modemSerial->println("radio rx 0"); // Restart RX mode immediately after transmission
    }

    uint16_t getRXQueueSize(){
        return uxQueueMessagesWaiting(_rxQueue);
    }
};