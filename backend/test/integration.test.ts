import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test, describe } from "vitest";
import { createApp } from "../src/app";
import { env } from "cloudflare:workers";
import { computeRoomStatus, truncateToInterval } from "../src/lib/status";
import { hashPassword } from "../src/lib/password";
import type {
  AppDatabaseLike,
  LogRecord,
  MeasurementHistoryRow,
  MeasurementRecord,
  RoomRecord,
  RoomStatusResponse,
  WindowControlRecord,
  WindowRecord,
  WindowState
} from "../src/lib/database";

/**
 * Encodes measurements into the hex payload format.
 * Byte layout:
 * - Byte 0: Room ID (uint8)
 * - Bytes 1-2: CO₂ (uint16 big-endian, 0-65535 ppm)
 * - Bytes 3-4: Temperature (int16, in °C * 10)
 * - Bytes 5-6: Humidity (uint16, in % * 10)
 * - Byte 7: Battery level (uint8, 0-100%)
 * - Byte 8: Window count (uint8)
 * - Bytes 9+: Repeated window records (3 bytes each): [window index, window angle, flags (bit 0: manual override)]
 */
function encodePayload(roomId: number, measurements: {
  co2: number;
  temperature: number;
  humidity: number;
  batteryLevel: number;
  manualOverride: boolean;
}, windows: Array<{ windowId: number; windowAngle: number }> = []): string {
  const buffer = Buffer.alloc(9 + windows.length * 3);
  buffer.writeUInt8(roomId, 0);
  buffer.writeUInt16BE(measurements.co2, 1);
  buffer.writeInt16BE(Math.round(measurements.temperature * 10), 3);
  buffer.writeUInt16BE(Math.round(measurements.humidity * 10), 5);
  buffer.writeUInt8(measurements.batteryLevel, 7);
  buffer.writeUInt8(windows.length, 8);

  windows.forEach((window, index) => {
    const offset = 9 + index * 3;
    buffer.writeUInt8(window.windowId, offset);
    buffer.writeUInt8(window.windowAngle, offset + 1);
    const flags = measurements.manualOverride ? 0x01 : 0x00;
    buffer.writeUInt8(flags, offset + 2);
  });

  return buffer.toString("hex");
}

async function makeRequest(
  app: Awaited<ReturnType<typeof createApp>>,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ statusCode: number; body: unknown }> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const response = await app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...headers
      },
      body: payload
    })
  );

  let responseBody: unknown;
  const contentType = response.headers.get("content-type");
  if (contentType?.includes("application/json")) {
    responseBody = await response.json();
  } else {
    responseBody = await response.text();
  }

  return {
    statusCode: response.status,
    body: responseBody
  };
}

type UserRecord = {
  userId: string;
  username: string;
  passwordHash: string;
  createdAt: string;
};

class InMemoryDatabase implements AppDatabaseLike {
  private readonly users = new Map<string, UserRecord>();
  private readonly rooms = new Map<number, RoomRecord>();
  private readonly windows = new Map<string, WindowRecord>();
  private readonly measurements: MeasurementRecord[] = [];
  private readonly windowControls = new Map<string, WindowControlRecord>();
  private readonly logs: LogRecord[] = [];

  private windowKey(roomId: number, windowId: number): string {
    return `${roomId}:${windowId}`;
  }

  async seedAdminUser(username: string, password: string): Promise<void> {
    if (this.users.has(username)) {
      return;
    }

    const now = new Date().toISOString();
    this.users.set(username, {
      userId: crypto.randomUUID(),
      username,
      passwordHash: hashPassword(password),
      createdAt: now
    });
  }

  async findUserByUsername(username: string): Promise<{ userId: string; username: string; passwordHash: string } | null> {
    const user = this.users.get(username);
    return user ? { userId: user.userId, username: user.username, passwordHash: user.passwordHash } : null;
  }

