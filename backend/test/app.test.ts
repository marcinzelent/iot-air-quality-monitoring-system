import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test, vi } from "vitest";
import { createApp } from "../src/app";
import { computeRoomStatus, truncateToInterval } from "../src/lib/status";
import { hashPassword } from "../src/lib/password";

const env = vi.hoisted(() => ({
  ADMIN_USERNAME: "admin",
  ADMIN_PASSWORD: "password123",
  WEBHOOK_AUTH_TOKEN: "webhook-token-secret",
  JWT_SECRET: "jwt-secret",
  JWT_REFRESH_SECRET: "jwt-refresh-secret",
  DB: undefined as any,
  NODE_ENV: "test"
}));

vi.mock("cloudflare:workers", () => ({
  env
}));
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

  return {
    statusCode: response.status,
    body: await response.json()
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

test("backend supports auth, ingestion, querying, and control", async () => {
  const database = new InMemoryDatabase();
  const app = await createApp(database);

  const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
    username: env.ADMIN_USERNAME,
    password: env.ADMIN_PASSWORD
  });

  assert.equal(loginResponse.statusCode, 200);

  const accessToken = (loginResponse.body as { accessToken: string }).accessToken;
  assert.equal(typeof accessToken, "string");

  const payload = {
    cmd: "rx",
    seqno: 598,
    EUI: "42",
    ts: Date.now(),
    fcnt: 0,
    port: 1,
    freq: 867700000,
    rssi: -114,
    snr: -16,
    toa: 1155,
    dr: "SF12 BW125 4/5",
    ack: false,
    bat: 88,
    offline: false,
    confirmed: true,
    devaddr: "device-1",
    data: encodePayload(42, {
      co2: 1400,
      temperature: 22.5,
      humidity: 40,
      batteryLevel: 88,
      manualOverride: false
    }, [{ windowId: 1, windowAngle: 35 }])
  };

  const webhookResponse = await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
    authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
  });

  assert.equal(webhookResponse.statusCode, 200);

  const unauthorizedResponse = await makeRequest(app, "GET", "/api/rooms");
  assert.equal(unauthorizedResponse.statusCode, 401);

  const roomsResponse = await makeRequest(app, "GET", "/api/rooms", undefined, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal(roomsResponse.statusCode, 200);
  assert.equal((roomsResponse.body as { rooms: Array<{ roomId: number }> }).rooms[0].roomId, 42);

  const roomResponse = await makeRequest(app, "GET", "/api/rooms/42", undefined, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal(roomResponse.statusCode, 200);
  assert.equal((roomResponse.body as { status: string }).status, "poor");

  const measurementsResponse = await makeRequest(app, "GET", `/api/measurements/42?from=${encodeURIComponent("2026-01-01T00:00:00.000Z")}&to=${encodeURIComponent("2027-01-01T00:00:00.000Z")}`, undefined, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal(measurementsResponse.statusCode, 200);
  assert.equal((measurementsResponse.body as { data: unknown[] }).data.length, 1);

  // Window is automatically created from the gateway measurement, so we can now control it
  const controlResponse = await makeRequest(app, "POST", "/api/rooms/42/windows/1/control", {
    angle: 60
  }, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal(controlResponse.statusCode, 200);
  assert.equal((controlResponse.body as { success: boolean }).success, true);

  const controlStatusResponse = await makeRequest(app, "GET", "/api/rooms/42/windows/1/control", undefined, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal(controlStatusResponse.statusCode, 200);
  assert.equal((controlStatusResponse.body as { angle: number }).angle, 60);
  assert.equal((controlStatusResponse.body as { manualOverride: boolean }).manualOverride, true);
});

test("gateway webhook can ingest multiple windows in one payload", async () => {
  const database = new InMemoryDatabase();
  const app = await createApp(database);

  const payload = {
    cmd: "rx",
    seqno: 600,
    EUI: "42",
    ts: Date.now(),
    fcnt: 0,
    port: 1,
    freq: 867700000,
    rssi: -114,
    snr: -16,
    toa: 1155,
    dr: "SF12 BW125 4/5",
    ack: false,
    bat: 88,
    offline: false,
    confirmed: true,
    devaddr: "device-1",
    data: encodePayload(42, {
      co2: 1200,
      temperature: 21,
      humidity: 45,
      batteryLevel: 90,
      manualOverride: true
    }, [
      { windowId: 1, windowAngle: 30 },
      { windowId: 2, windowAngle: 55 }
    ])
  };

  const webhookResponse = await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
    authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
  });

  assert.equal(webhookResponse.statusCode, 200);

  const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
    username: env.ADMIN_USERNAME,
    password: env.ADMIN_PASSWORD
  });

  assert.equal(loginResponse.statusCode, 200);

  const accessToken = (loginResponse.body as { accessToken: string }).accessToken;

  const authorizedWindowsResponse = await makeRequest(app, "GET", "/api/rooms/42/windows", undefined, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal(authorizedWindowsResponse.statusCode, 200);
  assert.equal((authorizedWindowsResponse.body as { windows: Array<{ windowId: number }> }).windows.length, 2);

  const windows = (authorizedWindowsResponse.body as { windows: Array<{ windowId: number; roomId: number }> }).windows;
  assert.equal(windows[0].windowId, 1);
  assert.equal(windows[1].windowId, 2);

  const secondWindowControl = await makeRequest(app, "GET", "/api/rooms/42/windows/2/control", undefined, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal(secondWindowControl.statusCode, 200);
  assert.equal((secondWindowControl.body as { angle: number }).angle, 55);
});

test("moderate room status triggers automatic 30 degree window opening", async () => {
  const database = new InMemoryDatabase();
  const app = await createApp(database);

  const payload = {
    cmd: "rx",
    seqno: 601,
    EUI: "42",
    ts: Date.now(),
    fcnt: 0,
    port: 1,
    freq: 867700000,
    rssi: -114,
    snr: -16,
    toa: 1155,
    dr: "SF12 BW125 4/5",
    ack: false,
    bat: 88,
    offline: false,
    confirmed: true,
    devaddr: "device-1",
    data: encodePayload(42, {
      co2: 900,
      temperature: 21.5,
      humidity: 45,
      batteryLevel: 90,
      manualOverride: false
    }, [
      { windowId: 1, windowAngle: 10 }
    ])
  };

  const webhookResponse = await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
    authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
  });

  assert.equal(webhookResponse.statusCode, 200);

  const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
    username: env.ADMIN_USERNAME,
    password: env.ADMIN_PASSWORD
  });

  assert.equal(loginResponse.statusCode, 200);
  const accessToken = (loginResponse.body as { accessToken: string }).accessToken;

  const controlResponse = await makeRequest(app, "GET", "/api/rooms/42/windows/1/control", undefined, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal(controlResponse.statusCode, 200);
  assert.equal((controlResponse.body as { angle: number }).angle, 30);
  assert.equal((controlResponse.body as { manualOverride: boolean }).manualOverride, false);
});

