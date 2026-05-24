/**
 * Repeater / Actuator Node
 *
 * Bridges BLE sensor satellites and the LoRa mesh. Receives iBeacon
 * advertisements from a nearby sensor node, packages the readings into
 * uplink packets, and forwards them toward the gateway via LoRa.
 * Also executes downlink commands (window angle) received from the gateway.
 *
 * @author https://github.com/h2zero/NimBLE-Arduino/blob/master/examples/BLE_Beacon_Scanner/BLE_Beacon_Scanner.ino
 * @author sxxxx
 */

#include <Arduino.h>
#include <HardwareSerial.h>

#include "NetworkStack.h"
#include "PayloadTypes.h"
#include "LoRaHandler.h"
#include "ActuatorHandler.h"
#include "SecureNetworkStack.h"
#include "Secrets.h"

// Uncomment to enable BLE scanning from sensor satellite nodes
#define ENABLE_BLE
#ifdef ENABLE_BLE
#include "BleHandler.h"
#endif

// ================================
// Hardware pin assignments
// ================================
#define LORA_TX_PIN   17
#define LORA_RX_PIN   16
#define LORA_RST_PIN  23

#define MOTOR_PWM_PIN  15
#define BTN_OPEN_PIN    4
#define BTN_CLOSE_PIN   5

const uint8_t  REPEATER_ID        = 1;
const uint8_t  GATEWAY_ID         = 0;
const uint32_t UPLINK_INTERVAL_MS = 10000;

// ================================
// State machine
// ================================
enum State
{
  IDLE,
  PROCESS_BLE,
  PROCESS_LORA,
  EXECUTE_COMMAND,
  PREPARE_GATEWAY_PACKET,
  READ_WINDOW_SENSOR,
  MANUAL_OVERRIDE,
  TRANSMIT_LORA
};

State currentState = IDLE;

// ================================
// Globals
// ================================
volatile bool manualOverrideTriggered = false;

GatewayCommand pendingCommand  = {};
bool           hasPendingCommand = false;

uint32_t lastUplinkMs = 0;

SensorData latestSensorData = {};
bool       hasSensorData    = false;

// ================================
// BLE — sensor satellite discovery
// ================================
#ifdef ENABLE_BLE
#define SENSOR_UUID "42ec58b2-9744-4c47-a9ba-642c61b86563"
NimBLEUUID sensorSatelliteUUID = NimBLEUUID::fromString(SENSOR_UUID);
BLEHandler ble(&sensorSatelliteUUID);
#endif

// ================================
// LoRa / protocol stack
// ================================
HardwareSerial loraSerial = HardwareSerial(2); // UART2 on ESP32

SecureNetworkStack protocol = SecureNetworkStack(REPEATER_ID, SECRETS.key);
LoRaHandler        loRa(&loraSerial, &protocol);

ActuatorHandler actuator;


void setup()
{
  Serial.begin(115200);
  Serial.println("Initializing Repeater Node " + String(REPEATER_ID));

#ifdef ENABLE_BLE
  ble.init();
#endif

  loRa.init(LORA_RX_PIN, LORA_TX_PIN, LORA_RST_PIN);
  actuator.init(MOTOR_PWM_PIN, BTN_OPEN_PIN, BTN_CLOSE_PIN);
}


