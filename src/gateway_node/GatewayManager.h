#pragma once
#include <Arduino.h>
#include <queue>
#include "NetworkStack.h"
#include "PayloadTypes.h"

#define MAX_NODES_IN_NETWORK 128

class GatewayManager {
private:
    NetworkStack* _protocol;

    // Per-node downlink cache: stores a pending GatewayCommand for each actuator node,
    // delivered on that node's next uplink (in the TDMA slot midpoint window).
    LoRaPacket _downlinkCache[MAX_NODES_IN_NETWORK];
    bool       _cacheOccupied[MAX_NODES_IN_NETWORK];

    // Per-node deduplication cache: stores the last seen msgId for each source node.
    // Packets with the same (sourceAddr, msgId) pair are dropped before Cibicom upload.
    // msgId encoding: high byte = nodeId, low byte = 8-bit counter (wraps at 256).
    uint16_t _lastMsgId[MAX_NODES_IN_NETWORK];
    bool     _seenFromNode[MAX_NODES_IN_NETWORK];

    // LoRaWAN uplink TX queue: payloads that passed deduplication, waiting to be sent
    // to Cibicom. A queue rather than a single slot handles the edge case where a
    // duplicate uplink arrives while a real uplink is already staged.
    std::queue<LoRaWANPacket_t> _uplinkQueue;

    // Build the 12-byte Cibicom wire format from a SensorData payload.
    // Format: [roomId, co2H, co2L, tempH, tempL, humH, humL, battery,
    //          winCount=1, winIdx=srcAddr, angle=0, flags=0]
    LoRaWANPacket_t buildLoRaWanHexPayload(uint8_t srcAddr, const uint8_t* raw, uint8_t len) {
        SensorData data = {};
        memcpy(&data, raw, min((size_t)len, sizeof(SensorData)));

        uint8_t out[12];
        out[0]  = srcAddr;
        out[1]  = (data.co2 >> 8) & 0xFF;
        out[2]  = data.co2 & 0xFF;
        out[3]  = (data.temperature >> 8) & 0xFF;
        out[4]  = data.temperature & 0xFF;
        out[5]  = (data.humidity >> 8) & 0xFF;
        out[6]  = data.humidity & 0xFF;
        out[7]  = data.battery;
        out[8]  = 1;       // window count — must be >= 1 for Cibicom to accept
        out[9]  = srcAddr; // window index = node ID placeholder
        out[10] = 0;       // window angle unknown
        out[11] = 0;       // flags: no manual override

        LoRaWANPacket_t hex;
        _protocol->bytesToHex(out, sizeof(out), hex);
        return hex;
    }

    // Wrap a GatewayCommand in a LoRaPacket addressed to cmd.actuatorId.
    LoRaPacket buildDownlinkPacket(const LoRaWANCommand_t& cmd) {
        LoRaPacket p = {};
        p.header.msgId      = _protocol->generateMsgId();
        p.header.sourceAddr = 0;
        p.header.destAddr   = cmd.actuatorId;
        p.header.ttl        = MAX_HOPS;
        p.header.packetType = NetworkStack::DOWNLINK_CODE;
        p.header.payloadLen = sizeof(LoRaWANCommand_t);
        memcpy(p.payload, &cmd, sizeof(LoRaWANCommand_t));
        return p;
    }

public:
    GatewayManager(NetworkStack* protocol) : _protocol(protocol) {
        memset(_cacheOccupied, false, sizeof(_cacheOccupied));
        memset(_seenFromNode,  false, sizeof(_seenFromNode));
        memset(_lastMsgId,     0,     sizeof(_lastMsgId));
    }

    // ── UPLINK path ───────────────────────────────────────────────────────────
    // Deduplicates the packet by (sourceAddr, msgId). If new, builds the Cibicom
    // payload and pushes it onto the LoRaWAN TX queue. Returns true if the packet
    // was new (caller should proceed to TRANSMIT_UPLINK), false if it was a duplicate.
    bool handleUplinkPacket(const LoRaPacket& p) {
        uint8_t  src   = p.header.sourceAddr;
        uint16_t msgId = p.header.msgId;

        if (_seenFromNode[src] && _lastMsgId[src] == msgId) {
            Serial.printf("[DEDUP] Dropped duplicate uplink from node %d (msgId=0x%04X)\n",
                          src, msgId);
            return false;
        }

        _seenFromNode[src] = true;
        _lastMsgId[src]    = msgId;

        _uplinkQueue.push(buildLoRaWanHexPayload(src, p.payload, p.header.payloadLen));
        Serial.printf("[GATEWAY MANAGER] Uplink from node %d queued for Cibicom (msgId=0x%04X)\n",
                      src, msgId);
        return true;
    }

    // Returns true if there is a Cibicom uplink payload waiting to be sent.
    bool hasUplinkToSend() const { return !_uplinkQueue.empty(); }

    // Pops and returns the next Cibicom uplink payload. Caller must check
    // hasUplinkToSend() first.
    LoRaWANPacket_t dequeueUplink() {
        LoRaWANPacket_t payload = _uplinkQueue.front();
        _uplinkQueue.pop();
        return payload;
    }

    // ── DOWNLINK path (Cibicom -> mesh) ───────────────────────────────────────
    // Caches the command indexed by actuator node ID. Delivered on that node's next
    // uplink via the slot midpoint wait in TRANSMIT_UPLINK.
    void cacheDownlinkPacket(const LoRaWANCommand_t& cmd) {
        if (cmd.actuatorId >= MAX_NODES_IN_NETWORK) {
            Serial.printf("[GATEWAY MANAGER] actuatorId %d out of range — dropped\n",
                          cmd.actuatorId);
            return;
        }
        _downlinkCache[cmd.actuatorId] = buildDownlinkPacket(cmd);
        _cacheOccupied[cmd.actuatorId] = true;
        Serial.printf("[GATEWAY MANAGER] Downlink cached for node %d (angle=%d)\n",
                      cmd.actuatorId, cmd.windowAngle);
    }

    bool hasDownlinkForNode(uint8_t nodeId) const {
        if (nodeId >= MAX_NODES_IN_NETWORK) return false;
        return _cacheOccupied[nodeId];
    }

    LoRaPacket getDownlinkForNode(uint8_t nodeId) {
        _cacheOccupied[nodeId] = false;
        return _downlinkCache[nodeId];
    }
};
