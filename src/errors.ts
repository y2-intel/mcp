import type { Y2McpConfig } from "./config.js";
import { redactKnownSecrets } from "./config.js";

export class Y2ApiError extends Error {
	readonly status: number;
	readonly code: string | undefined;
	readonly retryAfter: string | undefined;
	/** The resource's current ETag, which a 412 for a stale If-Match carries. */
	readonly etag: string | undefined;

	constructor(
		message: string,
		options: { status: number; code?: string; retryAfter?: string; etag?: string },
	) {
		super(message);
		this.name = "Y2ApiError";
		this.status = options.status;
		this.code = options.code;
		this.retryAfter = options.retryAfter;
		this.etag = options.etag;
	}
}

export function formatToolError(error: unknown, config: Y2McpConfig): string {
	if (error instanceof Y2ApiError) {
		const retry = error.retryAfter ? ` Retry after: ${error.retryAfter}.` : "";
		const current = error.etag ? ` Current ETag: ${error.etag}.` : "";
		const code = error.code ? ` ${error.code}:` : "";
		return `Y2 API error ${error.status}.${code} ${redactKnownSecrets(error.message, config)}.${retry}${current}`;
	}
	if (error instanceof Error) {
		return redactKnownSecrets(error.message, config);
	}
	return "Unknown Y2 MCP error.";
}
