#include <Arduino.h>
#include <HardwareSerial.h>
#include "SecureNetworkStack.h"
#include "PayloadTypes.h"
#include "LoRaWanHandler.h"
#include "LoRaHandler.h"
#include "GatewayManager.h"
#include "Secrets.h"

// ================================
// Hardware pins
// ================================
#define LORAWAN_RX_PIN  18   // UART1 — RN2483 LoRaWAN modem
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
const uint32_t SYNC_BROADCAST_INTERVAL_MS = FRAMEDURATION_MS*3;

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
    TRANSMIT_DOWNLINK, // Send SYNC or cached downlink to mesh via LoRa P2P
    POLL_LORAWAN       // Send heartbeat uplink to Cibicom to open RX window for queued downlinks
};
State currentState = IDLE;

// ================================
// Peripherals
// ================================
HardwareSerial  loraWanSerial(1);
HardwareSerial  loraSerial(2);
SecureNetworkStack    protocol(GATEWAY_ID, SECRETS.key);
LoRaWanHandler  loRaWan(&loraWanSerial, &protocol, LORAWAN_APP_EUI, LORAWAN_APP_KEY);
LoRaHandler     loRa(&loraSerial, &protocol);
GatewayManager  gateway(&protocol);

// ================================
// Runtime state
// ================================
uint32_t lastGatewayLoopRunMs  = 0;
uint32_t lastSyncBroadcastMs   = 0;

bool hasNeverSynced = true; // Used to trigger an initial SYNC broadcast on startup, before the first SYNC_BROADCAST_INTERVAL_MS elapses
bool hasPolledLoraWANInCurrentTimeslot = false; // check is loRaWAN modem has completed its own SYNC with Cibicom; only then the gateway can start polling for downlinks in its slot

// ================================
// Helpers
// ================================
static bool hasElapsed(uint32_t nowMs, uint32_t previousMs, uint32_t intervalMs) {
    return static_cast<uint32_t>(nowMs - previousMs) >= intervalMs;
}

// SLOT 0 is for gateway, checking here if it's that
static bool isGatewayLoRaSlot(uint32_t nowMs) {
    return ((nowMs / SLOT_DURATION_MS) % TOTAL_SLOTS) == GATEWAY_ID;
}

static void buildSyncPacket(Packet * p, uint32_t nowMs) {
    p->header.msgId      = protocol.generateMsgId();
    p->header.sourceAddr = GATEWAY_ID;
    p->header.destAddr   = NetworkStack::BROADCAST_ADDR;
    p->header.ttl        = MAX_HOPS;
    p->header.packetType = NetworkStack::SYNC_CODE;
    p->header.payloadLen = sizeof(uint32_t);
    memcpy(p->payload, &nowMs, sizeof(uint32_t));
}


// ================================
// Setup
// ================================
void setup() {
    Serial.begin(115200);
    protocol.syncTime(millis()); // Gateway is TDMA master - its clock IS the network time
    loRa.init(LORA_RX_PIN, LORA_TX_PIN, LORA_RST_PIN);
    // LoRaWAN initialises first so its RST pulse does not disturb the P2P modem
    loRaWan.init(LORAWAN_RX_PIN, LORAWAN_TX_PIN, LORAWAN_RST_PIN);

    Serial.println("[GATEWAY] Started. State: IDLE");
}

