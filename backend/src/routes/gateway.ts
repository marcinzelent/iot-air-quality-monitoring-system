/**
 * LoRaWAN gateway webhook handler for LORIOT.
 * Receives and processes binary sensor measurements.
 */

import crypto from "crypto";
import { z } from "zod";
import { type AppDatabaseLike } from "../lib/database";
import type { GatewayClient } from "../lib/gateway-client";
import { computeAutomaticWindowAngle } from "../lib/status";
import { jsonResponse, readJsonBody } from "../lib/http";
import { createLogger } from "../lib/logger";

// Validation schema for LORIOT webhook payload
const loriotSchema = z.object({
  cmd: z.literal("rx"),
  seqno: z.number(),
  EUI: z.string().min(1),
  ts: z.number(),
  fcnt: z.number(),
  port: z.number(),
  freq: z.number(),
  rssi: z.number(),
  snr: z.number(),
  toa: z.number(),
  dr: z.string(),
  ack: z.boolean(),
  bat: z.number(),
  offline: z.boolean(),
  confirmed: z.boolean(),
  devaddr: z.string().min(1),
  data: z.string().min(1)
});

type GatewayWindowTarget = {
  windowIndex: number;
  angle: number;
  manualOverride: boolean;
  name?: string;
};

interface DecodedPayload {
  roomId: number;
  co2: number;
  temperature: number;
  humidity: number;
  batteryLevel: number;
  windowCount: number;
  windows: GatewayWindowTarget[];
}

function isRoomZeroPayload(hexData: string): boolean {
  const buffer = Buffer.from(hexData, "hex");

  return buffer.length > 0 && buffer.readUInt8(0) === 0;
}

/**
 * Decodes hex-encoded measurement data from LoRaWAN payload.
 *
 * - Byte 0: Room ID (uint8)
 * - Bytes 1-2: CO₂ (uint16 big-endian, 0-65535 ppm)
 * - Bytes 3-4: Temperature (int16, in °C * 10, e.g. -10.5°C = -105, 25.3°C = 253)
 * - Bytes 5-6: Humidity (uint16, in % * 10, e.g. 50% = 500)
 * - Byte 7: Battery level (uint8, in %, 0-100)
 * - Byte 8: Window count (uint8, must be > 0)
 * - Bytes 9+: Window records, each 3 bytes:
 *   - Byte 0: Window index (uint8, 1-based)
 *   - Byte 1: Window angle (uint8, 0-90)
 *   - Byte 2: Bit 0 contains manual override flag (bool)
 */
function decodeLoraPayload(hexData: string): DecodedPayload {
  const buffer = Buffer.from(hexData, "hex");

  if (buffer.length < 9) {
    throw new Error(`Invalid payload length: expected at least 9 bytes, got ${buffer.length}`);
  }

  const roomId = buffer.readUInt8(0);
  const co2 = buffer.readUInt16BE(1);
  const temperature = buffer.readInt16BE(3) / 10;
  const humidity = buffer.readUInt16BE(5) / 10;
  const batteryLevel = buffer.readUInt8(7);
  const windowCount = buffer.readUInt8(8);

  if (windowCount === 0) {
    throw new Error("Invalid window payload: window count must be greater than 0");
  }

  const expectedLength = 9 + windowCount * 3;

  if (buffer.length !== expectedLength) {
    throw new Error(`Invalid window payload: expected ${expectedLength} bytes for ${windowCount} windows, got ${buffer.length}`);
  }

  const windows: GatewayWindowTarget[] = [];

    for (let offset = 9; offset < buffer.length; offset += 3) {
    const windowIndex = buffer.readUInt8(offset);
    const angle = buffer.readUInt8(offset + 1);
    const windowFlags = buffer.readUInt8(offset + 2);

    const manualOverride = (windowFlags & 0x01) !== 0;

    windows.push({ windowIndex, angle, manualOverride, name: `Window ${windowIndex}` });
  }

  return { roomId, co2, temperature, humidity, batteryLevel, windowCount, windows };
}

