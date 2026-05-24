#pragma once
#include "NetworkStack.h"
#include "kuznyechik_ctr.h"

class SecureNetworkStack : public NetworkStack {
    private:
        uint8_t _encryptionKey[KUZNYECHIK_KEY_SIZE];


    public:

        bool encryptPayload(Packet& packet);
        bool decryptPayload(Packet* packet);
        
        SecureNetworkStack(uint8_t nodeID, const uint8_t* encryptionKey);

        // Override the base class methods to add encryption/decryption
        void enqueuePacket(Packet packet) override;
        void enqueueOrSwapLatest(Packet packet) override;
        void processReceivedPacket(Packet* packet) override;
};
