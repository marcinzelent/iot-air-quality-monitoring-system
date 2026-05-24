/**
 * Main application module for the IoT sensor backend API.
 * 
 * Handles:
 * - HTTP request routing (auth, rooms, measurements, logs, gateway webhooks)
 * - Request/response middleware (authentication, CORS, request IDs)
 * - Environment validation and initialization
 * - Room and window management
 * 
 * Architecture:
 * - Hono framework for HTTP routing
 * - Bearer token auth for gateway webhooks
 * - JWT-based auth for API endpoints
 * - Cloudflare D1 database integration
 * - LoRaWAN gateway downlink support (via LORIOT or mock client)
 */

import { env } from "cloudflare:workers";
import { z } from "zod";
import { Hono } from "hono";
import { AppDatabase, type AppDatabaseLike } from "./lib/database";
import { createGatewayClient, type GatewayClient } from "./lib/gateway-client";
import { finalizeResponse, jsonResponse, optionsResponse, resolveRequestId } from "./lib/http";
import { bearerAuth } from "hono/bearer-auth";
import { requireAuth } from "./middleware/auth";
import { handleAuthLogin, handleAuthRefresh } from "./routes/auth";
import { handleGatewayWebhook } from "./routes/gateway";
import { handleLogRequest, handleLogsList } from "./routes/logs";
import { handleMeasurementsRequest } from "./routes/measurements";
import { handleRoomStatus, handleRoomsList, handleListWindows, handleGetWindow, handleWindowControl, handleWindowControlStatus } from "./routes/rooms";

/** App interface for request handling */
export type App = {
	fetch(request: Request): Promise<Response>;
};

/** Runtime context passed to all route handlers */
type AppRuntime = {
	database: AppDatabaseLike;
	gatewayClient: GatewayClient;
};

// Constants
/** Maximum room ID value (uint8 range) */
const ROOM_ID_MAX = 255;

/**
 * Parses and validates a room ID from URL parameter.
 * 
 * @param {string | undefined} value - The raw room ID from URL
 * @returns {number | null} Parsed room ID if valid, null otherwise
 */
function parseRoomId(value: string | undefined): number | null {
	if (!value) return null;
	const roomId = Number(value);
	// Validate room ID is a non-negative integer within uint8 range (0-255)
	return Number.isInteger(roomId) && roomId >= 0 && roomId <= ROOM_ID_MAX ? roomId : null;
}

/**
 * Parses and validates a window ID from URL parameter.
 * 
 * @param {string | undefined} value - The raw window ID from URL
 * @returns {number | null} Parsed window ID if valid, null otherwise
 */
function parseWindowId(value: string | undefined): number | null {
	if (!value) return null;
	const windowId = Number(value);
	// Window IDs can be any non-negative integer
	return Number.isInteger(windowId) && windowId >= 0 ? windowId : null;
}

/**
 * Creates and configures the Hono HTTP application.
 * 
 * Performs:
 * - Environment variable validation with early failure on startup
 * - Admin user seeding (creates default admin if not exists)
 * - Gateway client initialization for LoRaWAN downlink commands
 * - Route registration with appropriate middleware
 * - CORS and request ID handling
 * 
 * @param {AppDatabaseLike} database - Database instance (defaults to Cloudflare D1)
 * @returns {Promise<App>} Configured app ready to handle requests
 * @throws {Error} If environment validation fails
 */
