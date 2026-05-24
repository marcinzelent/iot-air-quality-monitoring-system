#include "NetworkStack.h"

// Constructor: Initialize the protocol variables
NetworkStack::NetworkStack(uint8_t nodeID) : _myNodeId(nodeID), _networkTimeOffset(0), _nodeDistance(0), _msgCounter(0) {
    memset(_lastRelayMsgId, 0,     sizeof(_lastRelayMsgId));
    memset(_relaySeenFrom,  false, sizeof(_relaySeenFrom));
}

/*
    * Time synchronization functions
    * We assume that the master node (gateway) periodically broadcasts its current time,
    * and the other nodes adjust their internal clock accordingly.
    * @param masterTime The current time of the master node in milliseconds since startup
*/
void NetworkStack::syncTime(uint32_t masterTime) { 
    _networkTimeOffset = masterTime - millis();
    _isSynced = true;
}

bool NetworkStack::isSynced() const {
    return _isSynced;
}

uint16_t NetworkStack::getDownlinkQueueSize() const{
    return _txQueue.size();
}
/**
 * @return true if the current slot belongs to this node and has packets to send otherwise false, also if node is not synced yet. 
*/
bool NetworkStack::shouldTransmitNow() {
    if (!_isSynced && _myNodeId != 0) {
        // We have to wait for synchronization before we can determine our global slot.
        return false; 
    }
    
    int currentSlot = getCurrentSlot();
    if (currentSlot != _lastProcessedSlot) {
        _lastProcessedSlot = currentSlot;
        if (isMySlot() && hasPacketsToSend()) {
            return true; 
        }
    }
    return false; 
}

uint32_t NetworkStack::getCurrentNetworkTime() {
    return millis() + _networkTimeOffset;
}

int NetworkStack::getCurrentSlot() {
    return (getCurrentNetworkTime() / SLOT_DURATION_MS) % TOTAL_SLOTS;
}


bool NetworkStack::isMySlot() {
    // Serial.println("IS MY SLOT FOR NODE: "+String(_myNodeId));
    return getCurrentSlot() == (_myNodeId % TOTAL_SLOTS);
}

// Queue management functions
void NetworkStack::enqueuePacket(Packet packet) {
    _txQueue.push_back(packet);
}

void NetworkStack::enqueueOrSwapLatest(Packet packet) {
    for (int i = (int)_txQueue.size() - 1; i >= 0; i--) {
        if (_txQueue[i].header.packetType == packet.header.packetType) {
            // Serial.println("[QUEUE] Swapping packet in queue with new packet of same type: " + String(packet.header.packetType)+ " at index: "+String(i)+ " new msgId: "+String(packet.header.msgId));
            _txQueue[i] = packet;
            return;
        }
    }
    _txQueue.push_back(packet);
}

bool NetworkStack::hasPacketsToSend() {
    return !_txQueue.empty();
}

Packet NetworkStack::getNextPacketToSend() {
    if (!hasPacketsToSend()) {
        Packet emptyPacket = {0};
        return emptyPacket;
    }
    Packet packet = _txQueue.front();
    _txQueue.pop_front();
    return packet;
}

// Utility functions
uint16_t NetworkStack::generateMsgId() {
    return (_myNodeId << 8) | (_msgCounter++ & 255);
}