// ================================
// Main loop
// ================================
void loop() {
    delay(10); // Yield to FreeRTOS background tasks (LoRa listener, LoRaWAN)

    const uint32_t nowMs = millis();
    lastGatewayLoopRunMs = nowMs;

    if (isGatewayLoRaSlot(nowMs) && (hasNeverSynced || hasElapsed(nowMs, lastSyncBroadcastMs, SYNC_BROADCAST_INTERVAL_MS))) {
        // IF it's gateway slot and time to sync, 
        // build and transmit directly the sync packet
        hasNeverSynced = false;
        LoRaPacket p = {};
        buildSyncPacket(&p, nowMs);
        //here we have to manually encrypt it, for other packets this happens during enqueueing
        protocol.encryptPayload(p);
        uint8_t totalLen = sizeof(Header) + p.header.payloadLen;
        String hexData;
        protocol.bytesToHex((uint8_t*)&p, totalLen, hexData);
        loRa.transmit(hexData); // SYNC is broadcast to all nodes; no ACK expected
        lastSyncBroadcastMs = nowMs;
        Serial.printf("slot=%d t=%lu net=%lu [SYNC] sent=%lu  id=%d\n",
            protocol.getCurrentSlot(), millis(), protocol.getCurrentNetworkTime(),
            nowMs, p.header.msgId);
    }

    if (protocol.shouldTransmitNow()) {
        currentState = TRANSMIT_DOWNLINK;
    } else if (protocol.getCurrentSlot() == GATEWAY_ID && !hasPolledLoraWANInCurrentTimeslot) {
        // we poll from LoRaWAN every timeslot
        currentState = POLL_LORAWAN;
        hasPolledLoraWANInCurrentTimeslot = true;
    }

    if (!protocol.isMySlot())
        hasPolledLoraWANInCurrentTimeslot = false;

    switch (currentState) {
    case IDLE:
        if (loRa.hasNewData()) {
            currentState = PROCESS_UPLINK;
        } else if (loRaWan.hasNewData()) {
            currentState = PROCESS_DOWNLINK;
        } else if (gateway.hasUplinkToSend()) {
            currentState = TRANSMIT_UPLINK;
        }
        break;

    // ── PROCESS_UPLINK ───────────────────────────────────────────────────────
    // Decode the incoming LoRaPacket, build the Cibicom wire-format payload,
    // and check whether a cached downlink is waiting for this node.
    case PROCESS_UPLINK: {
        LoRaRXData raw;
        loRa.getNewData(&raw);

        LoRaPacket rxPacket = {};
        protocol.hexStringToBytes(String(raw.hexPayload), (uint8_t*)&rxPacket, sizeof(LoRaPacket));

        if (rxPacket.header.packetType == NetworkStack::SYNC_CODE) {
            // Gateway doesn't resync from SYNC packets — it is the master, so we log this happened and we exit
            Serial.printf("slot=%d t=%lu net=%lu [RX_LORA] SYNC  rx_slot=%d rx_time=%lu  src=%d id=%d ttl=%d\n",
                protocol.getCurrentSlot(), millis(), protocol.getCurrentNetworkTime(),
                raw.receivedAtSlot, raw.receivedAtTimeMs,
                rxPacket.header.sourceAddr, rxPacket.header.msgId, rxPacket.header.ttl);
            currentState = IDLE;
            break;
        }

        protocol.processReceivedPacket(&rxPacket); // decrypts payload in-place

        static char rxKindBuf[24];
        if (rxPacket.header.packetType == NetworkStack::UPLINK_CODE) {
            SensorData sensor = {};
            memcpy(&sensor, rxPacket.payload, sizeof(SensorData));
            snprintf(rxKindBuf, sizeof(rxKindBuf), "UPLINK<-node%d", rxPacket.header.sourceAddr);
            Serial.printf("slot=%d t=%lu net=%lu [RX_LORA] %s  rx_slot=%d rx_time=%lu  src=%d id=%d ttl=%d  co2=%d temp=%.1fC hum=%.1f%% bat=%d%%\n",
                protocol.getCurrentSlot(), millis(), protocol.getCurrentNetworkTime(),
                rxKindBuf, raw.receivedAtSlot, raw.receivedAtTimeMs,
                rxPacket.header.sourceAddr, rxPacket.header.msgId, rxPacket.header.ttl,
                sensor.co2, sensor.temperature / 10.0f, sensor.humidity / 10.0f, sensor.battery);

            // handleUplinkPacket deduplicates and enqueues internally if new.
            gateway.handleUplinkPacket(rxPacket);
        } else if (rxPacket.header.packetType == NetworkStack::DOWNLINK_CODE) {
            // this happens when a downlink packet is received from another node,
            // aka when the gateway receives a retransmitted packet.
            // We simply log it here for visibility, but we don't need to do anything else with it,

            snprintf(rxKindBuf, sizeof(rxKindBuf), "DOWNLINK->node%d", rxPacket.header.destAddr);
            Serial.printf("slot=%d t=%lu net=%lu [RX_LORA] %s  rx_slot=%d rx_time=%lu  src=%d id=%d ttl=%d\n",
                protocol.getCurrentSlot(), millis(), protocol.getCurrentNetworkTime(),
                rxKindBuf, raw.receivedAtSlot, raw.receivedAtTimeMs,
                rxPacket.header.sourceAddr, rxPacket.header.msgId, rxPacket.header.ttl);
        } else {
            Serial.printf("slot=%d t=%lu net=%lu [RX_LORA] UNKNOWN  rx_slot=%d rx_time=%lu  src=%d id=%d ttl=%d\n",
                protocol.getCurrentSlot(), millis(), protocol.getCurrentNetworkTime(),
                raw.receivedAtSlot, raw.receivedAtTimeMs,
                rxPacket.header.sourceAddr, rxPacket.header.msgId, rxPacket.header.ttl);
        }

        currentState = IDLE;
        break;
    }

    // ── TRANSMIT_UPLINK ──────────────────────────────────────────────────────
    // Forward the staged payload to Cibicom. If the ACK window contains a downlink
    // the LoRaWanHandler deposits it in its RX queue automatically (TX_WITH_RX).
    case TRANSMIT_UPLINK: {
        LoRaWANPacket_t payload = gateway.dequeueUplink();

        Serial.printf("slot=%d t=%lu net=%lu [TX_WAN] payload=%s  qsize=%d\n", protocol.getCurrentSlot(), millis(), protocol.getCurrentNetworkTime(), payload.c_str(), gateway.uplinkQueueSize());

        loRaWan.transmit(payload); // blocks until ACK; TX_WITH_RX feeds the RX queue

        currentState = IDLE;
        break;
    }

    // ── PROCESS_DOWNLINK ─────────────────────────────────────────────────────
    // We just received a downlink from Cibicom via LoRaWAN. Decode it, translate it and enqueue it 
    // for LoRa broadcasting
    case PROCESS_DOWNLINK: {
        // Serial.println("[PROCESS_DOWNLINK]");
        LoRaRXData raw;
        loRaWan.getNewData(&raw);

        uint8_t rawBytes[sizeof(LoRaWANCommand_t)] = {};
        protocol.hexStringToBytes(String(raw.hexPayload), rawBytes, sizeof(rawBytes));

        LoRaWANCommand_t cmd = {};
        memcpy(&cmd, rawBytes, sizeof(LoRaWANCommand_t));

        Serial.printf("slot=%d t=%lu net=%lu [RX_WAN] type=%d actuatorId=%d angle=%d\n",
            protocol.getCurrentSlot(), millis(), protocol.getCurrentNetworkTime(),
            cmd.commandType, cmd.actuatorId, cmd.windowAngle);

        protocol.enqueuePacket(gateway.buildDownlinkPacket(cmd));
        currentState = IDLE;
        break;
    }

    // ── TRANSMIT_DOWNLINK ────────────────────────────────────────────────────
    // Send the next packet from the TX queue over LoRa.
    // Used for SYNC broadcasts (own slot 0) and cached downlink replies.
    case TRANSMIT_DOWNLINK: {
        LoRaPacket txPacket = protocol.getNextPacketToSend();

        uint8_t totalLen = sizeof(Header) + txPacket.header.payloadLen;
        String hexData;
        protocol.bytesToHex((uint8_t*)&txPacket, totalLen, hexData);

        Serial.printf("slot=%d t=%lu net=%lu [TX_LORA] src=%d dst=%d type=%d id=%d ttl=%d len=%d  qsize=%d\n",
            protocol.getCurrentSlot(), millis(), protocol.getCurrentNetworkTime(),
            txPacket.header.sourceAddr, txPacket.header.destAddr,
            txPacket.header.packetType, txPacket.header.msgId,
            txPacket.header.ttl, txPacket.header.payloadLen,
            protocol.getDownlinkQueueSize());

        loRa.transmit(hexData);

        currentState = IDLE;
        break;
    }

    // ── POLL_LORAWAN ─────────────────────────────────────────────────────────
    // Sends a minimal heartbeat uplink to Cibicom to open the LoRaWAN RX window.
    // If Cibicom has a downlink queued, it arrives as TX_WITH_RX and is deposited
    // into the LoRaWAN RX queue. The next IDLE tick picks it up as PROCESS_DOWNLINK.
    case POLL_LORAWAN: {
        // Serial.println("[POLL_LORAWAN] Polling Cibicom for queued downlinks...");
        uint8_t hb[12] = { GATEWAY_ID, 0,0, 0,0, 0,0, 0, 1, GATEWAY_ID, 0, 0 };
        String hexPayload;
        protocol.bytesToHex(hb, sizeof(hb), hexPayload);

        Serial.printf("slot=%d t=%lu net=%lu [TX_WAN][POLL] payload=%s\n", protocol.getCurrentSlot(), millis(), protocol.getCurrentNetworkTime(), hexPayload.c_str());

        loRaWan.transmit(hexPayload); // blocks ~1–3 s; TX_WITH_RX feeds LoRaWAN RX queue
        currentState = IDLE;
        break;
    }

    default:
        break;
    }
}
