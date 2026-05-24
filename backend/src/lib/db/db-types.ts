export type RoomRecord = {
  roomId: number;
  name: string;
  createdAt: string;
  updatedAt: string;
};

export type MeasurementRecord = {
  measurementId: string;
  roomId: number;
  timestamp: string;
  co2: number;
  temperature: number;
  humidity: number;
};

export type WindowRecord = {
  windowId: number;
  roomId: number;
  name: string;
  manualOverride: boolean;
  updatedAt: string;
};

export type WindowControlRecord = {
  windowId: number;
  roomId: number;
  angle: number;
  batteryLevel: number | null;
  manualOverride: boolean;
  updatedAt: string;
};

export type LogRecord = {
  logId: string;
  timestamp: string;
  roomId: number | null;
  eventType: "measurement" | "command" | "error" | "override";
  description: string;
  details: Record<string, unknown>;
  severityLevel: "info" | "warning" | "error";
};

export type MeasurementHistoryRow = {
  timestamp: string;
  co2: number;
  temperature: number;
  humidity: number;
};

export type WindowState = {
  windowId: number;
  name: string;
  angle: number;
  manualOverride: boolean;
};

export type RoomStatusResponse = {
  roomId: number;
  name: string;
  co2: number;
  temperature: number;
  humidity: number;
  batteryLevel: number;
  updatedAt: string;
  status: "good" | "moderate" | "poor";
  windows: WindowState[];
};

export type RoomDataRow = {
  roomId: number;
  name: string;
  co2: number | null;
  temperature: number | null;
  humidity: number | null;
  batteryLevel: number | null;
  updatedAt: string | null;
};

export type WindowStateRow = {
  roomId: number;
  windowId: number;
  name: string;
  angle: number | null;
  manualOverride: number;
};

export type MaybePromise<T> = T | Promise<T>;

export interface AppDatabaseLike {
  seedAdminUser(username: string, password: string): MaybePromise<void>;
  findUserByUsername(username: string): MaybePromise<{ userId: string; username: string; passwordHash: string } | null>;
  upsertRoom(roomId: number, name?: string): MaybePromise<RoomRecord>;
  roomExists(roomId: number): MaybePromise<boolean>;
  getRoom(roomId: number): MaybePromise<RoomRecord | null>;
  listRooms(): MaybePromise<RoomStatusResponse[]>;
  getRoomStatus(roomId: number): MaybePromise<RoomStatusResponse | null>;
  insertMeasurement(input: {
    measurementId: string;
    roomId: number;
    timestamp: string;
    co2: number;
    temperature: number;
    humidity: number;
  }): MaybePromise<MeasurementRecord>;
  listMeasurements(roomId: number, from: string, to: string, interval: "hour" | "day"): MaybePromise<MeasurementHistoryRow[]>;
  listWindows(roomId: number): MaybePromise<WindowRecord[]>;
  getWindow(roomId: number, windowId: number): MaybePromise<WindowRecord | null>;
  createWindow(input: { windowId: number; roomId: number; name?: string }): MaybePromise<WindowRecord>;
  getWindowControl(roomId: number, windowId: number): MaybePromise<WindowControlRecord | null>;
  upsertWindowControl(input: {
    windowId: number;
    roomId: number;
    angle: number;
    manualOverride: boolean;
  }): MaybePromise<WindowControlRecord>;
  ensureWindowControlFromMeasurement(
    windowId: number,
    roomId: number,
    angle: number,
    manualOverride: boolean,
    co2: number,
    temperature: number,
    humidity: number,
    batteryLevel: number,
    timestamp: string
  ): MaybePromise<void>;
  insertLog(input: {
    logId: string;
    timestamp: string;
    roomId: number | null;
    eventType: LogRecord["eventType"];
    description: string;
    details: Record<string, unknown>;
    severityLevel: LogRecord["severityLevel"];
  }): MaybePromise<LogRecord>;
  listLogs(filters: {
    roomId?: number;
    eventType?: LogRecord["eventType"];
    limit: number;
    offset: number;
  }): MaybePromise<{ logs: LogRecord[]; total: number }>;
  getLog(logId: string): MaybePromise<LogRecord | null>;
}