void loop()
{
  delay(10); // yield to FreeRTOS scheduler; prevents watchdog resets

  // Protocol drives the TX schedule; when our slot opens, go transmit
  if (protocol.isSynced() && protocol.shouldTransmitNow()) {
    currentState = TRANSMIT_LORA;
  }

  switch (currentState)
  {
  case IDLE:
    if (loRa.hasNewData()) {
      currentState = PROCESS_LORA;
    } else if (protocol.isSynced() && ble.hasNewData()) {
      // Only accept BLE data once we are time-synced so uplinks carry a
      // valid network timestamp
      currentState = PROCESS_BLE;
    }
    break;


  case PROCESS_BLE: {
    BleData data;
    if (ble.getNewData(&data)) {
      // iBeacon payload layout (Apple spec, big-endian):
      //   bytes 20-21 → Major  (CO2 in ppm)
      //   bytes 22-23 → Minor  (temperature × 10, signed, e.g. 225 = 22.5 °C)
      uint16_t major = ((uint8_t)data.payload[20] << 8) | (uint8_t)data.payload[21];
      int16_t  minor = (int16_t)(((uint8_t)data.payload[22] << 8) | (uint8_t)data.payload[23]);

      latestSensorData.co2         = major;
      latestSensorData.temperature = minor;
      latestSensorData.humidity    = 0; // not in iBeacon advertisement
      latestSensorData.battery     = 0; // not in iBeacon advertisement
      hasSensorData = true;

      Serial.printf("slot=%d t=%lu net=%lu [RX_BLE] co2=%d ppm  temp=%.1fC\n",
          protocol.getCurrentSlot(), millis(), protocol.getCurrentNetworkTime(),
          latestSensorData.co2, latestSensorData.temperature / 10.0f);

      // Build uplink packet with the decoded sensor data
      Packet txPacket = {};
      txPacket.header.msgId      = protocol.generateMsgId();
      txPacket.header.sourceAddr = REPEATER_ID;
      txPacket.header.destAddr   = GATEWAY_ID;
      txPacket.header.ttl        = MAX_HOPS;
      txPacket.header.packetType = NetworkStack::UPLINK_CODE;
      txPacket.header.payloadLen = sizeof(SensorData);
      memcpy(txPacket.payload, &latestSensorData, sizeof(SensorData));

      // Replace any stale queued uplink — we only care about the latest reading
      protocol.enqueueOrSwapLatest(txPacket);
      lastUplinkMs = millis();
    }

    currentState = IDLE;
    break;
  }


  case PROCESS_LORA: {
    LoRaRXData rawLoRaData;
    loRa.getNewData(&rawLoRaData);

    Packet rxPacket = {};
    protocol.hexStringToBytes(String(rawLoRaData.hexPayload), (uint8_t*)&rxPacket, sizeof(Packet));

    Serial.printf("slot=%d t=%lu net=%lu [RX_LORA] rx_slot=%d rx_time=%lu  src=%d dst=%d type=%d id=%d ttl=%d len=%d\n",
        protocol.getCurrentSlot(), millis(), protocol.getCurrentNetworkTime(),
        rawLoRaData.receivedAtSlot, rawLoRaData.receivedAtTimeMs,
        rxPacket.header.sourceAddr, rxPacket.header.destAddr,
        rxPacket.header.packetType, rxPacket.header.msgId,
        rxPacket.header.ttl, rxPacket.header.payloadLen);

    // Let the protocol stack handle sequence numbers, TTL, and queue management
    protocol.processReceivedPacket(&rxPacket);

    if (rxPacket.header.packetType == NetworkStack::SYNC_CODE) {
      Serial.printf("slot=%d t=%lu net=%lu [SYNC] synced to %lu\n",
          protocol.getCurrentSlot(), millis(), protocol.getCurrentNetworkTime(),
          protocol.getCurrentNetworkTime());
    }

    if (rxPacket.header.packetType == NetworkStack::DOWNLINK_CODE) {
      bool addressedToMe = (rxPacket.header.destAddr == REPEATER_ID)
                        || (rxPacket.header.destAddr == NetworkStack::BROADCAST_ADDR);
      if (addressedToMe) {
        Serial.println("CMD ADDRESSED TO ME");
        protocol.decryptPayload(&rxPacket);
        memcpy(&pendingCommand, rxPacket.payload, sizeof(GatewayCommand));
        hasPendingCommand = true;
        currentState = EXECUTE_COMMAND;
      } else {
        currentState = IDLE;
      }
    } else {
      currentState = IDLE;
    }
    break;
  }


  case EXECUTE_COMMAND: {
    Serial.println("[EXECUTE_COMMAND]");
    if (hasPendingCommand) {
      Serial.printf("  commandType=%d actuatorId=%d windowAngle=%d\n",
          pendingCommand.commandType, pendingCommand.actuatorId, pendingCommand.windowAngle);
      actuator.setWindowAngle(pendingCommand.windowAngle);
      hasPendingCommand = false;
    }
    currentState = IDLE;
    break;
  }


  case TRANSMIT_LORA: {
    Packet txPacket = protocol.getNextPacketToSend();

    if (txPacket.header.packetType == NetworkStack::SYNC_CODE) {
      // Refresh the network timestamp just before forwarding so downstream
      // nodes receive the most accurate time reference
      uint32_t refreshedTime = protocol.getCurrentNetworkTime();
      memcpy(txPacket.payload, &refreshedTime, sizeof(uint32_t));
      protocol.encryptPayload(txPacket);
    }

    uint8_t totalLength = sizeof(Header) + txPacket.header.payloadLen;
    String hexData;
    protocol.bytesToHex((uint8_t*)&txPacket, totalLength, hexData);

    // Build a human-readable TX label for the log line
    static char txKindBuf[20];
    const char* txKind;
    if (txPacket.header.packetType == NetworkStack::SYNC_CODE) {
        txKind = "FWD:SYNC";
    } else if (txPacket.header.packetType == NetworkStack::DOWNLINK_CODE) {
        snprintf(txKindBuf, sizeof(txKindBuf), "FWD:DOWNLINK->%d", txPacket.header.destAddr);
        txKind = txKindBuf;
    } else if (txPacket.header.sourceAddr == REPEATER_ID) {
        txKind = "OWN:BLE";
    } else {
        snprintf(txKindBuf, sizeof(txKindBuf), "FWD:UPLINK<-%d", txPacket.header.sourceAddr);
        txKind = txKindBuf;
    }

    Serial.printf("slot=%d t=%lu net=%lu [TX_LORA] %s  src=%d dst=%d type=%d id=%d ttl=%d len=%d  qsize=%d\n",
        protocol.getCurrentSlot(), millis(), protocol.getCurrentNetworkTime(),
        txKind,
        txPacket.header.sourceAddr, txPacket.header.destAddr,
        txPacket.header.packetType, txPacket.header.msgId,
        txPacket.header.ttl, txPacket.header.payloadLen,
        protocol.getDownlinkQueueSize());

    loRa.transmit(hexData);

    currentState = IDLE;
    break;
  }

  default:
    break;
  }
}
