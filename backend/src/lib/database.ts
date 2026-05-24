/**
 * Main database abstraction layer for the IoT sensor backend.
 * 
 * Provides unified interface to:
 * - User authentication (login credentials storage)
 * - Room and window management (sensor locations and controls)
 * - Measurement history (CO2, temperature, humidity, battery)
 * - Audit logs (events, errors, system actions)
 * - Window control state (automatic vs manual, angle settings)
 */

import crypto from "crypto";
import { nowIso } from "./time";
import { hashPassword } from "./password";
import type {
  AppDatabaseLike,
  RoomRecord,
  MeasurementRecord,
  WindowRecord,
  WindowControlRecord,
  LogRecord,
  MeasurementHistoryRow,
  RoomStatusResponse,
} from "./db/db-types";
export * from "./db/db-types";
import { DatabaseCore } from "./db/db-core";
import { StateCore } from "./db/state-core";
import { listMeasurementsCore, insertMeasurementCore, initializeMeasurementTables } from "./db/measurements-core";
import { insertLogCore, listLogsCore, getLogCore, initializeLogTables } from "./db/logs-core";

/**
 * Primary database class implementing all data access operations.
 * All methods are async and wait for initialization to complete.
 */
export class AppDatabase implements AppDatabaseLike {
  // Core database instances for different data domains
  private readonly db: DatabaseCore;
  private readonly state: StateCore;
  // Promise that resolves when all tables are initialized
  private readonly ready: Promise<void>;

  /**
   * Initializes all database cores and tables.
   * @param {any} database - Cloudflare D1 database instance
   */
  constructor(database: any) {
    // Initialize low-level database access
    this.db = new DatabaseCore(database);
    // Initialize runtime state management (rooms, windows, controls)
    this.state = new StateCore(this.db);
    // Wait for all initialization tasks to complete
    this.ready = Promise.all([
      this.db.ready,
      this.state.ready,
      initializeMeasurementTables(this.db),
      initializeLogTables(this.db)
    ]).then(() => undefined);
  }

  /**
   * Seeds default admin user if it doesn't exist.
   * @param {string} username - Admin username
   * @param {string} password - Admin password (will be hashed)
   */
  async seedAdminUser(username: string, password: string): Promise<void> {
    await this.ready;
    await this.db.run(
      "INSERT OR IGNORE INTO users (userId, username, passwordHash, createdAt) VALUES (?, ?, ?, ?)",
      [crypto.randomUUID(), username, hashPassword(password), nowIso()]
    );
  }

  /**
   * Retrieves user credentials by username for authentication.
   * @param {string} username - The username to look up
   * @returns {Promise} User record or null if not found
   */
  async findUserByUsername(username: string): Promise<{ userId: string; username: string; passwordHash: string } | null> {
    await this.ready;
    return await this.db.firstRow<{ userId: string; username: string; passwordHash: string }>(
      "SELECT userId, username, passwordHash FROM users WHERE username = ?",
      [username]
    );
  }

  /**
   * Creates or updates a room record in runtime state.
   * @param {number} roomId - The room ID (0-255)
   * @param {string} [name] - Optional new room name
   * @returns {Promise<RoomRecord>} Updated room record
   */
  async upsertRoom(roomId: number, name?: string): Promise<RoomRecord> {
    await this.ready;
    await this.state.clearExpiredState();
    const roomName = name ?? await this.state.getRoomName(roomId);
    await this.state.upsertRoomState(roomId, roomName, nowIso());

    const room = await this.state.getRoom(roomId);
    if (!room) {
      throw new Error(`Failed to upsert room ${roomId}`);
    }

    return room;
  }

  /**
   * Checks if a room exists in runtime state.
   * @param {number} roomId - The room ID to check
   * @returns {Promise<boolean>} True if room exists
   */
  async roomExists(roomId: number): Promise<boolean> {
    await this.ready;
    return await this.state.roomExists(roomId);
  }

  /**
   * Retrieves a room record by ID.
   * @param {number} roomId - The room ID
   * @returns {Promise<RoomRecord | null>} Room record or null if not found
   */
  async getRoom(roomId: number): Promise<RoomRecord | null> {
    await this.ready;
    return await this.state.getRoom(roomId);
  }

  /**
   * Lists all rooms with their current status.
   * @returns {Promise<RoomStatusResponse[]>} Array of rooms with sensor data
   */
  async listRooms(): Promise<RoomStatusResponse[]> {
    await this.ready;
    return await this.state.listRooms();
  }

  /**
   * Gets comprehensive status for a specific room.
   * @param {number} roomId - The room ID
   * @returns {Promise<RoomStatusResponse | null>} Room status with latest measurements or null
   */
  async getRoomStatus(roomId: number): Promise<RoomStatusResponse | null> {
    await this.ready;
    return await this.state.getRoomStatus(roomId);
  }

