#pragma once
#include <Arduino.h>

class ActuatorHandler {
private:
    uint8_t _servoPin;
    uint8_t _btnOpenPin;
    uint8_t _btnClosePin;

    float _currentAngle = 0.0;

    // SG90 PWM configuration (ESP32 LEDC peripheral)
    // Period = 20 ms (50 Hz). At 14-bit resolution: 1 count ≈ 1.22 µs.
    // SG90 pulse range: 0.5 ms (0°) → 2.5 ms (180°)
    static const int _PWM_CHANNEL    = 2;
    static const int _PWM_FREQUENCY  = 50;
    static const int _PWM_RESOLUTION = 14;   // 14-bit: 0–16383 counts per period
    static const int _MIN_ANGLE      = 0;
    static const int _MAX_ANGLE      = 180;
    static const int _DUTY_MIN       = 410;  // 0.5 ms pulse → 0°
    static const int _DUTY_MAX       = 2048; // 2.5 ms pulse → 180°

    static const int     _JOG_STEP_DEG    = 5;    // Degrees per jog tick
    static const int     _JOG_CONFIRM     = 2;    // Consecutive LOW readings required before acting
                                                   // (2 × 50 ms = 100 ms stable = hardware debounce)
    static const uint32_t _REMOTE_HOLD_MS       = 500;       // Remote command locks out buttons for 2 s
    static const uint32_t _MANUAL_MODE_TIMEOUT_MS = 300000;  // 5 min of inactivity clears manual mode

    // Set by setWindowAngle() and cleared once _REMOTE_HOLD_MS elapses.
    // Using an explicit flag avoids the boot-time bug where _remoteCommandTimeMs=0
    // causes isRemoteActive() to return true for the first 500 ms after power-on.
    volatile bool     _remoteActive        = false;
    volatile uint32_t _remoteCommandTimeMs = 0;

    volatile bool     _hasManualOverride       = false;
    volatile uint32_t _lastManualOverrideMs    = 0;

    void stampManualOverride() {
        _hasManualOverride    = true;
        _lastManualOverrideMs = millis();
    }

    void writeServo(float angle) {
        int duty = (int)map((long)angle, _MIN_ANGLE, _MAX_ANGLE, _DUTY_MIN, _DUTY_MAX);
        ledcWrite(_PWM_CHANNEL, duty);
    }

    bool isRemoteActive() {
        if (!_remoteActive) return false;
        if ((millis() - _remoteCommandTimeMs) >= _REMOTE_HOLD_MS) {
            _remoteActive = false;
            return false;
        }
        return true;
    }

    // task that moves (JOGS) the servo
    void servoBgTask() {
        int openConfirm  = 0;
        int closeConfirm = 0;

        while (true) {
            bool openRaw  = (digitalRead(_btnOpenPin)  == LOW);
            bool closeRaw = (digitalRead(_btnClosePin) == LOW);

            if (!isRemoteActive()) {
                openConfirm  = openRaw  ? min(openConfirm  + 1, _JOG_CONFIRM) : 0;
                closeConfirm = closeRaw ? min(closeConfirm + 1, _JOG_CONFIRM) : 0;

                bool openStable  = (openConfirm  >= _JOG_CONFIRM);
                bool closeStable = (closeConfirm >= _JOG_CONFIRM);

                if (openStable && !closeStable) {
                    _currentAngle = min((float)_MAX_ANGLE, _currentAngle + _JOG_STEP_DEG);
                    writeServo(_currentAngle);
                    stampManualOverride();
                    Serial.printf("[ACTUATOR] Manual open → %.0f°\n", _currentAngle);
                } else if (closeStable && !openStable) {
                    _currentAngle = max((float)_MIN_ANGLE, _currentAngle - _JOG_STEP_DEG);
                    writeServo(_currentAngle);
                    stampManualOverride();
                    Serial.printf("[ACTUATOR] Manual close → %.0f°\n", _currentAngle);
                }
            } else {
                openConfirm  = 0;
                closeConfirm = 0;
            }

            vTaskDelay(pdMS_TO_TICKS(50));
        }
    }

    static void taskBridge(void* param) {
        static_cast<ActuatorHandler*>(param)->servoBgTask();
    }

public:
    void init(uint8_t servoPin, uint8_t btnOpenPin, uint8_t btnClosePin) {
        _servoPin    = servoPin;
        _btnOpenPin  = btnOpenPin;
        _btnClosePin = btnClosePin;

        pinMode(_btnOpenPin,  INPUT_PULLUP);
        pinMode(_btnClosePin, INPUT_PULLUP);

        ledcSetup(_PWM_CHANNEL, _PWM_FREQUENCY, _PWM_RESOLUTION);
        ledcAttachPin(_servoPin, _PWM_CHANNEL);

        _currentAngle = _MIN_ANGLE;
        writeServo(_currentAngle);
        Serial.println("[ACTUATOR] SG90 initialised — servo at 0°");

        xTaskCreate(taskBridge, "ServoJog", 2048, this, 1, NULL);
    }

    // Move the servo to the requested angle (0–180°).
    // Stamps a timestamp so the jog task backs off for _REMOTE_HOLD_MS (2 s),
    // preventing it from immediately overwriting this command.
    void setWindowAngle(uint8_t angle) {
        _remoteActive        = true;
        _remoteCommandTimeMs = millis();
        _currentAngle = constrain((int)angle, _MIN_ANGLE, _MAX_ANGLE);
        writeServo(_currentAngle);
        stampManualOverride();
        Serial.printf("[ACTUATOR] Remote command → window angle %.0f°\n", _currentAngle);
    }

    // Returns true if any override (button or remote) occurred within _MANUAL_MODE_TIMEOUT_MS.
    bool isInManualMode() {
        if (!_hasManualOverride) return false;
        if ((millis() - _lastManualOverrideMs) >= _MANUAL_MODE_TIMEOUT_MS) {
            _hasManualOverride = false;
            return false;
        }
        return true;
    }

    uint32_t getMinutesSinceLastManualOverride() const {
        if (!_hasManualOverride) return UINT32_MAX;
        return (millis() - _lastManualOverrideMs) / 60000UL;
    }

    float getCurrentAngle() const { return _currentAngle; }

    // Returns the current window angle clamped to the 0-90 range expected by the payload format.
    uint8_t getWindowAngle() const { return (uint8_t)constrain((int)_currentAngle, 0, 90); }
};
