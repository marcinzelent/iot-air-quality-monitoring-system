#pragma once
#include <Arduino.h>
#include <queue>
#include "NetworkStack.h"
#include "PayloadTypes.h"

#define MAX_NODES_IN_NETWORK 128

class GatewayManager {
private:
    NetworkStack* _protocol;

    // Per-node deduplication: drop packets whose msgId is not newer than the last accepted one.
    // _seenFromNode is required as a separate flag because _lastMsgId is initialised to 0,
    // which is also a valid first msgId — without it the very first packet from any node
    // would be falsely dropped.
    uint16_t _lastMsgId[MAX_NODES_IN_NETWORK];
    bool     _seenFromNode[MAX_NODES_IN_NETWORK];

    // LoRaWAN uplink TX queue: payloads that passed deduplication, waiting to be sent
    // to Cibicom. A queue rather than a single slot handles the edge case where a
    // duplicate uplink arrives while a real uplink is already staged.
    std::queue<LoRaWANPacket_t> _uplinkQueue;

    // Encode a GatewayPayload into the Cibicom LoRaWAN wire format.
    // Fixed header (9 bytes) + 3 bytes per window record.
    LoRaWANPacket_t buildLoRaWanHexPayload(const uint8_t* raw, uint8_t len) {
        GatewayPayload data = {};
        memcpy(&data, raw, min((size_t)len, sizeof(GatewayPayload)));

        uint8_t winCount = min((int)data.windowCount, MAX_WINDOWS);
        uint8_t outLen   = 9 + winCount * 3;
        uint8_t out[9 + MAX_WINDOWS * 3];

        out[0] = 1; //data.roomId;
        out[1] = (data.co2 >> 8) & 0xFF;
        out[2] = data.co2 & 0xFF;
        out[3] = (data.temperature >> 8) & 0xFF;
        out[4] = data.temperature & 0xFF;
        out[5] = (data.humidity >> 8) & 0xFF;
        out[6] = data.humidity & 0xFF;
        out[7] = data.battery;
        out[8] = winCount;

        for (uint8_t i = 0; i < winCount; i++) {
            out[9 + i * 3]     = data.windows[i].windowIndex;
            out[9 + i * 3 + 1] = data.windows[i].windowAngle;
            out[9 + i * 3 + 2] = data.windows[i].flags & 0x01;
        }

        LoRaWANPacket_t hex;
        _protocol->bytesToHex(out, outLen, hex);
        return hex;
    }


public:
    GatewayManager(NetworkStack* protocol) : _protocol(protocol) {
        memset(_seenFromNode,  false, sizeof(_seenFromNode));
        memset(_lastMsgId,     0,     sizeof(_lastMsgId));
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

    
    // ── UPLINK path ───────────────────────────────────────────────────────────
    // Deduplicates the packet by (sourceAddr, msgId). If new, builds the Cibicom
    // payload and pushes it onto the LoRaWAN TX queue. Returns true if the packet
    // was new (caller should proceed to TRANSMIT_UPLINK), false if it was a duplicate.
    bool handleUplinkPacket(const LoRaPacket& p) {
        uint8_t  src   = p.header.sourceAddr;
        uint16_t msgId = p.header.msgId;

        if (_seenFromNode[src] && _lastMsgId[src] >= msgId) {
            Serial.printf("[DEDUP] Dropped duplicate uplink from node %d (msgId=0x%04X)\n",
                          src, msgId);
            return false;
        }

        _seenFromNode[src] = true;
        _lastMsgId[src]    = msgId;

        _uplinkQueue.push(buildLoRaWanHexPayload(p.payload, p.header.payloadLen));
        // Serial.printf("[GATEWAY MANAGER] Uplink from node %d queued for Cibicom (msgId=0x%04X)\n",
        //               src, msgId);
        return true;
    }


    bool hasUplinkToSend() const { return !_uplinkQueue.empty(); }
    uint16_t uplinkQueueSize() const { return (uint16_t)_uplinkQueue.size(); }

    // Pops and returns the next Cibicom uplink payload. Caller must check
    // hasUplinkToSend() first.
    LoRaWANPacket_t dequeueUplink() {
        LoRaWANPacket_t payload = _uplinkQueue.front();
        _uplinkQueue.pop();
        return payload;
    }


};