  /**
   * Records a sensor measurement (CO2, temperature, humidity).
   * @param {object} input - Measurement data with room ID, timestamp, and sensor readings
   * @returns {Promise<MeasurementRecord>} Inserted measurement record
   */
  async insertMeasurement(input: {
    measurementId: string;
    roomId: number;
    timestamp: string;
    co2: number;
    temperature: number;
    humidity: number;
  }): Promise<MeasurementRecord> {
    await this.ready;
    return await insertMeasurementCore(this.db, this.state, input);
  }

  /**
   * Retrieves aggregated measurement history for a room.
   * @param {number} roomId - The room ID
   * @param {string} from - ISO timestamp for start range
   * @param {string} to - ISO timestamp for end range
   * @param {string} interval - Aggregation interval (hour or day)
   * @returns {Promise<MeasurementHistoryRow[]>} Aggregated measurement rows
   */
  async listMeasurements(roomId: number, from: string, to: string, interval: "hour" | "day"): Promise<MeasurementHistoryRow[]> {
    await this.ready;
    return await listMeasurementsCore(this.db, roomId, from, to, interval);
  }

  /**
   * Gets current window control state.
   * @param {number} roomId - The room ID
   * @param {number} windowId - The window ID
   * @returns {Promise<WindowControlRecord | null>} Control state or null if not found
   */
  async getWindowControl(roomId: number, windowId: number): Promise<WindowControlRecord | null> {
    await this.ready;
    return await this.state.getWindowControl(roomId, windowId);
  }

  /**
   * Updates window control settings (angle and manual override flag).
   * @param {object} input - Control parameters with window and room IDs
   * @returns {Promise<WindowControlRecord>} Updated control record
   */
  async upsertWindowControl(input: {
    windowId: number;
    roomId: number;
    angle: number;
    manualOverride: boolean;
  }): Promise<WindowControlRecord> {
    await this.ready;
    return await this.state.upsertWindowControl(input);
  }

  /**
   * Ensures window control exists based on measurement data.
   * Creates control record if it doesn't exist, used when measurements arrive.
   * @param {number} windowId - The window ID
   * @param {number} roomId - The room ID
   * @param {number} angle - Window angle from measurement
   * @param {boolean} manualOverride - Manual override flag from measurement
   * @param {number} co2 - CO2 value for context
   * @param {number} temperature - Temperature for context
   * @param {number} humidity - Humidity for context
   * @param {number} batteryLevel - Battery level from measurement
   * @param {string} timestamp - Measurement timestamp
   */
  async ensureWindowControlFromMeasurement(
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
    await this.state.ensureWindowControlFromMeasurement(
      windowId,
      roomId,
      angle,
      manualOverride,
      co2,
      temperature,
      humidity,
      batteryLevel,
      timestamp
    );
  }

  /**
   * Lists all windows for a room.
   * @param {number} roomId - The room ID
   * @returns {Promise<WindowRecord[]>} Array of windows in the room
   */
  async listWindows(roomId: number): Promise<WindowRecord[]> {
    await this.ready;
    return await this.state.listWindows(roomId);
  }

  /**
   * Gets a specific window record.
   * @param {number} roomId - The room ID
   * @param {number} windowId - The window ID
   * @returns {Promise<WindowRecord | null>} Window record or null if not found
   */
  async getWindow(roomId: number, windowId: number): Promise<WindowRecord | null> {
    await this.ready;
    return await this.state.getWindow(roomId, windowId);
  }

  /**
   * Creates a new window for a room.
   * @param {object} input - Window data with room and window IDs
   * @returns {Promise<WindowRecord>} Created window record
   */
  async createWindow(input: { windowId: number; roomId: number; name?: string }): Promise<WindowRecord> {
    await this.ready;
    return await this.state.createWindow(input);
  }

  /**
   * Records an audit log entry.
   * @param {object} input - Log data with timestamp, room ID, event type, and details
   * @returns {Promise<LogRecord>} Inserted log record
   */
  async insertLog(input: {
    logId: string;
    timestamp: string;
    roomId: number | null;
    eventType: LogRecord["eventType"];
    description: string;
    details: Record<string, unknown>;
    severityLevel: LogRecord["severityLevel"];
  }): Promise<LogRecord> {
    await this.ready;
    return await insertLogCore(this.db, input);
  }

  /**
   * Retrieves logs with optional filtering.
   * @param {object} filters - Filter criteria and pagination settings
   * @returns {Promise} Array of logs and total count
   */
  async listLogs(filters: {
    roomId?: number;
    eventType?: LogRecord["eventType"];
    limit: number;
    offset: number;
  }): Promise<{ logs: LogRecord[]; total: number }> {
    await this.ready;
    return await listLogsCore(this.db, filters);
  }

  /**
   * Retrieves a specific log by ID.
   * @param {string} logId - The log ID
   * @returns {Promise<LogRecord | null>} Log record or null if not found
   */
  async getLog(logId: string): Promise<LogRecord | null> {
    await this.ready;
    return await getLogCore(this.db, logId);
  }
}
