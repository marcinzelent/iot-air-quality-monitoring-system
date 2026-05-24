import { safeParseJson } from "./db-utils";
import type { DatabaseCore } from "./db-core";
import type { LogRecord } from "./db-types";

export async function initializeLogTables(db: DatabaseCore): Promise<void> {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS logs (
      logId TEXT PRIMARY KEY,
      timestamp TEXT NOT NULL,
      roomId INTEGER,
      eventType TEXT NOT NULL,
      description TEXT NOT NULL,
      details TEXT NOT NULL,
      severityLevel TEXT NOT NULL
    )
  `);

  await db.execute(`
    CREATE INDEX IF NOT EXISTS idx_logs_room_timestamp ON logs(roomId, timestamp DESC)
  `);

  await db.execute(`
    CREATE INDEX IF NOT EXISTS idx_logs_type_timestamp ON logs(eventType, timestamp DESC)
  `);
}

export async function insertLogCore(db: DatabaseCore, input: {
  logId: string;
  timestamp: string;
  roomId: number | null;
  eventType: LogRecord["eventType"];
  description: string;
  details: Record<string, unknown>;
  severityLevel: LogRecord["severityLevel"];
}) {
  await db.run(
    `INSERT INTO logs (logId, timestamp, roomId, eventType, description, details, severityLevel)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      input.logId,
      input.timestamp,
      input.roomId,
      input.eventType,
      input.description,
      JSON.stringify(input.details),
      input.severityLevel
    ]
  );

  return input;
}

export async function listLogsCore(db: DatabaseCore, filters: {
  roomId?: number;
  eventType?: LogRecord["eventType"];
  limit: number;
  offset: number;
}) {
  const clauses: string[] = [];
  const values: Array<string | number> = [];

  if (filters.roomId) {
    clauses.push("roomId = ?");
    values.push(filters.roomId);
  }

  if (filters.eventType) {
    clauses.push("eventType = ?");
    values.push(filters.eventType);
  }

  const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

  const totalRow = await db.firstRow<{ count: number }>(`SELECT COUNT(*) AS count FROM logs ${whereClause}`, values);
  const rows = await db.allRows<{
    logId: string;
    timestamp: string;
    roomId: number | null;
    eventType: LogRecord["eventType"];
    description: string;
    details: string;
    severityLevel: LogRecord["severityLevel"];
  }>(
    `
      SELECT logId, timestamp, roomId, eventType, description, details, severityLevel
      FROM logs
      ${whereClause}
      ORDER BY timestamp DESC
      LIMIT ? OFFSET ?
    `,
    [...values, filters.limit, filters.offset]
  );

  return {
    total: totalRow?.count ?? 0,
    logs: rows.map((row) => ({
      logId: row.logId,
      timestamp: row.timestamp,
      roomId: row.roomId,
      eventType: row.eventType,
      description: row.description,
      details: safeParseJson(row.details),
      severityLevel: row.severityLevel
    }))
  };
}

export async function getLogCore(db: DatabaseCore, logId: string) {
  const row = await db.firstRow<{
    logId: string;
    timestamp: string;
    roomId: number | null;
    eventType: LogRecord["eventType"];
    description: string;
    details: string;
    severityLevel: LogRecord["severityLevel"];
  }>(
    `SELECT logId, timestamp, roomId, eventType, description, details, severityLevel
     FROM logs
     WHERE logId = ?`,
    [logId]
  );

  if (!row) return null;

  return {
    ...row,
    details: safeParseJson(row.details)
  };
}
