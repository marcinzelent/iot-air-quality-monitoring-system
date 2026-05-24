import { computeRoomStatus } from "../status";
import { nowIso } from "../time";
import type { DatabaseCore } from "./db-core";
import type {
  RoomRecord,
  RoomStatusResponse,
  RoomDataRow,
  WindowRecord,
  WindowState,
  WindowStateRow,
  WindowControlRecord,
} from "./db-types";

export class StateCore {
  public readonly ready: Promise<void>;

  constructor(private readonly db: DatabaseCore) {
    this.ready = this.initialize();
  }

  private async initialize(): Promise<void> {
    await this.db.execute(`
      CREATE TABLE IF NOT EXISTS room_state (
        roomId INTEGER PRIMARY KEY,
        roomName TEXT NOT NULL,
        co2 REAL,
        temperature REAL,
        humidity REAL,
        batteryLevel REAL,
        measurementTimestamp TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        expiresAt TEXT NOT NULL
      )
    `);

    await this.db.execute(`
      CREATE INDEX IF NOT EXISTS idx_room_state_expiry ON room_state(expiresAt)
    `);

    await this.db.execute(`
      CREATE TABLE IF NOT EXISTS window_state (
        windowId INTEGER NOT NULL,
        roomId INTEGER NOT NULL,
        windowName TEXT NOT NULL,
        angle REAL,
        manualOverride INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        expiresAt TEXT NOT NULL,
        PRIMARY KEY (roomId, windowId)
      )
    `);

    await this.db.execute(`
      CREATE INDEX IF NOT EXISTS idx_window_state_room ON window_state(roomId)
    `);

    await this.db.execute(`
      CREATE INDEX IF NOT EXISTS idx_window_state_expiry ON window_state(expiresAt)
    `);
  }

  public async clearExpiredState(referenceTimestamp = nowIso()): Promise<void> {
    await this.ready;
    await this.db.run("DELETE FROM room_state WHERE expiresAt <= ?", [referenceTimestamp]);
    await this.db.run("DELETE FROM window_state WHERE expiresAt <= ?", [referenceTimestamp]);
  }

  public async getRoomName(roomId: number): Promise<string> {
    await this.ready;
    const row = await this.db.firstRow<{ roomName: string }>(
      "SELECT roomName FROM room_state WHERE roomId = ?",
      [roomId]
    );
    return row?.roomName ?? this.roomNameFromId(roomId);
  }

  public async getWindowName(roomId: number,windowId: number): Promise<string> {
    await this.ready;
    const row = await this.db.firstRow<{ windowName: string }>(
      "SELECT windowName FROM window_state WHERE roomId = ? AND windowId = ?",
      [roomId, windowId]
    );
    return row?.windowName ?? `Window ${windowId}`;
  }

  public async upsertRoomState(roomId: number, roomName: string, atTimestamp: string): Promise<void> {
    await this.ready;
    await this.db.run(
      `INSERT INTO room_state (roomId, roomName, createdAt, updatedAt, expiresAt)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(roomId) DO UPDATE SET
         roomName = excluded.roomName,
         updatedAt = excluded.updatedAt,
         expiresAt = excluded.expiresAt`,
      [roomId, roomName, atTimestamp, atTimestamp, this.db.oneHourFrom(atTimestamp)]
    );
  }

  public async upsertWindowStateFromMeasurement(input: {
    roomId: number;
    windowId: number;
    timestamp: string;
    co2: number;
    temperature: number;
    humidity: number;
    windowAngle: number;
    batteryLevel: number;
    manualOverride: boolean;
  }, atTimestamp: string): Promise<void> {
    await this.ready;
    const roomName = await this.getRoomName(input.roomId);
    const windowName = await this.getWindowName(input.roomId, input.windowId);

    await this.db.run(
      `INSERT INTO room_state (roomId, roomName, co2, temperature, humidity, batteryLevel, measurementTimestamp, createdAt, updatedAt, expiresAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(roomId) DO UPDATE SET
         roomName = excluded.roomName,
         co2 = excluded.co2,
         temperature = excluded.temperature,
         humidity = excluded.humidity,
         batteryLevel = excluded.batteryLevel,
         measurementTimestamp = excluded.measurementTimestamp,
         updatedAt = excluded.updatedAt,
         expiresAt = excluded.expiresAt`,
      [input.roomId, roomName, input.co2, input.temperature, input.humidity, input.batteryLevel, input.timestamp, atTimestamp, atTimestamp, this.db.oneHourFrom(atTimestamp)]
    );

    await this.db.run(
      `INSERT INTO window_state (windowId, roomId, windowName, angle, manualOverride, createdAt, updatedAt, expiresAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(roomId, windowId) DO UPDATE SET
         windowName = excluded.windowName,
         angle = excluded.angle,
         manualOverride = excluded.manualOverride,
         updatedAt = excluded.updatedAt,
         expiresAt = excluded.expiresAt`,
      [input.windowId, input.roomId, windowName, input.windowAngle, input.manualOverride ? 1 : 0, atTimestamp, atTimestamp, this.db.oneHourFrom(atTimestamp)]
    );
  }