test("manual override parameter allows toggling override on and off", async () => {
  const database = new InMemoryDatabase();
  const app = await createApp(database);

  // Create a room and window first
  const payload = {
    cmd: "rx",
    seqno: 602,
    EUI: "50",
    ts: Date.now(),
    fcnt: 0,
    port: 1,
    freq: 867700000,
    rssi: -114,
    snr: -16,
    toa: 1155,
    dr: "SF12 BW125 4/5",
    ack: false,
    bat: 88,
    offline: false,
    confirmed: true,
    devaddr: "device-1",
    data: encodePayload(50, {
      co2: 900,
      temperature: 20,
      humidity: 50,
      batteryLevel: 85,
      manualOverride: false
    }, [
      { windowId: 1, windowAngle: 5 }
    ])
  };

  const webhookResponse = await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
    authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
  });

  assert.equal(webhookResponse.statusCode, 200);

  const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
    username: env.ADMIN_USERNAME,
    password: env.ADMIN_PASSWORD
  });

  const accessToken = (loginResponse.body as { accessToken: string }).accessToken;

  // Set manual override to true with angle 45
  const setOverrideResponse = await makeRequest(app, "POST", "/api/rooms/50/windows/1/control", {
    angle: 45,
    manualOverride: true
  }, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal(setOverrideResponse.statusCode, 200);
  assert.equal((setOverrideResponse.body as { manualOverride: boolean }).manualOverride, true);
  assert.equal((setOverrideResponse.body as { angle: number }).angle, 45);

  // Verify window state
  const checkResponse1 = await makeRequest(app, "GET", "/api/rooms/50/windows/1/control", undefined, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal((checkResponse1.body as { manualOverride: boolean }).manualOverride, true);
  assert.equal((checkResponse1.body as { angle: number }).angle, 45);

  // Clear manual override (set to false)
  const clearOverrideResponse = await makeRequest(app, "POST", "/api/rooms/50/windows/1/control", {
    angle: 45,
    manualOverride: false
  }, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal(clearOverrideResponse.statusCode, 200);
  assert.equal((clearOverrideResponse.body as { manualOverride: boolean }).manualOverride, false);
  assert.equal((clearOverrideResponse.body as { success: boolean }).success, true);
  assert.equal((clearOverrideResponse.body as { angle: number }).angle, 30);

  // Verify window state after clearing override
  const checkResponse2 = await makeRequest(app, "GET", "/api/rooms/50/windows/1/control", undefined, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal((checkResponse2.body as { manualOverride: boolean }).manualOverride, false);
  assert.equal((checkResponse2.body as { angle: number }).angle, 30);
});

test("clearing override with poor CO2 status applies 60 degree automatic angle", async () => {
  const database = new InMemoryDatabase();
  const app = await createApp(database);

  // Create room with poor CO2 (>= 1200)
  const payload = {
    cmd: "rx",
    seqno: 603,
    EUI: "51",
    ts: Date.now(),
    fcnt: 0,
    port: 1,
    freq: 867700000,
    rssi: -114,
    snr: -16,
    toa: 1155,
    dr: "SF12 BW125 4/5",
    ack: false,
    bat: 88,
    offline: false,
    confirmed: true,
    devaddr: "device-1",
    data: encodePayload(51, {
      co2: 1500,
      temperature: 20,
      humidity: 50,
      batteryLevel: 85,
      manualOverride: false
    }, [
      { windowId: 1, windowAngle: 10 }
    ])
  };

  await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
    authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
  });

  const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
    username: env.ADMIN_USERNAME,
    password: env.ADMIN_PASSWORD
  });

  const accessToken = (loginResponse.body as { accessToken: string }).accessToken;

  // Set manual override to 45 degrees
  const setOverrideResponse = await makeRequest(app, "POST", "/api/rooms/51/windows/1/control", {
    angle: 45,
    manualOverride: true
  }, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal((setOverrideResponse.body as { angle: number }).angle, 45);
  assert.equal((setOverrideResponse.body as { manualOverride: boolean }).manualOverride, true);

  // Clear override - should apply automatic angle for poor status (60 degrees)
  const clearResponse = await makeRequest(app, "POST", "/api/rooms/51/windows/1/control", {
    angle: 45,
    manualOverride: false
  }, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal(clearResponse.statusCode, 200);
  assert.equal((clearResponse.body as { angle: number }).angle, 60);
  assert.equal((clearResponse.body as { manualOverride: boolean }).manualOverride, false);
  assert.equal((clearResponse.body as { success: boolean }).success, true);
});