  async upsertRoom(roomId: number, name?: string): Promise<RoomRecord> {
    const now = new Date().toISOString();
    const existing = this.rooms.get(roomId);
    const room: RoomRecord = {
      roomId,
      name: name ?? this.roomNameFromId(roomId),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    };

    this.rooms.set(roomId, room);
    return room;
  }

  async roomExists(roomId: number): Promise<boolean> {
    return this.rooms.has(roomId);
  }

  async getRoom(roomId: number): Promise<RoomRecord | null> {
    return this.rooms.get(roomId) ?? null;
  }

  async listRooms(): Promise<RoomStatusResponse[]> {
    const rooms = Array.from(this.rooms.values()).sort((left, right) => {
      const nameComparison = left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
      return nameComparison !== 0 ? nameComparison : left.roomId - right.roomId;
    });

    return rooms.flatMap((room) => {
      const latestMeasurement = this.measurements
        .filter((measurement) => measurement.roomId === room.roomId)
        .sort((left, right) => right.timestamp.localeCompare(left.timestamp))[0];

      if (!latestMeasurement) return [];

      const windows = this.roomWindows(room.roomId);
      if (windows.length === 0) return [];

      const batteryLevel = windows.map((w) => this.windowControls.get(this.windowKey(w.roomId, w.windowId))?.batteryLevel).find((b) => b != null) ?? 0;

      return [this.toRoomStatusResponse(room, latestMeasurement, batteryLevel, windows)];
    });
  }

  async getRoomStatus(roomId: number): Promise<RoomStatusResponse | null> {
    const room = this.rooms.get(roomId);
    if (!room) return null;

    const latestMeasurement = this.measurements
      .filter((measurement) => measurement.roomId === roomId)
      .sort((left, right) => right.timestamp.localeCompare(left.timestamp))[0];

    if (!latestMeasurement) return null;

    const windows = this.roomWindows(roomId);
    if (windows.length === 0) return null;

    const batteryLevel = windows.map((w) => this.windowControls.get(this.windowKey(w.roomId, w.windowId))?.batteryLevel).find((b) => b != null) ?? 0;

    return this.toRoomStatusResponse(room, latestMeasurement, batteryLevel, windows);
  }

  async insertMeasurement(input: {
    measurementId: string;
    roomId: number;
    timestamp: string;
    co2: number;
    temperature: number;
    humidity: number;
  }): Promise<MeasurementRecord> {
    this.measurements.push(input);
    return input;
  }

  async listMeasurements(roomId: number, from: string, to: string, interval: "hour" | "day"): Promise<MeasurementHistoryRow[]> {
    const rows = this.measurements
      .filter((measurement) => measurement.roomId === roomId && measurement.timestamp >= from && measurement.timestamp <= to)
      .sort((left, right) => left.timestamp.localeCompare(right.timestamp));

    const groups = new Map<string, { timestamp: string; co2: number[]; temperature: number[]; humidity: number[] }>();

    for (const row of rows) {
      const key = truncateToInterval(new Date(row.timestamp), interval);
      const bucket = groups.get(key) ?? { timestamp: key, co2: [], temperature: [], humidity: [] };
      bucket.co2.push(row.co2);
      bucket.temperature.push(row.temperature);
      bucket.humidity.push(row.humidity);
      groups.set(key, bucket);
    }

    return Array.from(groups.values()).map((bucket) => ({
      timestamp: bucket.timestamp,
      co2: average(bucket.co2),
      temperature: average(bucket.temperature),
      humidity: average(bucket.humidity)
    }));
  }

  async getWindowControl(roomId: number, windowId: number): Promise<WindowControlRecord | null> {
    return this.windowControls.get(this.windowKey(roomId, windowId)) ?? null;
  }