  public async roomExists(roomId: number): Promise<boolean> {
    await this.ready;
    await this.clearExpiredState();
    const row = await this.db.firstRow<{ roomId: number }>("SELECT roomId FROM room_state WHERE roomId = ?", [roomId]);
    return Boolean(row);
  }

  public async getRoom(roomId: number): Promise<RoomRecord | null> {
    await this.ready;
    await this.clearExpiredState();

    const row = await this.db.firstRow<{ roomId: number; name: string; createdAt: string; updatedAt: string }>(
      "SELECT roomId, roomName AS name, createdAt, updatedAt FROM room_state WHERE roomId = ?",
      [roomId]
    );

    return row ? { roomId: row.roomId, name: row.name, createdAt: row.createdAt, updatedAt: row.updatedAt } : null;
  }

  public async listRooms(): Promise<RoomStatusResponse[]> {
    await this.ready;
    await this.clearExpiredState();

    const roomRows = await this.db.allRows<RoomDataRow>(`
      SELECT roomId, roomName AS name, co2, temperature, humidity, batteryLevel,
        COALESCE(measurementTimestamp, updatedAt) AS updatedAt
      FROM room_state
      WHERE co2 IS NOT NULL
      ORDER BY roomName COLLATE NOCASE ASC, roomId ASC
    `);

    if (roomRows.length === 0) return [];

    const roomIds = roomRows.map((row) => row.roomId);
    const windowsByRoom = await this.loadWindowsByRoom(roomIds);

    return roomRows.flatMap((row) => {
      const room = this.toRoomStatusResponse(row, windowsByRoom.get(row.roomId) ?? []);
      return room ? [room] : [];
    });
  }

  public async getRoomStatus(roomId: number): Promise<RoomStatusResponse | null> {
    await this.ready;
    await this.clearExpiredState();

    const row = await this.db.firstRow<RoomDataRow>(
      `SELECT roomId, roomName AS name, co2, temperature, humidity, batteryLevel,
         COALESCE(measurementTimestamp, updatedAt) AS updatedAt
       FROM room_state
       WHERE roomId = ? AND co2 IS NOT NULL`,
      [roomId]
    );

    if (!row) return null;

    const windows = await this.loadWindowsForRoom(roomId);
    return this.toRoomStatusResponse(row, windows);
  }

  public async getWindowControl(roomId: number, windowId: number): Promise<WindowControlRecord | null> {
    await this.ready;
    await this.clearExpiredState();

    const row = await this.db.firstRow<{ windowId: number; roomId: number; angle: number | null; batteryLevel: number | null; manualOverride: number; updatedAt: string }>(
      `SELECT ws.windowId, ws.roomId, ws.angle, rs.batteryLevel, ws.manualOverride, ws.updatedAt
       FROM window_state ws
       LEFT JOIN room_state rs ON rs.roomId = ws.roomId
       WHERE ws.roomId = ? AND ws.windowId = ?`,
      [roomId, windowId]
    );

    if (!row) return null;

    return {
      windowId: row.windowId,
      roomId: row.roomId,
      angle: row.angle ?? 0,
      batteryLevel: row.batteryLevel,
      manualOverride: Boolean(row.manualOverride),
      updatedAt: row.updatedAt
    };
  }

  public async upsertWindowControl(input: {
    windowId: number;
    roomId: number;
    angle: number;
    manualOverride: boolean;
  }): Promise<WindowControlRecord> {
    await this.ready;
    await this.clearExpiredState();

    const updatedAt = nowIso();
    const roomName = await this.getRoomName(input.roomId);
    const windowName = await this.getWindowName(input.roomId, input.windowId);

    await this.db.run(
      `INSERT INTO window_state (windowId, roomId, windowName, angle, manualOverride, createdAt, updatedAt, expiresAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(roomId, windowId) DO UPDATE SET
         angle = excluded.angle,
         manualOverride = excluded.manualOverride,
         updatedAt = excluded.updatedAt,
         expiresAt = excluded.expiresAt`,
      [input.windowId, input.roomId, windowName, input.angle, input.manualOverride ? 1 : 0, updatedAt, updatedAt, this.db.oneHourFrom(updatedAt)]
    );

    await this.upsertRoomState(input.roomId, roomName, updatedAt);

    return {
      windowId: input.windowId,
      roomId: input.roomId,
      angle: input.angle,
      batteryLevel: null,
      manualOverride: input.manualOverride,
      updatedAt
    };
  }