test("clearing override with good CO2 status keeps window at previous angle", async () => {
  const database = new InMemoryDatabase();
  const app = await createApp(database);

  // Create room with good CO2 (< 800)
  const payload = {
    cmd: "rx",
    seqno: 604,
    EUI: "52",
    ts: Date.now(),
    fcnt: 0,
    port: 1,
    freq: 867700000,
    rssi: -114,
    snr: -16,
    toa: 1155,
    dr: "SF12 BW125 4/5",
    ack: false,
    bat: 88,
    offline: false,
    confirmed: true,
    devaddr: "device-1",
    data: encodePayload(52, {
      co2: 700,
      temperature: 20,
      humidity: 50,
      batteryLevel: 85,
      manualOverride: false
    }, [
      { windowId: 1, windowAngle: 15 }
    ])
  };

  await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
    authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
  });

  const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
    username: env.ADMIN_USERNAME,
    password: env.ADMIN_PASSWORD
  });

  const accessToken = (loginResponse.body as { accessToken: string }).accessToken;

  // Set manual override to 50 degrees
  const setOverrideResponse = await makeRequest(app, "POST", "/api/rooms/52/windows/1/control", {
    angle: 50,
    manualOverride: true
  }, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal((setOverrideResponse.body as { angle: number }).angle, 50);

  // Clear override - good CO2 has no automatic angle, so should keep current angle
  const clearResponse = await makeRequest(app, "POST", "/api/rooms/52/windows/1/control", {
    angle: 50,
    manualOverride: false
  }, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal(clearResponse.statusCode, 200);
  assert.equal((clearResponse.body as { angle: number }).angle, 50);
  assert.equal((clearResponse.body as { manualOverride: boolean }).manualOverride, false);
});