export async function createApp(database: AppDatabaseLike = new AppDatabase(env.DB)): Promise<App> {
	// Validate required environment variables early to fail fast in startup
	const parsedEnv = {
		ADMIN_USERNAME: env.ADMIN_USERNAME?.trim() || undefined,
		ADMIN_PASSWORD: env.ADMIN_PASSWORD?.trim() || undefined,
		JWT_SECRET: env.JWT_SECRET?.trim() || undefined,
		JWT_REFRESH_SECRET: env.JWT_REFRESH_SECRET?.trim() || undefined,
		WEBHOOK_AUTH_TOKEN: env.WEBHOOK_AUTH_TOKEN?.trim() || undefined
	} as const;

	const envSchema = z.object({
		ADMIN_USERNAME: z.string().min(1),
		ADMIN_PASSWORD: z.string().min(1),
		JWT_SECRET: z.string().min(1).optional(),
		JWT_REFRESH_SECRET: z.string().min(1).optional(),
		WEBHOOK_AUTH_TOKEN: z.string().min(1).optional()
	});

	try {
		envSchema.parse(parsedEnv);
	} catch (err) {
		throw new Error(`Invalid environment configuration: ${(err as Error).message}`);
	}

	await database.seedAdminUser(env.ADMIN_USERNAME, env.ADMIN_PASSWORD);

	const runtime: AppRuntime = {
		database,
		gatewayClient: createGatewayClient({
			endpoint: env.LORIOT_DOWNLINK_URL,
			authToken: env.LORIOT_AUTH_TOKEN,
			appId: env.LORIOT_APP_ID,
			deviceEui: env.LORIOT_DEVICE_EUI,
			port: Number(env.LORIOT_PORT),
			confirmed: String(env.LORIOT_CONFIRMED).toLowerCase() === "true",
			priority: Number(env.LORIOT_PRIORITY)
		})
	};

	const app = new Hono();

	app.get("/health", (c) => {
		return jsonResponse({ status: "ok", environment: env.NODE_ENV || "development" });
	});

	app.post("/api/auth/login", async (c) => await handleAuthLogin(c.req.raw, runtime.database));
	app.post("/api/auth/refresh", async (c) => await handleAuthRefresh(c.req.raw));

	const webhookBearer = bearerAuth({ token: env.WEBHOOK_AUTH_TOKEN });
	app.post("/api/gateway/webhook", webhookBearer, async (c) => await handleGatewayWebhook(c.req.raw, runtime.database, runtime.gatewayClient));

	// Apply authentication middleware to API routes, but exempt auth and webhook endpoints
	app.use('/api/*', async (c, next) => {
		const path = c.req.path;
		if (path.startsWith('/api/auth') || path === '/api/gateway/webhook') {
			return await next();
		}

		return await requireAuth(c as any, next);
	});

	app.get("/api/rooms", async (c) => {
		return handleRoomsList(runtime.database);
	});

	// Rooms routes (explicit handlers instead of path-splitting)
	app.get('/api/rooms/:roomId', async (c) => {
		const roomId = parseRoomId(c.req.param('roomId'));
		if (roomId === null) return jsonResponse({ message: 'Not found' }, { status: 404 });

		return handleRoomStatus(runtime.database, roomId);
	});

	app.get('/api/rooms/:roomId/windows', async (c) => {
		const roomId = parseRoomId(c.req.param('roomId'));
		if (roomId === null) return jsonResponse({ message: 'Not found' }, { status: 404 });

		return handleListWindows(runtime.database, roomId);
	});

	app.get('/api/rooms/:roomId/windows/:windowId', async (c) => {
		const roomId = parseRoomId(c.req.param('roomId'));
		if (roomId === null) return jsonResponse({ message: 'Not found' }, { status: 404 });

		const windowId = parseWindowId(c.req.param('windowId'));
		if (windowId === null) return jsonResponse({ message: 'Not found' }, { status: 404 });

		return handleGetWindow(runtime.database, roomId, windowId);
	});

	app.get('/api/rooms/:roomId/windows/:windowId/control', async (c) => {
		const roomId = parseRoomId(c.req.param('roomId'));
		if (roomId === null) return jsonResponse({ message: 'Not found' }, { status: 404 });

		const windowId = parseWindowId(c.req.param('windowId'));
		if (windowId === null) return jsonResponse({ message: 'Not found' }, { status: 404 });

		return handleWindowControlStatus(runtime.database, roomId, windowId);
	});

	app.post('/api/rooms/:roomId/windows/:windowId/control', async (c) => {
		const roomId = parseRoomId(c.req.param('roomId'));
		if (roomId === null) return jsonResponse({ message: 'Not found' }, { status: 404 });

		const windowId = parseWindowId(c.req.param('windowId'));
		if (windowId === null) return jsonResponse({ message: 'Not found' }, { status: 404 });

		return handleWindowControl(runtime.database, runtime.gatewayClient, c.req.raw, roomId, windowId);
	});

	// Measurements (explicit GET)
	app.get('/api/measurements/:roomId', async (c) => {
		const roomId = parseRoomId(c.req.param('roomId'));
		if (roomId === null) return jsonResponse({ message: 'Not found' }, { status: 404 });

		return handleMeasurementsRequest(runtime.database, roomId, c.req.query());
	});

	// Logs (protected)
	app.get("/api/logs", async (c) => {
		return handleLogsList(runtime.database, c.req.query());
	});

	app.get('/api/logs/:logId', async (c) => {
		const logId = c.req.param('logId');
		if (!logId) return jsonResponse({ message: 'Not found' }, { status: 404 });

		return handleLogRequest(runtime.database, logId);
	});

	// Fallback 404 for common methods on undefined routes
	app.on(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'], '*', () => jsonResponse({ message: 'Not found' }, { status: 404 }));

	// Return configured app with request finalization middleware
	return {
		/**
		 * Handles incoming requests with request ID assignment and response finalization.
		 * 
		 * Processes:
		 * - OPTIONS requests (CORS preflight)
		 * - Request ID generation for tracing
		 * - Response header injection (Content-Type, request ID)
		 * 
		 * @param {Request} request - The incoming HTTP request
		 * @returns {Promise<Response>} Finalized HTTP response with metadata
		 */
		async fetch(request: Request): Promise<Response> {
			// Generate or extract request ID for distributed tracing
			const requestId = resolveRequestId(request);

			// Handle CORS preflight requests
			if (request.method === "OPTIONS") {
				return finalizeResponse(optionsResponse(), requestId);
			}

			// Route the request through Hono and get response
			const response: Response = await app.fetch(request);

			// Add metadata headers (Content-Type, request ID) and return
			return finalizeResponse(response, requestId);
		}
	};
}
