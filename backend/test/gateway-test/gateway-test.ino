#include <rn2xx3.h>
#include <HardwareSerial.h>
#include <Arduino.h>

// Setup consts for pins used
#define RXD2 18
#define TXD2 19
#define RST 23

// Setup hardware serial on UART 2
HardwareSerial mySerial(2);

//create an instance of the rn2xx3 library,
//giving the software UART as stream to use,
//and using LoRa WAN
rn2xx3 myLora(mySerial);

// const uint8_t TEST_MIN_PAYLOAD = 96;
// const uint8_t TEST_MAX_PAYLOAD = 222;
// const uint8_t TEST_ATTEMPTS_PER_SIZE = 10;
// const uint32_t TEST_DELAY_MS = 60000;
// const uint32_t TEST_INC = 1;
// const int LORAWAN_DR_SF7 = 5; // EU868 DR5 = SF7BW125


void led_on()
{
  digitalWrite(2, 1);
}

void led_off()
{
  digitalWrite(2, 0);
}

void blink_led_for(uint32_t duration_ms, uint32_t interval_ms)
{
  uint32_t elapsed = 0;
  bool led_state = false;

  while (elapsed < duration_ms) {
    led_state = !led_state;
    digitalWrite(2, led_state ? 1 : 0);
    delay(interval_ms);
    elapsed += interval_ms;
  }
}

void handle_command(String command)
{
  command.trim();
  String normalized = command;
  normalized.toUpperCase();
  
  Serial.print("Processing command: ");
  Serial.println(command);

  if (command.startsWith("MSG:")) {
    String serial_message = command.substring(4);
    serial_message.trim();
    Serial.print("Message from backend: ");
    Serial.println(serial_message);
    return;
  }
  
  if (normalized == "ON" || normalized == "LED_ON") {
    led_on();
    Serial.println("LED turned ON");
  }
  else if (normalized == "OFF" || normalized == "LED_OFF") {
    led_off();
    Serial.println("LED turned OFF");
  }
  else {
    Serial.println("Unknown command. Use: ON, OFF, LED_ON, LED_OFF, or MSG:<text>");
  }
}

// Build payload with sensor data
// Extended format with multiple windows:
// Byte 0: Room ID (uint8)
// Bytes 1-2: CO₂ concentration (uint16 big-endian, 0-65535 ppm)
// Bytes 3-4: Temperature (int16, in °C * 10, e.g. 22.5°C = 225, -10.5°C = -105)
// Bytes 5-6: Humidity (uint16, in % * 10, e.g. 50% = 500)
// Byte 7: Battery level (uint8, 0-100%)
// Byte 8: Window count (uint8, number of window records)
// Bytes 9+: Window records (3 bytes each: window_index + window_angle + flags (bit 0: manual override))
void build_payload(uint8_t room_id, uint16_t co2_ppm, int16_t temp_celsius_x10, uint16_t humidity_x10, 
                   uint8_t window1_angle, uint8_t window2_angle, uint8_t window3_angle, uint8_t window4_angle,
                   uint8_t battery, bool manual_override, byte* payload_out)
{
  // Byte 0: Room ID
  payload_out[0] = room_id & 0xFF;
  
  // Bytes 1-2: CO₂ as uint16 big-endian
  payload_out[1] = (co2_ppm >> 8) & 0xFF;
  payload_out[2] = co2_ppm & 0xFF;
  
  // Bytes 3-4: Temperature as int16 big-endian (in °C * 10)
  payload_out[3] = (temp_celsius_x10 >> 8) & 0xFF;
  payload_out[4] = temp_celsius_x10 & 0xFF;
  
  // Bytes 5-6: Humidity as uint16 big-endian (in % * 10)
  payload_out[5] = (humidity_x10 >> 8) & 0xFF;
  payload_out[6] = humidity_x10 & 0xFF;
  
  // Byte 7: Battery level (0-100%)
  payload_out[7] = battery & 0xFF;
  
  // Byte 8: Window count (4 windows)
  payload_out[8] = 4;
  
  // Bytes 9-11: Window 1 (index=1, angle, flags)
  payload_out[9] = 1;
  payload_out[10] = window1_angle & 0xFF;
  payload_out[11] = manual_override ? 0x01 : 0x00;
  
  // Bytes 12-14: Window 2 (index=2, angle, flags)
  payload_out[12] = 2;
  payload_out[13] = window2_angle & 0xFF;
  payload_out[14] = manual_override ? 0x01 : 0x00;
  
  // Bytes 15-17: Window 3 (index=3, angle, flags)
  payload_out[15] = 3;
  payload_out[16] = window3_angle & 0xFF;
  payload_out[17] = manual_override ? 0x01 : 0x00;
  
  // Bytes 18-20: Window 4 (index=4, angle, flags)
  payload_out[18] = 4;
  payload_out[19] = window4_angle & 0xFF;
  payload_out[20] = manual_override ? 0x01 : 0x00;
}