  async upsertWindowControl(input: {
    windowId: number;
    roomId: number;
    angle: number;
    manualOverride: boolean;
  }): Promise<WindowControlRecord> {
    const updatedAt = new Date().toISOString();
    const key = this.windowKey(input.roomId, input.windowId);
    const existing = this.windowControls.get(key);
    const record: WindowControlRecord = {
      windowId: input.windowId,
      roomId: input.roomId,
      angle: input.angle,
      batteryLevel: existing?.batteryLevel ?? null,
      manualOverride: input.manualOverride,
      updatedAt
    };
    this.windowControls.set(key, record);
    return record;
  }

  async ensureWindowControlFromMeasurement(
    windowId: number,
    roomId: number,
    angle: number,
    manualOverride: boolean,
    _co2: number,
    _temperature: number,
    _humidity: number,
    batteryLevel: number,
    _timestamp: string
  ): Promise<void> {
    const updatedAt = new Date().toISOString();
    const record: WindowControlRecord = { windowId, roomId, angle, batteryLevel, manualOverride, updatedAt };
    this.windowControls.set(this.windowKey(roomId, windowId), record);
  }

  async listWindows(roomId: number): Promise<WindowRecord[]> {
    return Array.from(this.windows.values())
      .filter((window) => window.roomId === roomId)
      .sort((left, right) => {
        const nameComparison = left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
        return nameComparison !== 0 ? nameComparison : left.windowId - right.windowId;
      });
  }

  async getWindow(roomId: number, windowId: number): Promise<WindowRecord | null> {
    return this.windows.get(this.windowKey(roomId, windowId)) ?? null;
  }

  async createWindow(input: { windowId: number; roomId: number; name?: string }): Promise<WindowRecord> {
    const now = new Date().toISOString();
    const windowName = input.name ?? `Window ${input.windowId}`;
    const window: WindowRecord = {
      windowId: input.windowId,
      roomId: input.roomId,
      name: windowName,
      manualOverride: false,
      updatedAt: now
    };
    this.windows.set(this.windowKey(input.roomId, input.windowId), window);
    return window;
  }

  async insertLog(input: {
    logId: string;
    timestamp: string;
    roomId: number | null;
    eventType: LogRecord["eventType"];
    description: string;
    details: Record<string, unknown>;
    severityLevel: LogRecord["severityLevel"];
  }): Promise<LogRecord> {
    const record: LogRecord = input;
    this.logs.push(record);
    return record;
  }

  async listLogs(filters: {
    roomId?: number;
    eventType?: LogRecord["eventType"];
    limit: number;
    offset: number;
  }): Promise<{ logs: LogRecord[]; total: number }> {
    const filtered = this.logs
      .filter((log) => (filters.roomId ? log.roomId === filters.roomId : true))
      .filter((log) => (filters.eventType ? log.eventType === filters.eventType : true))
      .sort((left, right) => right.timestamp.localeCompare(left.timestamp));

    return {
      total: filtered.length,
      logs: filtered.slice(filters.offset, filters.offset + filters.limit)
    };
  }

  async getLog(logId: string): Promise<LogRecord | null> {
    return this.logs.find((log) => log.logId === logId) ?? null;
  }

  private roomNameFromId(roomId: number): string {
    return String(roomId)
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ") || String(roomId);
  }

  private roomWindows(roomId: number): WindowRecord[] {
    return Array.from(this.windows.values())
      .filter((w) => w.roomId === roomId)
      .sort((l, r) => {
        const nameComp = l.name.localeCompare(r.name, undefined, { sensitivity: "base" });
          return nameComp !== 0 ? nameComp : l.windowId - r.windowId;
      });
  }

  private toRoomStatusResponse(
    room: RoomRecord,
    measurement: MeasurementRecord,
    batteryLevel: number,
    roomWindowRecords: WindowRecord[]
  ): RoomStatusResponse {
    const windows: WindowState[] = roomWindowRecords.map((w) => {
      const control = this.windowControls.get(this.windowKey(w.roomId, w.windowId));
      return { windowId: w.windowId, name: w.name, angle: control?.angle ?? 0, manualOverride: control?.manualOverride ?? false };
    });

    return {
      roomId: room.roomId,
      name: room.name,
      co2: measurement.co2,
      temperature: measurement.temperature,
      humidity: measurement.humidity,
      batteryLevel,
      updatedAt: measurement.timestamp,
      status: computeRoomStatus(measurement.co2),
      windows,
    };
  }
}

