#pragma once
#include <Arduino.h>
#include <deque>

// Gobal network constants
const int SLOT_DURATION_MS = 3000;
const int TOTAL_SLOTS = 5;
const int FRAMEDURATION_MS = SLOT_DURATION_MS * TOTAL_SLOTS;
const int MAX_HOPS = 3; // Maximum number of hops for a packet before it is discarded
const int TIME_TO_AIR_COMPENSATION_MS = 150; // Compensation time for the time it takes to transmit a packet (depends on payload size and LoRa settings)

// Avoid the compiler to do padding between members for alignment purposes
#pragma pack(1)

struct Header {
    uint16_t msgId; // Unique message ID for deduplication and tracking
    uint8_t sourceAddr; // Address of the sender node
    uint8_t destAddr; // 255 for broadcast otherwise address of the receiver node
    uint8_t ttl; // Time to live for the packet, decremented at each hop
    uint8_t packetType; // 0 = sync, 1 = uplink, 2 = downlink
    uint8_t payloadLen; // Length of the payload in bytes (max 64)
};

struct Packet {
    Header header;
    uint8_t payload[64];
};

// Diagram type alias: MESH (LoRa P2P) <=> Packets
using LoRaPacket = Packet;

class NetworkStack {
    private:
        uint8_t _myNodeId;
        long _networkTimeOffset;
        /** HIGHEST TTL WE EVER RECEIVED IN THIS NODE, SIGNALING THE DISTANCE TO THE MASTER*/
        uint8_t _nodeDistance;
        std::deque<Packet> _txQueue;
        uint16_t _msgCounter;
        uint16_t _lastSyncMsgId = 0;
        bool _isSynced = false; // Flag to initially indicate that we are not synced
        int _lastProcessedSlot = -1; // Remember the slot to avoid processing more than once per slot

        uint16_t _lastRelayMsgId[TOTAL_SLOTS];
        bool     _relaySeenFrom[TOTAL_SLOTS];

    public:
        static const uint16_t LORA_BAUDRATE = 57600;
        static const uint8_t BROADCAST_ADDR = 255; 
        static const uint8_t SYNC_CODE = 0;
        static const uint8_t UPLINK_CODE = 1;
        static const uint8_t DOWNLINK_CODE = 2;

        NetworkStack(uint8_t nodeID);

        // initialization and configuration
        void initLoRaModem(HardwareSerial &modemSerial);

        // synchronization
        void syncTime(uint32_t masterTime);
        uint32_t getCurrentNetworkTime();
        int getCurrentSlot();
        bool isMySlot();
        bool isSynced() const; 
        bool shouldTransmitNow();

        uint16_t getDownlinkQueueSize() const;

        // Queue management
        virtual void enqueuePacket(Packet packet);
        virtual void enqueueOrSwapLatest(Packet packet);
        bool hasPacketsToSend();
        Packet getNextPacketToSend();

        // Utility functions
        uint16_t generateMsgId();
        virtual void processReceivedPacket(Packet* packet);
        void hexStringToBytes(String hexString, uint8_t* byteArrayOutput, size_t byteArraySize);
        void bytesToHex(uint8_t* byteArray, size_t byteArraySize, String& hexStringOutput);
};