void initialize_radio()
{
  //reset RN2xx3
  pinMode(RST, OUTPUT);
  digitalWrite(RST, LOW);
  delay(100);
  digitalWrite(RST, HIGH);

  delay(100); //wait for the RN2xx3's startup message
  mySerial.flush();

  //check communication with radio
  String hweui = myLora.hweui();
  while(hweui.length() != 16)
  {
    Serial.println("Communication with RN2xx3 unsuccessful. Power cycle the board.");
    Serial.println(hweui);
    delay(10000);
    hweui = myLora.hweui();
  }

  //print out the HWEUI so that we can register it via ttnctl
  Serial.println("When using OTAA, register this DevEUI: ");
  Serial.println(hweui);
  Serial.println("RN2xx3 firmware version:");
  Serial.println(myLora.sysver());

  //configure your keys and join the network
  Serial.println("Trying to join Cibicom");
  bool join_result = false;

  //ABP: initABP(String addr, String AppSKey, String NwkSKey);
  // join_result = myLora.initABP("02017201", "8D7FFEF938589D95AAD928C2E2E7E48F", "AE17E567AECC8787F749A62F5541D522");

  //OTAA: initOTAA(String AppEUI, String AppKey);
  join_result = myLora.initOTAA("BE7A0000000016A0", "4E2208D19C51D10C2E830A91BA17AD3B");

  while(!join_result)
  {
    Serial.println("Unable to join. Are your keys correct, and do you have Cibicom coverage?");
    blink_led_for(60000, 500);
    join_result = myLora.init();
  }
  Serial.println("Successfully joined Cibicom");

  // Force SF7 after OTAA join (RN2xx3 uses LoRaWAN datarate index).
  // myLora.setDR(LORAWAN_DR_SF7);
  // Serial.println("LoRaWAN datarate locked to DR5 (SF7)");

  led_off();

}

// uint8_t run_payload_size_test()
// {
//   uint8_t largest_success = 0;

//   // Note: Confirmed transmission is specified per-packet using "mac tx cnf" instead of "txBytes()"
//   // The RN2483 doesn't have a global confirmed mode setting

//   for (uint16_t payload_size = TEST_MIN_PAYLOAD; payload_size <= TEST_MAX_PAYLOAD; payload_size += TEST_INC) {
//     byte payload[TEST_MAX_PAYLOAD];

//     for (uint16_t i = 0; i < payload_size; i++) {
//       payload[i] = i & 0xFF;
//     }

//     Serial.println("\n------------------------------");
//     Serial.print("Testing payload size: ");
//     Serial.print(payload_size);
//     Serial.println(" bytes");

//     bool success_for_size = false;

//     for (uint8_t attempt = 1; attempt <= TEST_ATTEMPTS_PER_SIZE; attempt++) {
//       Serial.print("Attempt ");
//       Serial.print(attempt);
//       Serial.print("/");
//       Serial.println(TEST_ATTEMPTS_PER_SIZE);

//       // Convert raw bytes to hex string for txCnf
//       String hex_payload = "";
//       for (uint16_t i = 0; i < payload_size; i++) {
//         if (payload[i] < 16) hex_payload += "0";
//         hex_payload += String(payload[i], HEX);
//       }

//       switch (myLora.txCnf(hex_payload)) {
//         case TX_SUCCESS:
//           Serial.println("TX confirmed successful"); 
//           success_for_size = true;
//           break;
//         case TX_WITH_RX: {
//           Serial.println("TX confirmed successful (with downlink)");
//           String received = myLora.getRx();
//           received = myLora.base16decode(received);
//           if (received.length() > 0) {
//             Serial.print("Received downlink: ");
//             Serial.println(received);
//             handle_command(received);
//           }
//           success_for_size = true;
//           break;
//         }
//         case TX_FAIL:
//         default:
//           Serial.println("TX confirmed failed or no acknowledgment");
//           break;
//       }

//       if (success_for_size) {
//         break;
//       }

//       delay(2000);
//     }

//     if (success_for_size) {
//       largest_success = payload_size;
//       Serial.print("Result: PASS at ");
//       Serial.print(payload_size);
//       Serial.println(" bytes");
//     } else {
//       Serial.print("Result: FAIL at ");
//       Serial.print(payload_size);
//       Serial.println(" bytes");
//       Serial.println("Stopping sweep at first failure.");
//       break;
//     }

//     delay(TEST_DELAY_MS);
//   }

//   Serial.println("\n==============================");
//   Serial.print("Largest successful payload: ");
//   Serial.print(largest_success);
//   Serial.println(" bytes");
//   Serial.println("==============================");

//   return largest_success;
// }