function average(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

// ============================================================================
// AUTHENTICATION TESTS
// ============================================================================

describe("Authentication", () => {
  test("login succeeds with valid credentials", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const response = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    assert.equal(response.statusCode, 200);
    const body = response.body as any;
    assert.equal(typeof body.accessToken, "string");
    assert.equal(typeof body.refreshToken, "string");
    assert.equal(body.expiresIn, 3600);
  });

  test("login fails with invalid username", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const response = await makeRequest(app, "POST", "/api/auth/login", {
      username: "nonexistent_user",
      password: env.ADMIN_PASSWORD
    });

    assert.equal(response.statusCode, 401);
    const body = response.body as any;
    assert.equal(body.message, "Invalid credentials");
  });

  test("login fails with invalid password", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const response = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: "wrong_password"
    });

    assert.equal(response.statusCode, 401);
    const body = response.body as any;
    assert.equal(body.message, "Invalid credentials");
  });

  test("login fails with missing fields", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const response = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME
    });

    assert.equal(response.statusCode, 400);
    const body = response.body as any;
    assert.equal(body.message, "Missing fields");
  });

  test("refresh token generates new access token", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // First login
    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const refreshToken = (loginResponse.body as any).refreshToken;

    // Refresh
    const refreshResponse = await makeRequest(app, "POST", "/api/auth/refresh", {
      refreshToken
    });

    assert.equal(refreshResponse.statusCode, 200);
    const body = refreshResponse.body as any;
    assert.equal(typeof body.accessToken, "string");
    assert.equal(body.expiresIn, 3600);
  });

  test("refresh fails with invalid token", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const response = await makeRequest(app, "POST", "/api/auth/refresh", {
      refreshToken: "invalid_token_123"
    });

    assert.equal(response.statusCode, 401);
    const body = response.body as any;
    assert.equal(body.message, "Invalid or expired refresh token");
  });

  test("refresh fails with missing refresh token", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const response = await makeRequest(app, "POST", "/api/auth/refresh", {});

    assert.equal(response.statusCode, 400);
    const body = response.body as any;
    assert.equal(body.message, "Missing refresh token");
  });
});

// ============================================================================
// AUTHORIZATION TESTS
// ============================================================================

describe("Authorization", () => {
  test("GET /api/rooms requires authentication", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const response = await makeRequest(app, "GET", "/api/rooms");

    assert.equal(response.statusCode, 401);
  });

  test("GET /api/rooms/:roomId requires authentication", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const response = await makeRequest(app, "GET", "/api/rooms/1");

    assert.equal(response.statusCode, 401);
  });

  test("GET /api/rooms/:roomId/windows requires authentication", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const response = await makeRequest(app, "GET", "/api/rooms/1/windows");

    assert.equal(response.statusCode, 401);
  });

  test("POST /api/gateway/webhook requires bearer token", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "123",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(1, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 30 }])
    };

    const response = await makeRequest(app, "POST", "/api/gateway/webhook", payload);

    assert.equal(response.statusCode, 401);
  });
});

// ============================================================================
// GATEWAY WEBHOOK TESTS
// ============================================================================