/** PROCESS AND ENQUEUE THE PACKET ONTO  NetworkStack::_txQueue */
void NetworkStack::processReceivedPacket(Packet* packet) {
    if (packet->header.packetType == SYNC_CODE) {
        // Serial.println("[RECEIVE] SYNC packet received with id: "+String(packet->header.msgId));
        // Right now Sync messages are broadcasted so we want to ensure to only process them once per slot
        if (packet->header.msgId != _lastSyncMsgId) { 
            _lastSyncMsgId = packet->header.msgId;

            if (packet->header.ttl >= _nodeDistance || _nodeDistance == 0) {
                // Update network time offset based on the received master time
                uint32_t receivedTime;
                memcpy(&receivedTime, packet->payload, sizeof(uint32_t));
                receivedTime += TIME_TO_AIR_COMPENSATION_MS; // Compensate for time to air
                syncTime(receivedTime); // Adjust our clock to match the master time
                _nodeDistance = packet->header.ttl; // Update our distance to the master node

                // Serial.printf("[SYNC] Network time updated! Offset: %ld ms\n", _networkTimeOffset);

                if (packet->header.ttl > 0)
                {
                    packet->header.ttl--; // Decrement TTL for forwarding
                    packet->header.sourceAddr = _myNodeId; // Update source address to our node ID
                    enqueuePacket(*packet); // Enqueue the packet for transmission to propagate the sync message
                    // Serial.println("[SYNC] Packet enqueued for forwarding.");
                }
            } else {
                // Serial.println("[SYNC] Packet discarded (old or longer path).");
            }
        } else {
            // Serial.println("[SYNC] Duplicate SYNC-Packet. Packet discarded.");
        }
        return;
    }else{
        // For other packet types (e.g., uplink/downlink), 
        // we simply enqueue them for transmission if they 
        //are addressed to us or broadcasted.
        if (packet->header.sourceAddr != _myNodeId && packet->header.destAddr != _myNodeId && packet->header.ttl > 0) {
            uint8_t  src   = packet->header.sourceAddr;
            uint16_t msgId = packet->header.msgId;

            if ( _relaySeenFrom[src] && _lastRelayMsgId[src] <= msgId) {
                Serial.printf("[DEDUP] Duplicate relay from node %d (msgId=0x%04X) dropped\n", src, msgId);
                return;
            }
            
            _relaySeenFrom[src]  = true;
            _lastRelayMsgId[src] = msgId;

            packet->header.ttl--;
            enqueuePacket(*packet);
            // Serial.println("[RECEIVE] Packet enqueued for processing.");
        } else {
            // Serial.println("[RECEIVE] Packet Not Enqueued for retransmission.");
        }
    }
}
void NetworkStack::initLoRaModem(HardwareSerial &modemSerial) {
    Serial.println("Setup LoRa modem with standard configuration from shared library...");

    // Make shure the setup is the same within the whole network
    modemSerial.println("sys get ver");
    String response = modemSerial.readStringUntil('\n');
    response.trim();
    
    if (response == "") {
        Serial.println("Error: Modem is not answering (timeout).)");
        Serial.println("-> Cable check: Make sure the modem is properly connected to the serial pins and powered.");
    } else {
        Serial.println("SUCCESS! Modem available: " + response);
    }
    
    // The following configuration is based on the assignment. May need to be adjusted.
    modemSerial.println("mac pause");
    modemSerial.readStringUntil('\n');
    
    modemSerial.println("radio set mod lora");
    modemSerial.readStringUntil('\n');
    
    modemSerial.println("radio set freq 869100000");
    modemSerial.readStringUntil('\n');
    
    modemSerial.println("radio set pwr 14");
    modemSerial.readStringUntil('\n');
    
    modemSerial.println("radio set sf sf7");
    modemSerial.readStringUntil('\n');
    
    modemSerial.println("radio set afcbw 41.7");
    modemSerial.readStringUntil('\n');
    
    modemSerial.println("radio set rxbw 20.8");
    modemSerial.readStringUntil('\n');
    
    modemSerial.println("radio set prlen 8");
    modemSerial.readStringUntil('\n');
    
    modemSerial.println("radio set crc on");
    modemSerial.readStringUntil('\n');
    
    modemSerial.println("radio set iqi off");
    modemSerial.readStringUntil('\n');
    
    modemSerial.println("radio set cr 4/5");
    modemSerial.readStringUntil('\n');
    
    modemSerial.println("radio set sync 12");
    modemSerial.readStringUntil('\n');
    
    modemSerial.println("radio set bw 125");
    modemSerial.readStringUntil('\n');

    modemSerial.println("radio rx 0");
    modemSerial.readStringUntil('\n');

    Serial.println("LoRa modem setup complete.");
}

void NetworkStack::hexStringToBytes(String hexString, uint8_t* byteArrayOutput, size_t byteArraySize)
{
  int byteIndex = 0;
  for (unsigned int i = 0; i < hexString.length() - 1; i += 2)
  {
    if (byteIndex >= byteArraySize) {
      break; // Avoid buffer overflow
    }
    String byteString = hexString.substring(i, i + 2);
    byteArrayOutput[byteIndex] = (uint8_t) strtoul(byteString.c_str(), NULL, 16);
    byteIndex++;
  }
}

void NetworkStack::bytesToHex(uint8_t* byteArray, size_t byteArraySize, String& hexStringOutput)
{
  hexStringOutput = "";
  for (size_t i = 0; i < byteArraySize; i++)
  {
    if (byteArray[i] < 16) {
      hexStringOutput += "0"; // Leading zero for single-digit hex values
    }
    hexStringOutput += String(byteArray[i], HEX);
  }
}