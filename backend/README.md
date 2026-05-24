# Backend

A Hono app serving as the backend of the IoT system for measuring air quality of indoor areas and initiating mitigations.

## System architecture

The system consists of:

- multiple sensor units that measure CO₂ concentration, temperature and humidity
- multiple actuator units (windows) that open to ventilate rooms; each room can have multiple windows
- multiple sensors that send data from a connected sensor to the gateway
- a gateway that collects information from the sensors and actuators and forwards commands to them
- a backend that connects the gateway, the database and the user-facing app
- a user-facing app for displaying the data and issuing commands

## Backend features

The backend is a REST API created using Node.js and TypeScript. It acts as the main "brain" of the system and a bridge between the hardware (via gateway) and the web app accessible to the user. It collects data from the sensors and actuators and stores it in a database. It serves the data to the web app about the current status of each room, the historical data of measurements, the logs of what happened in the system. It also forwards commands made by the user, e.g. to open a window by a specific angle.

The backend is deployed as a [Cloudflare worker](https://developers.cloudflare.com/workers/) and uses [D1 SQL database](https://developers.cloudflare.com/d1/).

### Communication with the gateway

The communication with the gateway happens using LoraWAN and [LORIOT](https://docs.loriot.io/) system (hosted by [Cibicom A/S](https://cibicom.dk/)). The data sent from the gateway is forwarded by Cibicom using HTTP Push [Application Output](https://docs.loriot.io/space/NMS/6033171/Application+Outputs) mechanism. The commands sent from the backend to the gateway are using [LORIOT downlinks](https://docs.loriot.io/space/NMS/6032071/Send+Downlinks+via+API).

#### Getting measurements from the actuators

The gateway receives data from the sensors through actuator units and sends it further to the backend, so that it can be saved in the database and displayed to the user as the current status of all monitored rooms and the historical data graphs.

The received data contains:

- ID of the room
- CO₂ measurement
- Temperature measurement
- Humidy measurement
- Battery level of the sensor
- Window data
  - Window ID
  - Opening angle
  - manual override flag (when the window has been opened manually by the user)

#### Setting angle of the window opening

The backend decides, based on the current air quality measurements, whether to open a window to ventilate the room. A user can also use the app to override the angle of a specific window.

The command needs to contain:

- ID of the specific window in the room
- angle by which the window should be open

With multiple windows per room, each window can be controlled independently based on specific needs or user preferences.

### User-facing business logic

The backend provides functionality that can be accessed by the user via the web app.

#### Room status

Provides the status of rooms in the setup, all combined and individually.

#### Historical measurement data

Provides measurement data that can be displayed in the web app as charts.

#### Logging

Provides logs for all the events in the system.

#### Window management and control

Provides functionality to list and manage windows in a room. Each room can have multiple windows, and they can be controlled independently.

Allows the user to:

- View all windows in a room
- Get detailed information about a specific window
- Set the opening angle for a specific window
- Check the control status of a window (current angle, manual override state)

## API Routes

The backend exposes RESTful API endpoints for both gateway communication (LoRaWAN/LORIOT integration) and user-facing operations. All user-facing endpoints require JWT authentication via the `Authorization: Bearer <token>` header.

### Gateway Communication Routes

These endpoints handle communication with the LoRaWAN gateway via LORIOT integration.

#### POST /api/gateway/webhook

Receives sensor data pushed from LORIOT (HTTP Push Application Output). This endpoint is called by Cibicom whenever new measurements arrive from the sensor units.

**Request (LORIOT payload format):**

```json
{
  "cmd": "rx",
  "seqno": "number",
  "EUI": "string",
  "ts": "number (Unix timestamp in ms)",
  "fcnt": "number",
  "port": "number",
  "freq": "number",
  "rssi": "number",
  "snr": "number",
  "toa": "number",
  "dr": "string",
  "ack": "boolean",
  "bat": "number",
  "offline": "boolean",
  "confirmed": "boolean",
  "devaddr": "string",
  "data": "string (hex-encoded measurement payload)"
}
```

**Payload decoding (hex-encoded measurement data):**

```
Byte 0:        Room ID (uint8)
Bytes 1-2:     CO₂ (uint16 big-endian, 0-65535 ppm)
Byte 3-4:      Temperature (int16, in °C * 10, e.g. -10.5°C would be represented as -105, 25.3°C as 253)
Byte 5-6:      Humidity (uint16, in % * 10, e.g. 50% would be represented as 500)
Byte 7:        Battery level (uint8, in %, 0-100)
Byte 8:        Window count (uint8, must be > 0)
Bytes 9+:      Window records, each 3 bytes:
                 - Byte 0: Window index (uint8, 1-based)
                 - Byte 1: Window angle (uint8, 0-90)
                 - Byte 2: Window flags: bit 0 - manual override (bool)
```

**Response:**

```json
{
  "success": "boolean",
  "messageId": "string"
}
```

**Status Codes:** 200 (accepted), 400 (invalid format), 401 (invalid credentials), 500 (database error)

**Authentication:** Authorization header validation using a shared static token. Configure `WEBHOOK_AUTH_TOKEN` and send it in the `Authorization: Bearer <token>` header.

**Note:** Windows are automatically created when the first angle measurement arrives from the gateway for a room. The presence of angle data indicates the existence of a window. Once created, windows can be managed and controlled independently via the API.

**Automatic ventilation:** Based on CO2 status, the backend automatically opens windows in that room and stores this as `manualOverride: false`:

- `moderate`: open to 30 degrees
- `poor`: open to 60 degrees

Windows marked as manually overridden are not changed by this automatic action.

### Room Management Routes

#### GET /api/rooms

Retrieves the status of all rooms with their current measurements.

**Response:**

```json
{
  "rooms": [
    {
      "roomId": "number",
      "name": "string",
      "co2": "number",
      "temperature": "number",
      "humidity": "number",
      "windows": [
        {
          "windowId": "number",
          "name": "string",
          "angle": "number",
          "manualOverride": "boolean"
        }
      ],
      "batteryLevel": "number",
      "updatedAt": "ISO timestamp",
      "status": "good | moderate | poor"
    }
  ]
}
```

**Status Codes:** 200

**Authentication:** JWT Bearer token required

#### GET /api/rooms/:roomId

Retrieves detailed current status of a specific room.

**Response:**

```json
{
  "roomId": "number",
  "name": "string",
  "co2": "number",
  "temperature": "number",
  "humidity": "number",
  "windows": [
    {
      "windowId": "number",
      "name": "string",
      "angle": "number",
      "manualOverride": "boolean"
    }
  ],
  "batteryLevel": "number",
  "manualOverride": "boolean",
  "updatedAt": "ISO timestamp",
  "status": "good | moderate | poor"
}
```

**Status Codes:** 200, 404 (room not found)

**Authentication:** JWT Bearer token required

### Historical Data Routes

#### GET /api/measurements/:roomId

Retrieves historical measurement data for a room, useful for generating charts and analyzing trends. Supports customizable time ranges and granularity.

**Query Parameters:**

- `from`: ISO timestamp (required) — start of the time range
- `to`: ISO timestamp (required) — end of the time range
- `interval`: hour | day (optional, default: hour) — data aggregation interval

**Response:**

```json
{
  "roomId": "number",
  "data": [
    {
      "timestamp": "ISO timestamp",
      "co2": "number",
      "temperature": "number",
      "humidity": "number"
    }
  ],
  "granularity": "hour | day"
}
```

**Status Codes:** 200, 400 (invalid date range), 404 (room not found)

**Authentication:** JWT Bearer token required

### Window Management Routes

#### GET /api/rooms/:roomId/windows

Retrieves all windows in a specific room.

**Response:**

```json
{
  "windows": [
    {
      "windowId": "number",
      "roomId": "number",
      "name": "string",
      "updatedAt": "ISO timestamp"
    }
  ]
}
```

**Status Codes:** 200, 404 (room not found)

**Authentication:** JWT Bearer token required

#### GET /api/rooms/:roomId/windows/:windowId

Retrieves detailed information about a specific window.

**Response:**

```json
{
  "windowId": "number",
  "roomId": "number",
  "name": "string",
  "updatedAt": "ISO timestamp"
}
```

**Status Codes:** 200, 404 (window not found)

**Authentication:** JWT Bearer token required

### Window Control Routes

#### GET /api/rooms/:roomId/windows/:windowId/control

Retrieves the current control status for a specific window.

**Response:**

```json
{
  "windowId": "number",
  "roomId": "number",
  "angle": "number (0-100)",
  "manualOverride": "boolean",
  "updatedAt": "ISO timestamp"
}
```

**Status Codes:** 200, 404 (window not found)

**Authentication:** JWT Bearer token required

#### POST /api/rooms/:roomId/windows/:windowId/control

Sets the window angle and manual override state for a specific window. When `manualOverride` is true, sends a downlink command to the gateway and prevents automatic ventilation rules from changing the window. When false, clears the manual override, applies the room's automatic angle, and sends a downlink command so the gateway stays in sync.

**Request:**

```json
{
  "angle": "number (0-100)",
  "manualOverride": "boolean (optional, defaults to true)"
}
```

**Response:**

```json
{
  "success": "boolean",
  "windowId": "number",
  "angle": "number",
  "manualOverride": "boolean"
}
```

**Status Codes:** 200, 400 (invalid angle), 401 (unauthorized), 404 (window not found), 502 (gateway unavailable)

**Authentication:** JWT Bearer token required

**Side Effects:** Logs the user action. When `manualOverride` is true, sends a LORIOT TX downlink to the gateway. When `manualOverride` is false, the backend still sends a downlink using the automatic target angle for the room. The command bytes are encoded in `data`:

- byte 0: command (`0` = reset time, `1` = set window angle)
- byte 1+: command-specific data
  - reset time: no extra bytes
  - set window angle: window ID, angle

**Behavior:**

- **`manualOverride: true`**: Sets the angle and sends a downlink to the gateway. Prevents automatic ventilation rules from changing this window until manual override is cleared.
- **`manualOverride: false`** (default on first call: true): Clears manual override for this window and sends a downlink using the automatic room target angle. Allows automatic ventilation rules (based on room CO₂ status) to control the window angle.
- **Backward compatibility**: Omitting `manualOverride` defaults to `true`, maintaining previous behavior.

### Logging Routes

#### GET /api/logs

Retrieves system event logs with optional filtering. Logs include measurements, commands, errors, and user overrides.

**Query Parameters:**

- `roomId`: string (optional) — filter by room
- `eventType`: measurement | command | error | override (optional) — filter by event type
- `limit`: number (optional, default: 100) — number of records to return
- `offset`: number (optional, default: 0) — pagination offset

**Response:**

```json
{
  "logs": [
    {
      "logId": "string",
      "timestamp": "ISO timestamp",
      "roomId": "number",
      "eventType": "string",
      "description": "string",
      "details": "object"
    }
  ],
  "total": "number",
  "limit": "number",
  "offset": "number"
}
```

**Status Codes:** 200, 400 (invalid filters)

**Authentication:** JWT Bearer token required

#### GET /api/logs/:logId

Retrieves detailed information about a specific log entry.

**Response:**

```json
{
  "logId": "string",
  "timestamp": "ISO timestamp",
  "roomId": "number",
  "eventType": "string",
  "description": "string",
  "details": "object",
  "severityLevel": "info | warning | error"
}
```

**Status Codes:** 200, 404 (log not found)

**Authentication:** JWT Bearer token required

### Authentication Routes

#### POST /api/auth/login

Authenticates a user and returns access and refresh tokens.

**Request:**

```json
{
  "username": "string",
  "password": "string"
}
```

**Response:**

```json
{
  "accessToken": "string (JWT)",
  "refreshToken": "string (JWT)",
  "expiresIn": "number (seconds)"
}
```

**Status Codes:** 200, 400 (missing fields), 401 (invalid credentials)

**Authentication:** None (public endpoint)

**Note:** Access tokens expire in 1 hour; refresh tokens expire in 7 days.

#### POST /api/auth/refresh

Refreshes an expired access token using a valid refresh token.

**Request:**

```json
{
  "refreshToken": "string"
}
```

**Response:**

```json
{
  "accessToken": "string (JWT)",
  "expiresIn": "number (seconds)"
}
```

**Status Codes:** 200, 401 (invalid or expired refresh token)

**Authentication:** None (refresh token in request body)

## Implementation Notes

The checked-in backend is a TypeScript Express server with a Cloudflare D1 persistence layer. It keeps the API shape from this document, including JWT-protected user routes and a token-protected gateway webhook.

### Running locally

```bash
cd backend
npm install
npm run dev
```

The server listens on `PORT` or defaults to `3000`.

### Authentication defaults

The first boot seeds a local admin user from environment variables and falls back to:

- `ADMIN_USERNAME=admin`
- `ADMIN_PASSWORD=admin123`

JWT secrets also fall back to development values if they are not set, so the backend works out of the box for local development.

### Environment variables

- `DB` - Cloudflare D1 binding configured in `wrangler.jsonc`
- `JWT_SECRET` - access token secret
- `JWT_REFRESH_SECRET` - refresh token secret
- `WEBHOOK_AUTH_TOKEN` - shared token for `POST /api/gateway/webhook` Authorization header
- `ADMIN_USERNAME` and `ADMIN_PASSWORD` - seeded login credentials
- `LORIOT_DOWNLINK_URL` - optional HTTP endpoint for real window-control downlinks
- `LORIOT_AUTH_TOKEN` - optional bearer token for that endpoint

Existing `LORIOT_*` variables are also read as fallbacks for gateway integration.

### Gateway behavior

If `LORIOT_DOWNLINK_URL` is not configured, window-control requests are handled by a local mock gateway client so the API still works during development. When an endpoint is configured, the backend posts the downlink request and returns `502` if that call fails.