test("multiple windows can have independent override states toggled", async () => {
  const database = new InMemoryDatabase();
  const app = await createApp(database);

  // Create room with moderate CO2
  const payload = {
    cmd: "rx",
    seqno: 605,
    EUI: "53",
    ts: Date.now(),
    fcnt: 0,
    port: 1,
    freq: 867700000,
    rssi: -114,
    snr: -16,
    toa: 1155,
    dr: "SF12 BW125 4/5",
    ack: false,
    bat: 88,
    offline: false,
    confirmed: true,
    devaddr: "device-1",
    data: encodePayload(53, {
      co2: 950,
      temperature: 20,
      humidity: 50,
      batteryLevel: 85,
      manualOverride: false
    }, [
      { windowId: 1, windowAngle: 10 },
      { windowId: 2, windowAngle: 20 }
    ])
  };

  await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
    authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
  });

  const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
    username: env.ADMIN_USERNAME,
    password: env.ADMIN_PASSWORD
  });

  const accessToken = (loginResponse.body as { accessToken: string }).accessToken;

  // Set both windows to manual override
  const window1Override = await makeRequest(app, "POST", "/api/rooms/53/windows/1/control", {
    angle: 40,
    manualOverride: true
  }, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal((window1Override.body as { angle: number }).angle, 40);
  assert.equal((window1Override.body as { manualOverride: boolean }).manualOverride, true);

  const window2Override = await makeRequest(app, "POST", "/api/rooms/53/windows/2/control", {
    angle: 70,
    manualOverride: true
  }, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal((window2Override.body as { angle: number }).angle, 70);
  assert.equal((window2Override.body as { manualOverride: boolean }).manualOverride, true);

  // Clear window 1 override - should go to automatic angle (30 for moderate)
  const window1Clear = await makeRequest(app, "POST", "/api/rooms/53/windows/1/control", {
    angle: 40,
    manualOverride: false
  }, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal((window1Clear.body as { angle: number }).angle, 30);
  assert.equal((window1Clear.body as { manualOverride: boolean }).manualOverride, false);

  // Window 2 should still be in manual override
  const window2Status = await makeRequest(app, "GET", "/api/rooms/53/windows/2/control", undefined, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal((window2Status.body as { angle: number }).angle, 70);
  assert.equal((window2Status.body as { manualOverride: boolean }).manualOverride, true);

  // Clear window 2 override
  const window2Clear = await makeRequest(app, "POST", "/api/rooms/53/windows/2/control", {
    angle: 70,
    manualOverride: false
  }, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal((window2Clear.body as { angle: number }).angle, 30);
  assert.equal((window2Clear.body as { manualOverride: boolean }).manualOverride, false);
});

test("clearing override without prior manual setting applies automatic angle", async () => {
  const database = new InMemoryDatabase();
  const app = await createApp(database);

  // Create room with moderate CO2
  const payload = {
    cmd: "rx",
    seqno: 606,
    EUI: "54",
    ts: Date.now(),
    fcnt: 0,
    port: 1,
    freq: 867700000,
    rssi: -114,
    snr: -16,
    toa: 1155,
    dr: "SF12 BW125 4/5",
    ack: false,
    bat: 88,
    offline: false,
    confirmed: true,
    devaddr: "device-1",
    data: encodePayload(54, {
      co2: 1000,
      temperature: 20,
      humidity: 50,
      batteryLevel: 85,
      manualOverride: false
    }, [
      { windowId: 1, windowAngle: 25 }
    ])
  };

  await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
    authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
  });

  const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
    username: env.ADMIN_USERNAME,
    password: env.ADMIN_PASSWORD
  });

  const accessToken = (loginResponse.body as { accessToken: string }).accessToken;

  // Clear override without prior manual setting - should apply automatic angle (30 for moderate)
  const clearResponse = await makeRequest(app, "POST", "/api/rooms/54/windows/1/control", {
    angle: 25,
    manualOverride: false
  }, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal(clearResponse.statusCode, 200);
  assert.equal((clearResponse.body as { angle: number }).angle, 30);
  assert.equal((clearResponse.body as { manualOverride: boolean }).manualOverride, false);
  assert.equal((clearResponse.body as { success: boolean }).success, true);
});

