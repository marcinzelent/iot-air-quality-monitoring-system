import { truncateToInterval } from "../status";
import { average } from "./db-utils";
import type { DatabaseCore } from "./db-core";
import type { StateCore } from "./state-core";
import type { MeasurementHistoryRow } from "./db-types";

export async function initializeMeasurementTables(db: DatabaseCore): Promise<void> {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS measurements (
      measurementId TEXT PRIMARY KEY,
      roomId INTEGER NOT NULL,
      timestamp TEXT NOT NULL,
      co2 REAL NOT NULL,
      temperature REAL NOT NULL,
      humidity REAL NOT NULL
    )
  `);

  await db.execute(`
    CREATE INDEX IF NOT EXISTS idx_measurements_room_timestamp ON measurements(roomId, timestamp DESC)
  `);
}

export async function listMeasurementsCore(db: DatabaseCore, roomId: number, from: string, to: string, interval: "hour" | "day"): Promise<MeasurementHistoryRow[]> {
  const rows = await db.allRows<{ timestamp: string; co2: number; temperature: number; humidity: number }>(
    `SELECT timestamp, co2, temperature, humidity
     FROM measurements
     WHERE roomId = ? AND timestamp >= ? AND timestamp <= ?
     ORDER BY timestamp ASC`,
    [roomId, from, to]
  );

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

export async function insertMeasurementCore(db: DatabaseCore, state: StateCore, input: {
  measurementId: string;
  roomId: number;
  timestamp: string;
  co2: number;
  temperature: number;
  humidity: number;
}) {
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO measurements (
      measurementId, roomId, timestamp, co2, temperature, humidity
    ) VALUES (?, ?, ?, ?, ?, ?)`,
    [input.measurementId, input.roomId, input.timestamp, input.co2, input.temperature, input.humidity]
  );

  await state.clearExpiredState(now);

  await state.upsertRoomState(input.roomId, await state.getRoomName(input.roomId), now);

  return input;
}