describe("Gateway Webhook", () => {
  test("webhook ingests valid measurement payload", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "123",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(10, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 30 }])
    };

    const response = await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    assert.equal(response.statusCode, 200);
  });

  test("webhook creates room from first measurement", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "456",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(11, {
        co2: 1300,
        temperature: 21,
        humidity: 50,
        batteryLevel: 87,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 45 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    // Login to verify
    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    // Check rooms list
    const roomsResponse = await makeRequest(app, "GET", "/api/rooms", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(roomsResponse.statusCode, 200);
    const rooms = (roomsResponse.body as any).rooms;
    assert.equal(rooms.length, 1);
    assert.equal(rooms[0].roomId, 11);
  });

  test("webhook creates window from measurement", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "789",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(12, {
        co2: 1100,
        temperature: 23,
        humidity: 48,
        batteryLevel: 90,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 50 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    // Login and check windows
    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const windowsResponse = await makeRequest(app, "GET", "/api/rooms/12/windows", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(windowsResponse.statusCode, 200);
    const windows = (windowsResponse.body as any).windows;
    assert.equal(windows.length, 1);
    assert.equal(windows[0].windowId, 1);
  });

  test("webhook handles multiple windows in one payload", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const payload = {
      cmd: "rx",
      seqno: 2,
      EUI: "111",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(13, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [
        { windowId: 1, windowAngle: 30 },
        { windowId: 2, windowAngle: 55 },
        { windowId: 3, windowAngle: 70 }
      ])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    // Login and check windows
    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const windowsResponse = await makeRequest(app, "GET", "/api/rooms/13/windows", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(windowsResponse.statusCode, 200);
    const windows = (windowsResponse.body as any).windows;
    assert.equal(windows.length, 3);
    assert.equal(windows[0].windowId, 1);
    assert.equal(windows[1].windowId, 2);
    assert.equal(windows[2].windowId, 3);
  });

  test("webhook updates existing window state", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // First measurement
    const payload1 = {
      cmd: "rx",
      seqno: 1,
      EUI: "222",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(14, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 30 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload1, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    // Login
    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    // Second measurement with different CO2
    const payload2 = {
      cmd: "rx",
      seqno: 2,
      EUI: "222",
      ts: Date.now() + 1000,
      fcnt: 1,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(14, {
        co2: 2000,
        temperature: 24,
        humidity: 55,
        batteryLevel: 83,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 50 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload2, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    // Check updated room status
    const roomResponse = await makeRequest(app, "GET", "/api/rooms/14", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(roomResponse.statusCode, 200);
    const room = roomResponse.body as any;
    assert.equal(room.co2, 2000);
    assert.equal(room.temperature, 24);
    assert.equal(room.humidity, 55);
  });
});

// ============================================================================
// ROOMS TESTS
// ============================================================================

describe("Rooms", () => {
  test("GET /api/rooms returns empty list initially", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "GET", "/api/rooms", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 200);
    const body = response.body as any;
    assert.equal(body.rooms.length, 0);
  });

  test("GET /api/rooms lists all rooms with latest measurements", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Create two rooms via webhook
    for (const roomId of [20, 21]) {
      const windowId = roomId === 20 ? 1 : 2;
      const payload = {
        cmd: "rx",
        seqno: 1,
        EUI: `eui-${roomId}`,
        ts: Date.now(),
        fcnt: 0,
        port: 1,
        freq: 867700000,
        rssi: -100,
        snr: -5,
        toa: 1000,
        dr: "SF12 BW125 4/5",
        ack: false,
        bat: 100,
        offline: false,
        confirmed: true,
        devaddr: "device-1",
          data: encodePayload(roomId, {
          co2: 1200,
          temperature: 22,
          humidity: 45,
          batteryLevel: 85,
          manualOverride: false
          }, [{ windowId, windowAngle: 30 }])
      };

      await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
        authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
      });
    }

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "GET", "/api/rooms", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 200);
    const rooms = (response.body as any).rooms;
    assert.equal(rooms.length, 2);
    assert.equal(rooms[0].roomId, 20);
    assert.equal(rooms[1].roomId, 21);
  });

  test("GET /api/rooms/:roomId returns room status", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Create room
    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "eui-200",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(22, {
        co2: 2500,
        temperature: 25,
        humidity: 60,
        batteryLevel: 80,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 45 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "GET", "/api/rooms/22", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 200);
    const body = response.body as any;
    assert.equal(body.roomId, 22);
    assert.equal(body.co2, 2500);
    assert.equal(body.temperature, 25);
    assert.equal(body.humidity, 60);
  });

  test("GET /api/rooms/:roomId returns 404 for nonexistent room", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "GET", "/api/rooms/999", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 404);
  });

  test("GET /api/rooms/:roomId validates room ID format", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "GET", "/api/rooms/invalid", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 404);
  });
});

