#pragma once
#include <Arduino.h>

#pragma pack(push,1) // Avoid the compiler to do padding between members for alignment purposes

#define MAX_WINDOWS 1  // Each repeater node controls one window

// One entry in the window records section of GatewayPayload.
struct WindowRecord {
    uint8_t windowIndex; // 1-based
    uint8_t windowAngle; // degrees: 0-90
    uint8_t flags;       // bit 0 = manual override
};

// Wire format sent to Cibicom (matches LoRaWAN uplink spec):
//   Byte 0:    roomId       (uint8)
//   Bytes 1-2: co2          (uint16 big-endian, ppm)
//   Bytes 3-4: temperature  (int16 big-endian, °C * 10)
//   Bytes 5-6: humidity     (uint16 big-endian, % * 10)
//   Byte 7:    battery      (uint8, %)
//   Byte 8:    windowCount  (uint8, must be > 0)
//   Bytes 9+:  window records, 3 bytes each
struct GatewayPayload {
    uint8_t      roomId;
    uint16_t     co2;
    int16_t      temperature;
    uint16_t     humidity;
    uint8_t      battery;
    uint8_t      windowCount;
    WindowRecord windows[MAX_WINDOWS];
};

struct SensorData {
    uint16_t co2;               // ppm: 0-65535 (2 Bytes)
    int16_t temperature;        // in °C * 10: (e.g. -10.5°C would be represented as -105, 25.3°C as 253) (2 Bytes)
    uint16_t humidity;          // in % * 10: (e.g. 50% would be represented as 500) (2 Bytes)
    uint8_t battery;            // in %: 0-100 (1 Byte)
};

// Cibicom downlink wire format (3 bytes):
//   commandType: 0 = sync, 1 = window actuation
//   actuatorId:  target node address on the LoRa P2P mesh
//   windowAngle: desired window angle in degrees (0-90), ignored for sync commands
struct GatewayCommand {
    uint8_t commandType;
    uint8_t actuatorId;
    uint8_t windowAngle;
};

#pragma pack(pop)

// Type alias matching the diagram naming convention
// CIBICOM (LoRaWAN) <=> Commands
using LoRaWANCommand_t = GatewayCommand;
// Hex-encoded payload string sent to / received from Cibicom
using LoRaWANPacket_t = String;
// LoRaPacket is aliased in NetworkStack.h after Packet is defined