export async function handleGatewayWebhook(request: Request, database: AppDatabaseLike, gatewayClient?: GatewayClient): Promise<Response> {
  const parsedBody = await readJsonBody<unknown>(request);
  const logger = createLogger();

  logger.info("Received gateway webhook", { body: parsedBody.ok ? parsedBody.body : "Invalid JSON", ip: request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || request.headers.get("X-Real-IP") });

  if (!parsedBody.ok) {
    return parsedBody.response;
  }

  // Ignore txd (transmit downlink) result messages from the gateway
  // and return 200 OK instead of a 400 Bad Request.
  const maybeCmd = (parsedBody.body as any)?.cmd;
  if (maybeCmd === "txd") {
    return jsonResponse({ ignored: true }, { status: 200 });
  }

  const parsed = loriotSchema.safeParse(parsedBody.body);

  if (!parsed.success) {
    return jsonResponse({ message: "Invalid format" }, { status: 400 });
  }

  if (isRoomZeroPayload(parsed.data.data)) {
    return jsonResponse({ ignored: true }, { status: 200 });
  }

  let payload: DecodedPayload;
  try {
    payload = decodeLoraPayload(parsed.data.data);

    // Validate numeric ranges explicitly
    if (payload.co2 < 0 || payload.co2 > 65535) throw new Error("CO2 value out of range");
    if (payload.temperature < -50 || payload.temperature > 100) throw new Error("Temperature value out of range");
    if (payload.humidity < 0 || payload.humidity > 100) throw new Error("Humidity value out of range");
    if (payload.batteryLevel < 0 || payload.batteryLevel > 100) throw new Error("Battery level out of range");
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : "Unknown error";
    logger.warn("Failed to decode/validate payload", { error: errorMsg, raw: parsed.data.data });
    return jsonResponse({ message: `Failed to decode payload: ${errorMsg}` }, { status: 400 });
  }

  logger.debug("Decoded webhook payload", payload);

  const timestamp = new Date(parsed.data.ts).toISOString();
  const roomId = payload.roomId;

  await database.upsertRoom(roomId, "Room " + roomId);

  const windowTargets = payload.windows;

  const messageIds: string[] = [];

  for (const [index, windowTarget] of windowTargets.entries()) {
    const windowId = windowTarget.windowIndex;
    let window = await database.getWindow(roomId, windowId);

    if (!window) {
      window = await database.createWindow({
        windowId,
        roomId,
        name: `Window ${windowTarget.windowIndex}`
      });
    }

    const measurementId = crypto.randomUUID();
    await database.insertMeasurement({
      measurementId,
      roomId,
      timestamp,
      co2: payload.co2,
      temperature: payload.temperature,
      humidity: payload.humidity,
    });

    await database.ensureWindowControlFromMeasurement(
      windowId,
      roomId,
      windowTarget.angle,
      windowTarget.manualOverride,
      payload.co2,
      payload.temperature,
      payload.humidity,
      payload.batteryLevel,
      timestamp
    );

    const logId = crypto.randomUUID();
    await database.insertLog({
      logId,
      timestamp,
      roomId,
      eventType: "measurement",
      description: "Measurement received from gateway",
      details: {
        roomId: payload.roomId,
        co2: payload.co2,
        temperature: payload.temperature,
        humidity: payload.humidity,
        batteryLevel: payload.batteryLevel,
        windowCount: payload.windowCount,
        windows: payload.windows,
      },
      severityLevel: "info"
    });

    messageIds.push(logId);
  }

  // After processing measurements, apply automatic ventilation based on room status.
  try {
    const autoOpenAngle = computeAutomaticWindowAngle(payload.co2);

    if (autoOpenAngle !== null && gatewayClient) {

      for (const wt of windowTargets) {
        // Skip windows that report they were manually overridden
        if (wt.manualOverride) continue;

        const windowId = wt.windowIndex;

        const current = await database.getWindowControl(roomId, windowId);

        if (current && current.manualOverride) continue;

        if (current && current.angle === autoOpenAngle) continue;

        // Persist the automatic control (manualOverride: false)
        await database.upsertWindowControl({ windowId, roomId, angle: autoOpenAngle, manualOverride: false });

        // Send downlink to gateway (ignore failures but log them)
        try {
          await gatewayClient.sendGatewayCommand({ command: 1, roomId, angle: autoOpenAngle });
        } catch (err) {
          // Continue; gateway might be temporarily unavailable
          logger.error("Failed to send automatic open command", err, { roomId, windowId });
        }
      }
    }
  } catch (err) {
    logger.error("Automatic ventilation check failed", err, { roomId });
  }

  return jsonResponse({
    success: true,
    messageId: messageIds[0],
    messageIds
  });
}