// ============================================================================
// WINDOWS TESTS
// ============================================================================

describe("Windows", () => {
  test("GET /api/rooms/:roomId/windows lists windows in room", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Create room with multiple windows
    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "eui-30",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(30, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [
        { windowId: 1, windowAngle: 30 },
        { windowId: 2, windowAngle: 50 }
      ])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "GET", "/api/rooms/30/windows", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 200);
    const windows = (response.body as any).windows;
    assert.equal(windows.length, 2);
  });

  test("GET /api/rooms/:roomId/windows/:windowId returns window details", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Create room with window
    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "eui-31",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(31, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 30 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "GET", "/api/rooms/31/windows/1", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 200);
    const body = response.body as any;
    assert.equal(body.windowId, 1);
    assert.equal(body.roomId, 31);
  });

  test("GET /api/rooms/:roomId/windows/:windowId returns 404 for nonexistent window", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Create room
    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "eui-32",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(32, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 30 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "GET", "/api/rooms/32/windows/32-999", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 404);
  });

  test("POST /api/rooms/:roomId/windows/:windowId/control updates window angle", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Create room with window
    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "eui-33",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(33, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 30 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "POST", "/api/rooms/33/windows/1/control", {
      angle: 75
    }, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 200);
    const body = response.body as any;
    assert.equal(body.success, true);
  });

  test("POST /api/rooms/:roomId/windows/:windowId/control rejects invalid angle", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Create room with window
    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "eui-34",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(34, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 30 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    // Test angle > 100
    const response1 = await makeRequest(app, "POST", "/api/rooms/34/windows/1/control", {
      angle: 150
    }, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response1.statusCode, 400);

    // Test negative angle
    const response2 = await makeRequest(app, "POST", "/api/rooms/34/windows/1/control", {
      angle: -10
    }, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response2.statusCode, 400);
  });
});

// ============================================================================
// MEASUREMENTS TESTS
// ============================================================================

