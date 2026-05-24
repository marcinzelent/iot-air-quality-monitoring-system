import crypto from "crypto";
import { z } from "zod";
import { type AppDatabaseLike, type WindowRecord } from "../lib/database";
import { jsonResponse, readJsonBody } from "../lib/http";
import type { GatewayClient } from "../lib/gateway-client";
import { computeAutomaticWindowAngle } from "../lib/status";
import { createLogger } from "../lib/logger";

const windowControlSchema = z.object({
  angle: z.number().int().min(0).max(90),
  manualOverride: z.boolean().optional(),
});

export async function handleRoomsList(database: AppDatabaseLike): Promise<Response> {
  return jsonResponse({ rooms: await database.listRooms() });
}

export async function handleRoomStatus(database: AppDatabaseLike, roomId: number): Promise<Response> {
  const room = await database.getRoomStatus(roomId);

  if (!room) {
    return jsonResponse({ message: "Room not found" }, { status: 404 });
  }

  return jsonResponse(room);
}

export async function handleListWindows(database: AppDatabaseLike, roomId: number): Promise<Response> {
  const room = await database.getRoom(roomId);

  if (!room) {
    return jsonResponse({ message: "Room not found" }, { status: 404 });
  }

  const windows = await database.listWindows(roomId);
  return jsonResponse({ windows });
}

export async function handleGetWindow(database: AppDatabaseLike, roomId: number, windowId: number): Promise<Response> {
  const window = await database.getWindow(roomId, windowId);

  if (!window) {
    return jsonResponse({ message: "Window not found" }, { status: 404 });
  }

  return jsonResponse(window);
}

export async function handleWindowControl(
  database: AppDatabaseLike,
  gatewayClient: GatewayClient,
  request: Request,
  roomId: number,
  windowId: number
): Promise<Response> {
  const window = await database.getWindow(roomId, windowId);

  if (!window || window.roomId !== roomId) {
    return jsonResponse({ message: "Window not found" }, { status: 404 });
  }

  const parsedBody = await readJsonBody<unknown>(request);

  if (!parsedBody.ok) {
    return parsedBody.response;
  }

  const parsed = windowControlSchema.safeParse(parsedBody.body);

  if (!parsed.success) {
    return jsonResponse({ message: "Invalid angle" }, { status: 400 });
  }

  const manualOverride = parsed.data.manualOverride ?? true;
  const currentControl = await database.getWindowControl(roomId, windowId);
  const roomStatus = await database.getRoomStatus(roomId);
  const automaticAngle = roomStatus ? computeAutomaticWindowAngle(roomStatus.co2) ?? currentControl?.angle ?? parsed.data.angle : currentControl?.angle ?? parsed.data.angle;
  const targetAngle = manualOverride ? parsed.data.angle : automaticAngle;

  const control = await database.upsertWindowControl({
    windowId,
    roomId,
    angle: targetAngle,
    manualOverride
  });

  let downlink;

  try {
    downlink = await gatewayClient.sendGatewayCommand({ command: 1, roomId, angle: control.angle });
  } catch (err) {
    const logger = createLogger();
    logger.error("Gateway unavailable when sending control downlink", err, { roomId, windowId, angle: control.angle });
    return jsonResponse({ message: "Gateway unavailable" }, { status: 502 });
  }

  if (manualOverride) {

    await database.insertLog({
      logId: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      roomId,
      eventType: "command",
      description: "Window control command sent",
      details: {
        windowId,
        angle: control.angle,
        downlinkId: downlink.downlinkId,
        transport: downlink.transport
      },
      severityLevel: "info"
    });

    return jsonResponse({
      success: downlink.accepted,
      windowId,
      angle: control.angle,
      manualOverride: control.manualOverride
    });
  } else {
    await database.insertLog({
      logId: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      roomId,
      eventType: "command",
      description: "Window manual override cleared, automatic control command sent",
      details: {
        windowId,
        angle: control.angle,
        manualOverride: false,
        downlinkId: downlink.downlinkId,
        transport: downlink.transport
      },
      severityLevel: "info"
    });

    return jsonResponse({
      success: downlink.accepted,
      windowId,
      angle: control.angle,
      manualOverride: control.manualOverride
    });
  }
}

export async function handleWindowControlStatus(database: AppDatabaseLike, roomId: number, windowId: number): Promise<Response> {
  const window = await database.getWindow(roomId, windowId);

  if (!window) {
    return jsonResponse({ message: "Window not found" }, { status: 404 });
  }

  const control = await database.getWindowControl(roomId, windowId);

  if (!control) {
    return jsonResponse({ message: "Window control not found" }, { status: 404 });
  }

  return jsonResponse(control);
}