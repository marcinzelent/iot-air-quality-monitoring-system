import { z } from "zod";
import { type AppDatabaseLike } from "../lib/database";
import { jsonResponse } from "../lib/http";

const logsQuerySchema = z.object({
  roomId: z.coerce.number().int().min(0).max(255).optional(),
  eventType: z.enum(["measurement", "command", "error", "override"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0)
});

export async function handleLogsList(database: AppDatabaseLike, query: Record<string, string>): Promise<Response> {
  const parsed = logsQuerySchema.safeParse(query);

  if (!parsed.success) {
    return jsonResponse({ message: "Invalid filters" }, { status: 400 });
  }

  const { logs, total } = await database.listLogs(parsed.data);

  return jsonResponse({
    logs,
    total,
    limit: parsed.data.limit,
    offset: parsed.data.offset
  });
}

export async function handleLogRequest(database: AppDatabaseLike, logId: string): Promise<Response> {
  const log = await database.getLog(logId);

  if (!log) {
    return jsonResponse({ message: "Log not found" }, { status: 404 });
  }

  return jsonResponse(log);
}