describe("Measurements", () => {
  test("GET /api/measurements/:roomId returns measurements in time range", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Create room with measurement
    const now = new Date();
    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "eui-35",
      ts: now.getTime(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(35, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 30 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const fromDate = new Date(now.getTime() - 3600000).toISOString();
    const toDate = new Date(now.getTime() + 3600000).toISOString();

    const response = await makeRequest(app, "GET", `/api/measurements/35?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`, undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 200);
    const body = response.body as any;
    assert.equal(body.data.length, 1);
    assert.equal(body.data[0].co2, 1200);
    assert.equal(body.data[0].temperature, 22);
  });

  test("GET /api/measurements/:roomId returns 404 for nonexistent room", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const now = new Date();
    const fromDate = new Date(now.getTime() - 3600000).toISOString();
    const toDate = new Date(now.getTime() + 3600000).toISOString();

    const response = await makeRequest(app, "GET", `/api/measurements/250?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`, undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 404);
  });

  test("GET /api/measurements/:roomId returns empty array when no data in range", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Create room
    const now = new Date();
    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "eui-36",
      ts: now.getTime(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(36, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 30 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    // Query with range before measurement
    const fromDate = new Date(now.getTime() - 86400000 * 7).toISOString();
    const toDate = new Date(now.getTime() - 86400000 * 6).toISOString();

    const response = await makeRequest(app, "GET", `/api/measurements/36?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`, undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 200);
    const body = response.body as any;
    assert.equal(body.data.length, 0);
  });

  test("GET /api/measurements/:roomId rejects invalid date range", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Create room first
    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "eui-37",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(37, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 30 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "GET", `/api/measurements/37?from=invalid&to=2026-01-01T00:00:00.000Z`, undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 400);
  });

  test("GET /api/measurements/:roomId supports hourly and daily intervals", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Create room
    const now = new Date();
    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "eui-38",
      ts: now.getTime(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(38, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 30 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const fromDate = new Date(now.getTime() - 3600000).toISOString();
    const toDate = new Date(now.getTime() + 3600000).toISOString();

    // Test hourly
    const hourlyResponse = await makeRequest(app, "GET", `/api/measurements/38?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}&interval=hour`, undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(hourlyResponse.statusCode, 200);
    const hourlyBody = hourlyResponse.body as any;
    assert.equal(hourlyBody.granularity, "hour");

    // Test daily
    const dailyResponse = await makeRequest(app, "GET", `/api/measurements/38?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}&interval=day`, undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(dailyResponse.statusCode, 200);
    const dailyBody = dailyResponse.body as any;
    assert.equal(dailyBody.granularity, "day");
  });
});

// ============================================================================
// LOGS TESTS
// ============================================================================

describe("Logs", () => {
  test("GET /api/logs returns list of logs with default pagination", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Create some logs by sending a measurement
    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "eui-39",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(39, {
        co2: 1200,
        temperature: 22,
        humidity: 45,
        batteryLevel: 85,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 30 }])
    };

    await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "GET", "/api/logs", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 200);
    const body = response.body as any;
    assert.equal(typeof body.logs, "object");
    assert.equal(typeof body.total, "number");
    assert.equal(typeof body.limit, "number");
    assert.equal(typeof body.offset, "number");
  });

  test("GET /api/logs supports pagination", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "GET", "/api/logs?limit=50&offset=0", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 200);
    const body = response.body as any;
    assert.equal(body.limit, 50);
    assert.equal(body.offset, 0);
  });

  test("GET /api/logs/:logId returns specific log", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Insert a log directly
    const logId = crypto.randomUUID();
    const now = new Date().toISOString();
    await database.insertLog({
      logId,
      timestamp: now,
      roomId: 1,
      eventType: "measurement",
      description: "Test log entry",
      details: { test: true },
      severityLevel: "info"
    });

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "GET", `/api/logs/${logId}`, undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 200);
    const body = response.body as any;
    assert.equal(body.logId, logId);
    assert.equal(body.description, "Test log entry");
  });

  test("GET /api/logs/:logId returns 404 for nonexistent log", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    const response = await makeRequest(app, "GET", `/api/logs/nonexistent-log-id`, undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(response.statusCode, 404);
  });
});

// ============================================================================
// HEALTH CHECK TESTS
// ============================================================================

describe("Health Check", () => {
  test("GET /health returns status ok", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const response = await makeRequest(app, "GET", "/health");

    assert.equal(response.statusCode, 200);
    const body = response.body as any;
    assert.equal(body.status, "ok");
  });
});

// ============================================================================
// END-TO-END WORKFLOW TESTS
// ============================================================================