// the setup routine runs once when you press reset:
void setup() {
  // LED pin is GPIO2 which is the ESP32's built in LED
  pinMode(2, OUTPUT);
  led_on();

  // Seed random number generator
  randomSeed(analogRead(0));

  // Open serial communications and wait for port to open:
  Serial.begin(57600);
  mySerial.setRxBufferSize(1024);
  mySerial.begin(57600, SERIAL_8N1, RXD2, TXD2);
  mySerial.setTimeout(1000);


  delay(1000); //wait for the arduino ide's serial console to open

  Serial.println("Startup");

  initialize_radio();

  //transmit a startup message
  // myLora.tx("Cibicom Mapper on ESP32 node");

  // Serial.println("Starting payload-size sweep test...");
  // run_payload_size_test();
  // Serial.println("Payload-size sweep finished.");

  led_off();
  delay(2000);
}

// the loop routine runs over and over again forever:
void loop() {
    // Generate realistic sensor values with low variance
    static uint8_t room_cycle = 1;
    static uint32_t loop_count = 0;
    
    // Rotate through different room IDs (1-4)
    room_cycle = (loop_count % 4) + 1;
    
    // Realistic CO₂: 500-850 ppm (typical indoor air quality)
    uint16_t co2_ppm = 650 + random(-150, 151);
    
    // Realistic temperature: 19-25°C (comfortable room temperature)
    // Store as °C * 10 for transmission
    int16_t temp_celsius_x10 = (220 + random(-30, 40));
    
    // Realistic humidity: 35-65% (comfortable indoor range)
    // Store as % * 10 for transmission
    uint16_t humidity_x10 = (500 + random(-150, 160));
    
    // Realistic window angles: mostly closed, occasional opening (0-35° per window)
    uint8_t window1_angle = random(0, 36);
    uint8_t window2_angle = random(0, 36);
    uint8_t window3_angle = random(0, 36);
    uint8_t window4_angle = random(0, 36);
    
    // Realistic battery: 70-95% (gradually declining with each transmission)
    uint8_t battery = constrain(95 - (loop_count / 10), 70, 95);
    
    bool manual_override = false;                      // No manual override
    
    loop_count++;
    
    // Build payload (extended format: 21 bytes for 4 windows)
    byte payload[21];
    build_payload(room_cycle, co2_ppm, temp_celsius_x10, humidity_x10, window1_angle, window2_angle, window3_angle, window4_angle, battery, manual_override, payload);
    
    // Convert to hex string for logging only
    String hex_payload = "";
    for (int i = 0; i < 21; i++) {
      if (payload[i] < 16) {
        hex_payload += "0";
      }
      hex_payload += String(payload[i], HEX);
    }
    
    // Log sensor values
    Serial.println("\n=== Sensor Data ===");
    Serial.print("Room ID: ");
    Serial.println(room_cycle);
    Serial.print("CO₂: ");
    Serial.print(co2_ppm);
    Serial.println(" ppm");
    Serial.print("Temperature: ");
    Serial.print(temp_celsius_x10 / 10.0);
    Serial.println("°C");
    Serial.print("Humidity: ");
    Serial.print(humidity_x10 / 10.0);
    Serial.println("%");
    Serial.print("Window 1 angle: ");
    Serial.print(window1_angle);
    Serial.println("°");
    Serial.print("Window 2 angle: ");
    Serial.print(window2_angle);
    Serial.println("°");
    Serial.print("Window 3 angle: ");
    Serial.print(window3_angle);
    Serial.println("°");
    Serial.print("Window 4 angle: ");
    Serial.print(window4_angle);
    Serial.println("°");
    Serial.print("Battery: ");
    Serial.print(battery);
    Serial.println("%");
    Serial.print("Manual override: ");
    Serial.println(manual_override ? "Yes" : "No");
    
    Serial.print("Hex payload: ");
    Serial.println(hex_payload);
    
    // Log raw bytes for verification
    Serial.print("Raw bytes: ");
    for (int i = 0; i < 21; i++) {
      if (payload[i] < 16) Serial.print("0");
      Serial.print(payload[i], HEX);
      Serial.print(" ");
    }
    Serial.println();
    
    // Send raw bytes via LoRaWAN
    switch (myLora.txBytes(payload, 21)) {
      case TX_FAIL:
        Serial.println("TX unsuccessful or not acknowledged");
        break;
      case TX_SUCCESS:
        Serial.println("TX successful");
        break;
      case TX_WITH_RX: {
        String received = myLora.getRx();
        received = myLora.base16decode(received);
        Serial.print("Received downlink: ");
        Serial.println(received);

        if (received.length() > 0) {
          handle_command(received);
        }
        break;
      }
      default:
        Serial.println("Unknown response from TX function");
        break;
    }

    delay(10000);
}