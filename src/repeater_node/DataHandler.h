#pragma once
#include <Arduino.h>
#include <CircularBuffer.h> // Alternatively std::deque

#include "PayloadTypes.h"

#define MAX_HISTORY_SIZE 5 // Maximum number of entries to keep in history

struct ActuatorState {
    uint8_t windowAngle;        // in degrees: 0-90
    bool isManualOverride;      // true if the last change was a manual override, false if it was an automatic change
};

class DataHandler {
private:
    CircularBuffer<SensorData, MAX_HISTORY_SIZE> _satteliteSensorDataHistory; // History of the last 5 sensor data readings
    CircularBuffer<ActuatorState, MAX_HISTORY_SIZE> _actuatorHistory;

    CircularBuffer<uint8_t, MAX_HISTORY_SIZE> _errorCodeHistory;

public:
    DataHandler() {
        // Initialize circular buffers (they are empty at the beginning)
    }

    void addSensorData(const SensorData& data) {
        _satteliteSensorDataHistory.push(data);
    }

    void addActuatorData(uint8_t windowAngle, bool isManualOverride) {
        ActuatorState state = {windowAngle, isManualOverride};
        _actuatorHistory.push(state);
    }

    void addErrorCode(uint8_t errorCode) {
        _errorCodeHistory.push(errorCode);
    }
};