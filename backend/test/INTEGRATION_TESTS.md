# Integration Test Suite

This document describes the comprehensive integration test suite for the IoT backend API.

## Overview

The integration test suite in [`integration.test.ts`](./integration.test.ts) provides extensive coverage of all API endpoints and workflows using Vitest.

**Total Tests:** 38 integration tests organized into 9 test suites

## Test Organization

### 1. Authentication (7 tests)
Tests for JWT-based authentication and token management:
- ✓ Login with valid credentials
- ✓ Login fails with invalid username
- ✓ Login fails with invalid password
- ✓ Login fails with missing fields
- ✓ Refresh token generates new access token
- ✓ Refresh fails with invalid token
- ✓ Refresh fails with missing refresh token

### 2. Authorization (4 tests)
Tests for access control and authentication requirements:
- ✓ GET `/api/rooms` requires authentication
- ✓ GET `/api/rooms/:roomId` requires authentication
- ✓ GET `/api/rooms/:roomId/windows` requires authentication
- ✓ POST `/api/gateway/webhook` requires bearer token

### 3. Gateway Webhook (5 tests)
Tests for LoRaWAN gateway webhook ingestion:
- ✓ Webhook ingests valid measurement payload
- ✓ Webhook creates room from first measurement
- ✓ Webhook creates window from measurement
- ✓ Webhook handles multiple windows in one payload
- ✓ Webhook updates existing window state

### 4. Rooms (5 tests)
Tests for room listing and status queries:
- ✓ GET `/api/rooms` returns empty list initially
- ✓ GET `/api/rooms` lists all rooms with latest measurements
- ✓ GET `/api/rooms/:roomId` returns room status
- ✓ GET `/api/rooms/:roomId` returns 404 for nonexistent room
- ✓ GET `/api/rooms/:roomId` validates room ID format

### 5. Windows (5 tests)
Tests for window management and control:
- ✓ GET `/api/rooms/:roomId/windows` lists windows in room
- ✓ GET `/api/rooms/:roomId/windows/:windowId` returns window details
- ✓ GET `/api/rooms/:roomId/windows/:windowId` returns 404 for nonexistent window
- ✓ POST `/api/rooms/:roomId/windows/:windowId/control` updates window angle
- ✓ POST `/api/rooms/:roomId/windows/:windowId/control` rejects invalid angle

### 6. Measurements (5 tests)
Tests for historical measurement querying:
- ✓ GET `/api/measurements/:roomId` returns measurements in time range
- ✓ GET `/api/measurements/:roomId` returns 404 for nonexistent room
- ✓ GET `/api/measurements/:roomId` returns empty array when no data in range
- ✓ GET `/api/measurements/:roomId` rejects invalid date range
- ✓ GET `/api/measurements/:roomId` supports hourly and daily intervals

### 7. Logs (4 tests)
Tests for event logging and log retrieval:
- ✓ GET `/api/logs` returns list of logs with default pagination
- ✓ GET `/api/logs` supports pagination
- ✓ GET `/api/logs/:logId` returns specific log
- ✓ GET `/api/logs/:logId` returns 404 for nonexistent log

### 8. Health Check (1 test)
Tests for service health status:
- ✓ GET `/health` returns status ok

### 9. End-to-End Workflows (2 tests)
Integration tests for complete user workflows:
- ✓ Complete workflow: auth → webhook → query measurements → control window
- ✓ Multi-room scenario with independent measurements and controls

## Test Infrastructure

### InMemoryDatabase
A mock implementation of `AppDatabaseLike` that provides:
- User authentication and JWT verification
- Room and window CRUD operations
- Measurement storage and aggregation
- Window control state tracking
- Event logging

### Utility Functions

**encodePayload(roomId, measurements, windows?)**
Encodes measurements into LoRaWAN hex payload format matching the gateway protocol.

**makeRequest(app, method, path, body?, headers?)**
Helper for making authenticated HTTP requests to the app, with automatic JSON parsing.

## Running the Tests

```bash
# Run all tests
npm test

# Run only integration tests
npm test integration.test.ts

# Run with coverage
npm test -- --coverage

# Run in watch mode
npm test -- --watch
```

## Key Testing Patterns

### Room IDs
Room IDs are limited to 0-255 (uint8) in the payload encoding. The test suite uses room IDs: 10-40, 80-81 to avoid conflicts.

### Payload Encoding
The `encodePayload()` function encodes measurements into a specific binary format:
- Byte 0: Room ID
- Bytes 1-2: CO₂ (uint16 big-endian)
- Byte 3: Temperature (int8, offset by 50°C)
- Byte 4: Humidity (uint8)
- Byte 5: Battery level (uint8)
- Byte 6: Flags (manual override + error code)
- Byte 7: Window count
- Bytes 8+: Window records (index + angle pairs)

### Authentication Flow
Tests follow this pattern:
1. Create test app with InMemoryDatabase
2. Call POST `/api/auth/login` with credentials
3. Extract `accessToken` from response
4. Include token in subsequent requests as Bearer token in Authorization header

### Measurement Queries
Measurement tests verify:
- Time range filtering
- Interval aggregation (hour/day)
- Empty result handling
- Date range validation

## Coverage Summary

The integration tests cover:
- **All authentication flows** (login, refresh, validation)
- **All authorization checks** (protected endpoints)
- **Full gateway webhook lifecycle** (ingestion, room/window creation)
- **Room management** (listing, status queries, filtering)
- **Window control** (angle updates, validation)
- **Measurement queries** (time ranges, aggregation)
- **Logging** (list, paginate, retrieve)
- **Error cases** (404s, 400s, validation errors)
- **Multi-room scenarios** (independent state)
- **Complete workflows** (end-to-end user journeys)

## Adding New Tests

To add new integration tests:

1. Add test to appropriate `describe()` block or create new one
2. Use `InMemoryDatabase` for test isolation
3. Use `makeRequest()` helper for API calls
4. Follow naming convention: "should X when Y"
5. Verify both success and error cases
6. Include assertions on response status and body

Example:
```typescript
test("GET /api/example returns data", async () => {
  const database = new InMemoryDatabase();
  const app = await createApp(database);

  // Setup
  const loginResp = await makeRequest(app, "POST", "/api/auth/login", {
    username: env.ADMIN_USERNAME,
    password: env.ADMIN_PASSWORD
  });
  const token = (loginResp.body as any).accessToken;

  // Action
  const response = await makeRequest(app, "GET", "/api/example", undefined, {
    authorization: `Bearer ${token}`
  });

  // Assert
  assert.equal(response.statusCode, 200);
  assert.equal((response.body as any).example, "value");
});
```
