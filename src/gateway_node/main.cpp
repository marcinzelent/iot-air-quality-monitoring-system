#include <Arduino.h>
#include <HardwareSerial.h>
#include "NetworkStack.h"
#include "PayloadTypes.h"
#include "LoRaWanHandler.h"
#include "LoRaHandler.h"
#include "GatewayManager.h"

// ================================
// Hardware pins
// ================================
#define LORAWAN_RX_PIN  18   // UART1 — RN2xx3 LoRaWAN modem
#define LORAWAN_TX_PIN  19
#define LORAWAN_RST_PIN 23

#define LORA_RX_PIN  16      // UART2 — RN2483 LoRa P2P modem
#define LORA_TX_PIN  17
#define LORA_RST_PIN 22

// ================================
// LoRaWAN credentials (Cibicom OTAA)
// ================================
#define LORAWAN_APP_EUI "BE7A0000000016A0"
#define LORAWAN_APP_KEY "4E2208D19C51D10C2E830A91BA17AD3B"

// ================================
// Constants
// ================================
const uint8_t  GATEWAY_ID                 = 0;
const uint32_t GATEWAY_LOOP_INTERVAL_MS   = 250;
const uint32_t SYNC_BROADCAST_INTERVAL_MS = FRAMEDURATION_MS;

// ================================
// State machine
// ================================
// Uplink path:   IDLE -> PROCESS_UPLINK -> TRANSMIT_UPLINK -> (TRANSMIT_DOWNLINK) -> IDLE
// Downlink path: IDLE -> PROCESS_DOWNLINK -> IDLE
// Own slot:      IDLE -> TRANSMIT_DOWNLINK (sends SYNC or cached downlink) -> IDLE
enum State {
    IDLE,
    PROCESS_UPLINK,    // LoRa P2P uplink received - decode and prepare for Cibicom
    TRANSMIT_UPLINK,   // Send uplink to Cibicom via LoRaWAN
    PROCESS_DOWNLINK,  // LoRaWAN downlink received - cache by actuator node ID
    TRANSMIT_DOWNLINK  // Send SYNC or cached downlink to mesh via LoRa P2P
};
State currentState = IDLE;

// ================================
// Peripherals
// ================================
HardwareSerial  loraWanSerial(1);
HardwareSerial  loraSerial(2);
NetworkStack    protocol(GATEWAY_ID);
LoRaWanHandler  loRaWan(&loraWanSerial, LORAWAN_APP_EUI, LORAWAN_APP_KEY);
LoRaHandler     loRa(&loraSerial, &protocol);
GatewayManager  gateway(&protocol);

// ================================
// Runtime state
// ================================
uint32_t lastGatewayLoopRunMs  = 0;
uint32_t lastSyncBroadcastMs   = 0;
bool     hasBroadcastSync      = false;

uint8_t pendingDownlinkNodeId = 0;
bool    hasPendingDownlink    = false;

// ================================
// Helpers
// ================================
static bool hasElapsed(uint32_t nowMs, uint32_t previousMs, uint32_t intervalMs) {
    return static_cast<uint32_t>(nowMs - previousMs) >= intervalMs;
}

static bool isGatewayLoRaSlot(uint32_t nowMs) {
    return ((nowMs / SLOT_DURATION_MS) % TOTAL_SLOTS) == GATEWAY_ID;
}

static void enqueueSyncPacket(uint32_t nowMs) {
    LoRaPacket p = {};
    p.header.msgId      = protocol.generateMsgId();
    p.header.sourceAddr = GATEWAY_ID;
    p.header.destAddr   = NetworkStack::BROADCAST_ADDR;
    p.header.ttl        = MAX_HOPS;
    p.header.packetType = NetworkStack::SYNC_CODE;
    p.header.payloadLen = sizeof(uint32_t);
    memcpy(p.payload, &nowMs, sizeof(uint32_t));
    protocol.enqueuePacket(p);
    lastSyncBroadcastMs = nowMs;
    hasBroadcastSync    = true;
}

static void enqueueSyncPacketIfDue(uint32_t nowMs) {
    if (!hasBroadcastSync || hasElapsed(nowMs, lastSyncBroadcastMs, SYNC_BROADCAST_INTERVAL_MS))
        enqueueSyncPacket(nowMs);
}

// ================================
// Setup
// ================================
void setup() {
    Serial.begin(115200);
    protocol.syncTime(millis()); // Gateway is TDMA master - its clock IS the network time

    // LoRaWAN initialises first so its RST pulse does not disturb the P2P modem
    loRaWan.init(LORAWAN_RX_PIN, LORAWAN_TX_PIN, LORAWAN_RST_PIN);
    loRa.init(LORA_RX_PIN, LORA_TX_PIN, LORA_RST_PIN);

    Serial.println("[GATEWAY] Started. State: IDLE");
}

