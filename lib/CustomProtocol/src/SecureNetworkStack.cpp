#include "SecureNetworkStack.h"

// Constructor calls the base class constructor and initializes the encryption key
SecureNetworkStack::SecureNetworkStack(uint8_t nodeID, const uint8_t* encryptionKey) : NetworkStack(nodeID) {
    memcpy(_encryptionKey, encryptionKey, KUZNYECHIK_KEY_SIZE);
}

bool SecureNetworkStack::encryptPayload(Packet& packet) {
    // Could add checks here to ensure payload length is within limits, etc.

    size_t messageLen = packet.header.payloadLen;

    // Buffer to hold the ciphertext (including nonce)
    uint8_t cipherText[messageLen + KUZNYECHIK_NONCE_SIZE];
    size_t cipherTextLen = 0; // -> Are we not calculating this above?
    kuznyechik_ctr_enc((const uint8_t *)packet.payload, messageLen, _encryptionKey, cipherText, &cipherTextLen);

    memcpy(packet.payload, cipherText, cipherTextLen);
    packet.header.payloadLen = cipherTextLen; // Update payload length 

    return true;
}

bool SecureNetworkStack::decryptPayload(Packet* packet) {
    if (packet->header.payloadLen > sizeof(packet->payload)) {
        Serial.println("[SECURE] Error: incompatible payload length!");
        return false;
    }

    size_t messageLen = 0;
    uint8_t decryptedPayload[64]; // Buffer to hold the decrypted payload

    int returnCode = kuznyechik_ctr_dec(packet->payload, packet->header.payloadLen, _encryptionKey, decryptedPayload, &messageLen);
    if (returnCode != 0) {
        // Decryption failed
        return false;
    }

    memcpy(packet->payload, decryptedPayload, messageLen);
    packet->header.payloadLen = messageLen; // Update payload length after decryption

    return true;
}

// Override the base class method to add encryption before enqueuing
void SecureNetworkStack::enqueuePacket(Packet packet) {
    if (encryptPayload(packet)) {
        NetworkStack::enqueuePacket(packet); // Call the base class method to enqueue the packet
    } else {
        Serial.println("Error: Failed to encrypt packet. Packet not enqueued.");
    }
}

void SecureNetworkStack::enqueueOrSwapLatest(Packet packet) {
    if (encryptPayload(packet)) {
        NetworkStack::enqueueOrSwapLatest(packet);
    } else {
        Serial.println("Error: Failed to encrypt packet. Packet not swapped.");
    }
}


void SecureNetworkStack::processReceivedPacket(Packet* packet) {
    if (decryptPayload(packet)) {
        NetworkStack::processReceivedPacket(packet); // Call the base class method to process the packet
    } else {
        Serial.println("Error: Failed to decrypt packet. Packet discarded.");
    }
}