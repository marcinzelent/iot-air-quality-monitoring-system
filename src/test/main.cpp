/**
 * @author Matteo Nicoletti
 * 
 * testing out checking the channel activity
 */




#include <Arduino.h>
#include <NetworkStack.h>
#include "LoRaHandler.h"


#define LORA_TX_PIN 17
#define LORA_RX_PIN 16
#define LORA_CTS_PIN 5
#define LORA_RST_PIN 18


// ================================
// Lora functionality
// ================================
HardwareSerial loraSerial = HardwareSerial(2); // Use UART2 on ESP32


NetworkStack protocol = NetworkStack(0);

LoRaHandler loRa(&loraSerial, &protocol); // Pass references to the serial and protocol objects



void setup() {
    Serial.begin(115200);
    delay(500); 
    Serial.println("\n--- Start ESP32 ---\n");
    
    loRa.init(LORA_RX_PIN, LORA_TX_PIN, LORA_RST_PIN);


}

void loop() {
    delay(1000);
    bool busy = loRa.isChannnelBusy();
    Serial.println(busy ? "Channel is busy" : "Channel is free");
}