// ================================
// Main loop
// ================================
void loop() {
    delay(10); // Yield to FreeRTOS background tasks (LoRa listener, LoRaWAN)

    const uint32_t nowMs = millis();
    if (!hasElapsed(nowMs, lastGatewayLoopRunMs, GATEWAY_LOOP_INTERVAL_MS))
        return;
    lastGatewayLoopRunMs = nowMs;

    // Ensure a SYNC packet is always queued before the gateway's own slot opens
    enqueueSyncPacketIfDue(nowMs);

    // Enter transmit state when it is slot 0 and there is something to send
    if (currentState == IDLE && protocol.hasPacketsToSend() && isGatewayLoRaSlot(nowMs))
        currentState = TRANSMIT_DOWNLINK;

    switch (currentState) {

    // ── IDLE ─────────────────────────────────────────────────────────────────
    case IDLE:
        Serial.print(".");
        if (loRa.hasNewData()) {
            Serial.println("\n[IDLE] LoRa uplink received -> PROCESS_UPLINK");
            currentState = PROCESS_UPLINK;
        } else if (loRaWan.hasNewData()) {
            Serial.println("\n[IDLE] LoRaWAN downlink received -> PROCESS_DOWNLINK");
            currentState = PROCESS_DOWNLINK;
        }
        break;

    // ── PROCESS_UPLINK ───────────────────────────────────────────────────────
    // Decode the incoming LoRaPacket, build the Cibicom wire-format payload,
    // and check whether a cached downlink is waiting for this node.
    case PROCESS_UPLINK: {
        Serial.println("[PROCESS_UPLINK]");
        LoRaRXData raw;
        loRa.getNewData(&raw);

        LoRaPacket rxPacket = {};
        protocol.hexStringToBytes(String(raw.hexPayload), (uint8_t*)&rxPacket, sizeof(LoRaPacket));
        protocol.processReceivedPacket(&rxPacket);

        Serial.printf("  src=%d dst=%d type=%d len=%d\n",
            rxPacket.header.sourceAddr, rxPacket.header.destAddr,
            rxPacket.header.packetType, rxPacket.header.payloadLen);

        if (rxPacket.header.packetType == NetworkStack::UPLINK_CODE) {
            // handleUplinkPacket deduplicates and enqueues internally if new.
            // We always check for a pending downlink — node is awake even on duplicate.
            bool isNew = gateway.handleUplinkPacket(rxPacket);

            if (gateway.hasDownlinkForNode(rxPacket.header.sourceAddr)) {
                pendingDownlinkNodeId = rxPacket.header.sourceAddr;
                hasPendingDownlink    = true;
            }

            if (isNew || hasPendingDownlink)
                currentState = TRANSMIT_UPLINK;
            else
                currentState = IDLE; // duplicate + no pending downlink = nothing to do
        } else {
            currentState = IDLE;
        }
        break;
    }

    // ── TRANSMIT_UPLINK ──────────────────────────────────────────────────────
    // Forward the staged payload to Cibicom. If the ACK window contains a downlink
    // the LoRaWanHandler deposits it in its RX queue automatically (TX_WITH_RX).
    // After TX, wait for the slot midpoint before sending the mesh downlink reply.
    case TRANSMIT_UPLINK: {
        Serial.println("[TRANSMIT_UPLINK]");
        if (gateway.hasUplinkToSend()) {
            LoRaWANPacket_t payload = gateway.dequeueUplink();
            Serial.printf("  Forwarding to Cibicom: %s\n", payload.c_str());
            loRaWan.transmit(payload); // blocks until ACK; TX_WITH_RX feeds the RX queue
        }

        if (hasPendingDownlink) {
            // Wait until the second half of the current TDMA slot so the actuator
            // node's receiver is ready after completing its own transmission.
            int      slot    = protocol.getCurrentSlot();
            uint32_t midTime = protocol.getSlotMidTime((uint8_t)slot);
            while ((protocol.getCurrentNetworkTime() % FRAMEDURATION_MS) < midTime)
                delay(10);

            LoRaPacket dlPacket = gateway.getDownlinkForNode(pendingDownlinkNodeId);
            protocol.enqueuePacket(dlPacket);
            hasPendingDownlink = false;

            Serial.printf("  Downlink queued for node %d after slot midpoint\n", pendingDownlinkNodeId);
            currentState = TRANSMIT_DOWNLINK;
        } else {
            currentState = IDLE;
        }
        break;
    }

    // ── PROCESS_DOWNLINK ─────────────────────────────────────────────────────
    // A LoRaWANCommand_t has arrived from Cibicom. Cache it by actuator node ID.
    // It will be delivered on that node's next uplink via the midpoint wait above.
    case PROCESS_DOWNLINK: {
        Serial.println("[PROCESS_DOWNLINK]");
        LoRaRXData raw;
        loRaWan.getNewData(&raw);

        uint8_t rawBytes[sizeof(LoRaWANCommand_t)] = {};
        protocol.hexStringToBytes(String(raw.hexPayload), rawBytes, sizeof(rawBytes));

        LoRaWANCommand_t cmd = {};
        memcpy(&cmd, rawBytes, sizeof(LoRaWANCommand_t));
        Serial.printf("  cmd type=%d actuatorId=%d angle=%d\n",
            cmd.commandType, cmd.actuatorId, cmd.windowAngle);

        gateway.cacheDownlinkPacket(cmd);
        currentState = IDLE;
        break;
    }

    // ── TRANSMIT_DOWNLINK ────────────────────────────────────────────────────
    // Send the next packet from the TX queue over LoRa P2P.
    // Used for SYNC broadcasts (own slot 0) and cached downlink replies.
    case TRANSMIT_DOWNLINK: {
        Serial.println("[TRANSMIT_DOWNLINK]");
        LoRaPacket txPacket = protocol.getNextPacketToSend();

        // Refresh timestamp in SYNC packets at the moment of actual TX to
        // minimise clock drift introduced by queue latency.
        if (txPacket.header.packetType == NetworkStack::SYNC_CODE) {
            uint32_t refreshedTime = millis();
            memcpy(txPacket.payload, &refreshedTime, sizeof(uint32_t));
            Serial.println("  [SYNC] Timestamp refreshed: " + String(refreshedTime));
        }

        uint8_t totalLen = sizeof(Header) + txPacket.header.payloadLen;
        String hexData;
        protocol.bytesToHex((uint8_t*)&txPacket, totalLen, hexData);
        Serial.printf("  TX %d bytes: %s\n", totalLen, hexData.c_str());
        loRa.transmit(hexData);
        currentState = IDLE;
        break;
    }

    default:
        break;
    }
}
