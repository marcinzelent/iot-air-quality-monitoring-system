import { z } from "zod";
import { type AppDatabaseLike } from "../lib/database";
import { parseRange } from "../lib/time";
import { jsonResponse } from "../lib/http";

const measurementsQuerySchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  interval: z.enum(["hour", "day"]).optional().default("hour")
});

export async function handleMeasurementsRequest(database: AppDatabaseLike, roomId: number, query: Record<string, string>): Promise<Response> {
  const parsed = measurementsQuerySchema.safeParse(query);

  if (!parsed.success) {
    return jsonResponse({ message: "Invalid date range" }, { status: 400 });
  }

  try {
    const { from, to } = parseRange(parsed.data.from, parsed.data.to);

    if (!(await database.roomExists(roomId))) {
      return jsonResponse({ message: "Room not found" }, { status: 404 });
    }

    const data = await database.listMeasurements(roomId, from.toISOString(), to.toISOString(), parsed.data.interval);

    return jsonResponse({
      roomId,
      data,
      granularity: parsed.data.interval
    });
  } catch {
    return jsonResponse({ message: "Invalid date range" }, { status: 400 });
  }
}