test("webhook automatic ventilation respects manual override flag in payload", async () => {
  const database = new InMemoryDatabase();
  const app = await createApp(database);

  // Send webhook with moderate CO2 but manual override flag set
  const payload = {
    cmd: "rx",
    seqno: 607,
    EUI: "55",
    ts: Date.now(),
    fcnt: 0,
    port: 1,
    freq: 867700000,
    rssi: -114,
    snr: -16,
    toa: 1155,
    dr: "SF12 BW125 4/5",
    ack: false,
    bat: 88,
    offline: false,
    confirmed: true,
    devaddr: "device-1",
    data: encodePayload(55, {
      co2: 1050,
      temperature: 20,
      humidity: 50,
      batteryLevel: 85,
      manualOverride: true
    }, [
      { windowId: 1, windowAngle: 45 }
    ])
  };

  const webhookResponse = await makeRequest(app, "POST", "/api/gateway/webhook", payload, {
    authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
  });

  assert.equal(webhookResponse.statusCode, 200);

  const loginResponse = await makeRequest(app, "POST", "/api/auth/login", {
    username: env.ADMIN_USERNAME,
    password: env.ADMIN_PASSWORD
  });

  const accessToken = (loginResponse.body as { accessToken: string }).accessToken;

  // Window should be at reported angle (45) with manual override set
  const controlStatus = await makeRequest(app, "GET", "/api/rooms/55/windows/1/control", undefined, {
    authorization: `Bearer ${accessToken}`
  });

  assert.equal((controlStatus.body as { angle: number }).angle, 45);
  assert.equal((controlStatus.body as { manualOverride: boolean }).manualOverride, true);

  // Webhook should not change windows with manual override flag
  const secondPayload = {
    cmd: "rx",
    seqno: 608,
    EUI: "55",
    ts: Date.now(),
    fcnt: 1,
    port: 1,
    freq: 867700000,
    rssi: -114,
    snr: -16,
    toa: 1155,
    dr: "SF12 BW125 4/5",
    ack: false,
    bat: 88,
    offline: false,
    confirmed: true,
    devaddr: "device-1",
    data: encodePayload(55, {
      co2: 1050,
      temperature: 20,
      humidity: 50,
      batteryLevel: 85,
      manualOverride: true
    }, [
      { windowId: 1, windowAngle: 45 }
    ])
  };

  await makeRequest(app, "POST", "/api/gateway/webhook", secondPayload, {
    authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
  });

  const controlStatusAfter = await makeRequest(app, "GET", "/api/rooms/55/windows/1/control", undefined, {
    authorization: `Bearer ${accessToken}`
  });

  // Should still be at 45 degrees with manual override
  assert.equal((controlStatusAfter.body as { angle: number }).angle, 45);
  assert.equal((controlStatusAfter.body as { manualOverride: boolean }).manualOverride, true);
});

test("webhook ignores txd gateway messages", async () => {
  const database = new InMemoryDatabase();
  const app = await createApp(database);

  const response = await makeRequest(app, "POST", "/api/gateway/webhook", {
    cmd: "txd"
  }, {
    authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, { ignored: true });
});

test("webhook ignores room zero payloads", async () => {
  const database = new InMemoryDatabase();
  const app = await createApp(database);

  const response = await makeRequest(app, "POST", "/api/gateway/webhook", {
    cmd: "rx",
    seqno: 700,
    EUI: "56",
    ts: Date.now(),
    fcnt: 0,
    port: 1,
    freq: 867700000,
    rssi: -114,
    snr: -16,
    toa: 1155,
    dr: "SF12 BW125 4/5",
    ack: false,
    bat: 88,
    offline: false,
    confirmed: true,
    devaddr: "device-0",
    data: encodePayload(0, {
      co2: 1000,
      temperature: 21.5,
      humidity: 45,
      batteryLevel: 80,
      manualOverride: false
    })
  }, {
    authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, { ignored: true });
  assert.equal(await database.getRoom(0), null);
  assert.deepEqual(await database.listMeasurements(0, "2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z", "hour"), []);
  assert.deepEqual((await database.listLogs({ roomId: 0, limit: 10, offset: 0 })).logs, []);
});

test("webhook rejects malformed payload data", async () => {
  const database = new InMemoryDatabase();
  const app = await createApp(database);

  const response = await makeRequest(app, "POST", "/api/gateway/webhook", {
    cmd: "rx",
    seqno: 700,
    EUI: "56",
    ts: Date.now(),
    fcnt: 0,
    port: 1,
    freq: 867700000,
    rssi: -114,
    snr: -16,
    toa: 1155,
    dr: "SF12 BW125 4/5",
    ack: false,
    bat: 88,
    offline: false,
    confirmed: true,
    devaddr: "device-1",
    data: "01"
  }, {
    authorization: `Bearer ${env.WEBHOOK_AUTH_TOKEN}`
  });

  assert.equal(response.statusCode, 400);
  assert.match((response.body as { message: string }).message, /Failed to decode payload/);
});
