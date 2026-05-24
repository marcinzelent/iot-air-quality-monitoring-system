/**
 * Gateway client for sending LoRaWAN downlink commands.
 * 
 * Supports:
 * - HTTP client: Sends commands to LORIOT downlink endpoint
 * - Mock client: Returns success without making HTTP requests
 * 
 * Command formats:
 * - Command 0: Stop (no payload)
 * - Command 1: Set window angle for a room
 */

import crypto from "crypto";

/** Request to send a downlink command to gateway */
export type DownlinkRequest = {
  command: 0 | 1;      // 0 = stop, 1 = set angle
  roomId: number;      // Target room ID
  angle?: number;      // Window angle for command 1 (0-90 degrees)
};

/** Response from gateway downlink request */
export type DownlinkResponse = {
  downlinkId: string;  // Unique identifier for this command
  accepted: boolean;   // Whether gateway accepted the request
  transport: "mock" | "http"; // Which client transported this
};

/** Configuration for LORIOT gateway HTTP client */
export type LoriotGatewayConfig = {
  endpoint: string;    // LORIOT downlink endpoint URL
  authToken: string;   // Bearer token for LORIOT API
  appId: string;       // LORIOT application ID
  deviceEui: string;   // Target LoRaWAN device EUI
  port: number;        // LORIOT port for downlinks
  confirmed: boolean;  // Request confirmed delivery
  priority: number;    // Message priority (0-2)
};

/** Interface for gateway clients (HTTP or mock) */
export interface GatewayClient {
  sendGatewayCommand(request: DownlinkRequest): Promise<DownlinkResponse>;
}

/**
 * Mock gateway client for testing and development.
 * Returns success responses without making actual HTTP requests.
 */
export class MockGatewayClient implements GatewayClient {
  /**
   * Returns a mock successful response.
   * @param _request - Ignored; mock always succeeds
   * @returns Promise resolving to success response
   */
  async sendGatewayCommand(_request: DownlinkRequest): Promise<DownlinkResponse> {
    return {
      downlinkId: `mock_${crypto.randomUUID()}`,
      accepted: true,
      transport: "mock"
    };
  }
}

/**
 * HTTP gateway client for real LORIOT communication.
 * Encodes commands into binary payloads and sends to LORIOT API.
 */
export class HttpGatewayClient implements GatewayClient {
  constructor(private readonly config: LoriotGatewayConfig) {}

  /**
   * Encodes command request into binary payload format.
   * 
   * Format:
   * - Command 0 (reset time): Single byte 0x00
   * - Command 1 (set angle): [0x01, roomId (uint8), angle (uint8)]
   * 
   * @param request - The downlink request
   * @returns Hex-encoded binary payload
   */
  private encodeDataPayload(request: DownlinkRequest): string {
    // Command 0: Reset time command (single byte)
    if (request.command === 0) {
      return this.encodeBytes([0x00]);
    }

    // Command 1: Set window angle (requires room and angle)
    if (request.roomId == null || request.angle == null) {
      throw new Error("Missing command data for set window angle request");
    }

    return this.encodeBytes([
      0x01,
      this.toByte(request.roomId, "roomId"),
      this.toByte(request.angle, "angle")
    ]);
  }

  /**
   * Converts byte array to hex string (uppercase).
   * @param bytes - Array of numbers (0-255)
   * @returns Hex-encoded string
   */
  private encodeBytes(bytes: number[]): string {
    return Buffer.from(bytes).toString("hex").toUpperCase();
  }

  /**
   * Validates a value fits in a single byte (0-255).
   * @param value - The numeric value to validate
   * @param fieldName - Field name for error message
   * @returns The value if valid
   * @throws Error if value is invalid
   */
  private toByte(value: number, fieldName: string): number {
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      throw new Error(`Invalid ${fieldName}: expected uint8`);
    }

    return value;
  }

  /**
   * Sends a downlink command to LORIOT gateway via HTTP.
   * 
   * @param request - The command to send
   * @returns Promise resolving to response with ID and acceptance status
   * @throws Error on HTTP request failure
   */
  async sendGatewayCommand(request: DownlinkRequest): Promise<DownlinkResponse> {
    let response: Response;
    const requestBody = {
      cmd: "tx",
      EUI: this.config.deviceEui,
      port: this.config.port,
      confirmed: this.config.confirmed,
      priority: this.config.priority,
      data: this.encodeDataPayload(request),
      appid: this.config.appId
    };

    console.log("Sending gateway request", { endpoint: this.config.endpoint, body: requestBody });

    try {
      response = await fetch(this.config.endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(this.config.authToken ? { authorization: `Bearer ${this.config.authToken}` } : {})
        },
        body: JSON.stringify(requestBody)
      });
    } catch (error) {
      console.error("Gateway request failed", error);
      throw error;
    }

    if (!response.ok) {
      const responseBody = await response.text();

      console.error("Gateway request failed", {
        status: response.status,
        statusText: response.statusText,
        body: responseBody
      });

      throw new Error(`Gateway responded with ${response.status}`);
    }

    const responseBody = (await response.json()) as Partial<DownlinkResponse>;

    console.log("Gateway response", { status: response.status, body: responseBody });

    return {
      downlinkId: responseBody.downlinkId || `http_${crypto.randomUUID()}`,
      accepted: responseBody.accepted ?? true,
      transport: "http"
    };
  }
}

export function createGatewayClient(config: LoriotGatewayConfig): GatewayClient {
  if (!config.endpoint) {
    return new MockGatewayClient();
  }

  return new HttpGatewayClient({
    endpoint: config.endpoint,
    authToken: config.authToken,
    appId: config.appId,
    deviceEui: config.deviceEui,
    port: Number.isFinite(config.port) ? config.port : 1,
    confirmed: config.confirmed,
    priority: Number.isFinite(config.priority) ? config.priority : 0
  });
}