  public async ensureWindowControlFromMeasurement(
    windowId: number,
    roomId: number,
    angle: number,
    manualOverride: boolean,
    co2: number,
    temperature: number,
    humidity: number,
    batteryLevel: number,
    timestamp: string
  ): Promise<void> {
    await this.ready;
    await this.upsertWindowStateFromMeasurement({
      roomId,
      windowId,
      timestamp,
      co2,
      temperature,
      humidity,
      windowAngle: angle,
      batteryLevel,
      manualOverride,
    }, nowIso());
  }

  public async listWindows(roomId: number): Promise<WindowRecord[]> {
    await this.ready;
    await this.clearExpiredState();

    const rows = await this.db.allRows<any>(
      `SELECT windowId, roomId, windowName AS name, manualOverride, updatedAt
       FROM window_state
       WHERE roomId = ?
       ORDER BY windowName COLLATE NOCASE ASC, windowId ASC`,
      [roomId]
    );

    return rows.map(row => ({
      ...row,
      manualOverride: Boolean(row.manualOverride)
    }));
  }

  public async getWindow(roomId: number, windowId: number): Promise<WindowRecord | null> {
    await this.ready;
    await this.clearExpiredState();

    const row = await this.db.firstRow<any>(
      "SELECT windowId, roomId, windowName AS name, manualOverride, updatedAt FROM window_state WHERE roomId = ? AND windowId = ?",
      [roomId, windowId]
    );

    if (!row) return null;

    return {
      ...row,
      manualOverride: Boolean(row.manualOverride)
    };
  }

  public async createWindow(input: { windowId: number; roomId: number; name?: string }): Promise<WindowRecord> {
    await this.ready;
    await this.clearExpiredState();

    const now = nowIso();
    const windowName = input.name ?? `Window ${input.windowId}`;
    const roomName = await this.getRoomName(input.roomId);

    await this.db.run(
      `INSERT INTO window_state (windowId, roomId, windowName, angle, manualOverride, createdAt, updatedAt, expiresAt)
       VALUES (?, ?, ?, NULL, 0, ?, ?, ?)
       ON CONFLICT(roomId, windowId) DO UPDATE SET
         windowName = excluded.windowName,
         updatedAt = excluded.updatedAt,
         expiresAt = excluded.expiresAt`,
      [input.windowId, input.roomId, windowName, now, now, this.db.oneHourFrom(now)]
    );

    await this.upsertRoomState(input.roomId, roomName, now);

    const window = await this.getWindow(input.roomId, input.windowId);

    if (!window) {
      throw new Error(`Failed to create window ${input.windowId}`);
    }

    return window;
  }

  private async loadWindowsForRoom(roomId: number): Promise<WindowState[]> {
    const rows = await this.db.allRows<WindowStateRow>(
      `SELECT roomId, windowId, windowName AS name, angle, manualOverride
       FROM window_state
       WHERE roomId = ?
       ORDER BY windowName COLLATE NOCASE ASC, windowId ASC`,
      [roomId]
    );

    return rows.map((row) => ({
      windowId: row.windowId,
      name: row.name,
      angle: row.angle ?? 0,
      manualOverride: Boolean(row.manualOverride)
    }));
  }

  private async loadWindowsByRoom(roomIds: number[]): Promise<Map<number, WindowState[]>> {
    if (roomIds.length === 0) {
      return new Map();
    }

    const rows = await this.db.allRows<WindowStateRow>(
      `SELECT roomId, windowId, windowName AS name, angle, manualOverride
       FROM window_state
       WHERE roomId IN (${roomIds.map(() => "?").join(", ")})
       ORDER BY windowName COLLATE NOCASE ASC, windowId ASC`,
      roomIds
    );

    const windowsByRoom = new Map<number, WindowState[]>();
    for (const row of rows) {
      const windows = windowsByRoom.get(row.roomId) ?? [];
      windows.push({
        windowId: row.windowId,
        name: row.name,
        angle: row.angle ?? 0,
        manualOverride: Boolean(row.manualOverride)
      });
      windowsByRoom.set(row.roomId, windows);
    }

    return windowsByRoom;
  }

  private toRoomStatusResponse(row: RoomDataRow, windows: WindowState[]): RoomStatusResponse | null {
    if (
      row.co2 === null ||
      row.temperature === null ||
      row.humidity === null ||
      row.batteryLevel === null ||
      row.updatedAt === null
    ) {
      return null;
    }

    return {
      roomId: row.roomId,
      name: row.name,
      co2: row.co2,
      temperature: row.temperature,
      humidity: row.humidity,
      batteryLevel: row.batteryLevel,
      updatedAt: row.updatedAt,
      status: computeRoomStatus(row.co2),
      windows,
    };
  }

  private roomNameFromId(roomId: number): string {
    return String(roomId)
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ") || String(roomId);
  }
}