describe("End-to-End Workflows", () => {
  test("complete workflow: auth → webhook → query measurements → control window", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    // Step 1: Login
    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    assert.equal(loginResponse.statusCode, 200);
    const accessToken = (loginResponse.body as any).accessToken;

    // Step 2: Receive webhook measurement
    const payload = {
      cmd: "rx",
      seqno: 1,
      EUI: "eui-end-to-end",
      ts: Date.now(),
      fcnt: 0,
      port: 1,
      freq: 867700000,
      rssi: -100,
      snr: -5,
      toa: 1000,
      dr: "SF12 BW125 4/5",
      ack: false,
      bat: 100,
      offline: false,
      confirmed: true,
      devaddr: "device-1",
      data: encodePayload(40, {
        co2: 1500,
        temperature: 23,
        humidity: 50,
        batteryLevel: 85,
        manualOverride: false
      }, [{ windowId: 1, windowAngle: 40 }])
    };

    const webhookResponse = await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
      authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
    });

    assert.equal(webhookResponse.statusCode, 200);

    // Step 3: Get room status
    const roomResponse = await makeRequest(app, "GET", "/api/rooms/40", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(roomResponse.statusCode, 200);
    const room = roomResponse.body as any;
    assert.equal(room.co2, 1500);
    assert.equal(room.windows.length, 1);

    // Step 4: Query measurements
    const now = new Date();
    const fromDate = new Date(now.getTime() - 3600000).toISOString();
    const toDate = new Date(now.getTime() + 3600000).toISOString();

    const measurementsResponse = await makeRequest(app, "GET", `/api/measurements/40?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`, undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(measurementsResponse.statusCode, 200);
    const measurements = (measurementsResponse.body as any).data;
    assert.equal(measurements.length, 1);
    assert.equal(measurements[0].co2, 1500);

    // Step 5: Control window
    const controlResponse = await makeRequest(app, "POST", "/api/rooms/40/windows/1/control", {
      angle: 80
    }, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(controlResponse.statusCode, 200);
    const control = controlResponse.body as any;
    assert.equal(control.success, true);

    // Step 6: Verify window was updated
    const windowStatusResponse = await makeRequest(app, "GET", "/api/rooms/40", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(windowStatusResponse.statusCode, 200);
    const updatedRoom = windowStatusResponse.body as any;
    assert.equal(updatedRoom.windows[0].angle, 80);
    assert.equal(updatedRoom.windows[0].manualOverride, true);
  });

  test("multi-room scenario with independent measurements and controls", async () => {
    const database = new InMemoryDatabase();
    const app = await createApp(database);

    const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD
    });

    const accessToken = (loginResponse.body as any).accessToken;

    // Create two separate rooms
    for (const roomId of [80, 81]) {
      const windowId = roomId === 80 ? 1 : 2;
      const payload = {
        cmd: "rx",
        seqno: 1,
        EUI: `eui-${roomId}`,
        ts: Date.now(),
        fcnt: 0,
        port: 1,
        freq: 867700000,
        rssi: -100,
        snr: -5,
        toa: 1000,
        dr: "SF12 BW125 4/5",
        ack: false,
        bat: 100,
        offline: false,
        confirmed: true,
        devaddr: "device-1",
        data: encodePayload(roomId, {
          co2: 1000 + roomId * 10,
          temperature: 20 + roomId / 100,
          humidity: 40 + roomId / 100,
          batteryLevel: 80 + roomId / 100,
          manualOverride: false
        }, [{ windowId, windowAngle: 30 + roomId / 10 }])
      };

      await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
        authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
      });
    }

    // Verify both rooms exist
    const roomsResponse = await makeRequest(app, "GET", "/api/rooms", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(roomsResponse.statusCode, 200);
    const rooms = (roomsResponse.body as any).rooms;
    assert.equal(rooms.length, 2);

    // Control each room independently
    const control1 = await makeRequest(app, "POST", "/api/rooms/80/windows/1/control", {
      angle: 50
    }, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(control1.statusCode, 200);

    const control2 = await makeRequest(app, "POST", "/api/rooms/81/windows/2/control", {
      angle: 70
    }, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal(control2.statusCode, 200);

    // Verify independent state
    const room1 = await makeRequest(app, "GET", "/api/rooms/80", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    const room2 = await makeRequest(app, "GET", "/api/rooms/81", undefined, {
      authorization: `Bearer ${accessToken}`
    });

    assert.equal((room1.body as any).windows[0].angle, 50);
    assert.equal((room2.body as any).windows[0].angle, 70);
  });
});
