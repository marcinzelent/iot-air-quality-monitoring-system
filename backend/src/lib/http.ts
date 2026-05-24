/**
 * HTTP utilities for request/response handling.
 * 
 * Provides:
 * - CORS header configuration
 * - Request ID resolution for distributed tracing
 * - JSON response creation with proper headers
 * - Response finalization with metadata headers
 * - Request body JSON parsing with error handling
 */

import crypto from "crypto";

/** CORS headers allowing requests from all origins */
export const corsHeaders = {
	"access-control-allow-origin": "*",
	"access-control-allow-headers": "content-type, authorization, x-request-id",
	"access-control-allow-methods": "GET,POST,OPTIONS"
};

/**
 * Resolves or generates a unique request ID for distributed tracing.
 * Uses x-request-id header if present, otherwise generates a UUID.
 * 
 * @param {Request} request - The HTTP request
 * @returns {string} Request ID (UUID format)
 */
export function resolveRequestId(request: Request): string {
	return request.headers.get("x-request-id")?.trim() || crypto.randomUUID();
}

/**
 * Creates a JSON response with proper content-type header.
 * 
 * @param {unknown} body - The response body (will be JSON serialized)
 * @param {ResponseInit} init - Optional response initialization (status, headers, etc.)
 * @returns {Response} JSON response with content-type application/json
 */
export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
	return Response.json(body, {
		...init,
		headers: {
			"content-type": "application/json; charset=utf-8",
			...(init.headers ?? {})
		}
	});
}

/**
 * Finalizes a response by adding request ID and CORS headers.
 * Called on all responses to ensure consistent header injection.
 * 
 * @param {Response} response - The original HTTP response
 * @param {string} requestId - Request ID to include in response
 * @returns {Response} Response with added metadata headers
 */
export function finalizeResponse(response: Response, requestId: string): Response {
	const headers = new Headers(response.headers);

	// Add request ID for distributed tracing
	headers.set("x-request-id", requestId);

	// Add CORS headers to all responses
	for (const [key, value] of Object.entries(corsHeaders)) {
		headers.set(key, value);
	}

	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers
	});
}

/**
 * Creates an OPTIONS response for CORS preflight requests.
 * 
 * @returns {Response} 204 No Content response with CORS headers
 */
export function optionsResponse(): Response {
	return new Response(null, {
		status: 204,
		headers: corsHeaders
	});
}

/**
 * Safely parses JSON from request body.
 * Returns a discriminated union for type-safe error handling.
 * 
 * @template T The expected request body type
 * @param {Request} request - The HTTP request to parse
 * @returns {Promise<{ok: true, body: T} | {ok: false, response: Response}>} Parsed body or error response
 */
export async function readJsonBody<T>(request: Request): Promise<{ ok: true; body: T } | { ok: false; response: Response }> {
	try {
		return {
			ok: true,
			body: (await request.json()) as T
		};
	} catch {
		// Return error response for invalid JSON
		return {
			ok: false,
			response: jsonResponse({ message: "Invalid JSON" }, { status: 400 })
		};
	}
}
