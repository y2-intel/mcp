import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "../src/config.js";
import { createServer } from "../src/server.js";
import { expandedReadToolNames, expandedWriteToolNames } from "../src/tools/api.js";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init: ResponseInit = {}) {
	return new Response(JSON.stringify(body), {
		...init,
		headers: {
			"content-type": "application/json",
			...(init.headers ?? {}),
		},
	});
}

async function withClient<T>(
	env: Record<string, string | undefined>,
	fn: (client: Client) => Promise<T>,
): Promise<T> {
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "y2-mcp-test", version: "0.0.0" });
	const server = createServer(loadConfig(env));
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	try {
		return await fn(client);
	} finally {
		await Promise.allSettled([server.close(), client.close()]);
	}
}

async function listToolNames(env: Record<string, string | undefined> = {}) {
	return await withClient(env, async (client) => {
		const { tools } = await client.listTools();
		return tools.map((tool) => tool.name).sort();
	});
}

describe("createServer", () => {
	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	it("orchestrates Project charts with explicit write admission and recoverable response chunks", async () => {
		const requests: Request[] = [];
		const payload = { data: { revision: 1, svg: "a".repeat(2100), issues: [] } };
		globalThis.fetch = async (input, init) => {
			requests.push(new Request(input, init));
			return jsonResponse(payload);
		};
		const env = { Y2_API_KEY: "y2_test", Y2_API_BASE_URL: "https://api.example.com", Y2_MCP_MAX_RESPONSE_CHARS: "1000" };
		const tools = await listToolNames(env);
		for (const name of ["y2_list_project_charts","y2_get_project_chart","y2_find_project_chart_entities","y2_get_project_chart_node_context","y2_export_project_chart"]) assert.ok(tools.includes(name), name);
		for (const name of ["y2_create_project_chart","y2_update_project_chart","y2_copy_project_chart","y2_link_project_chart_entity","y2_set_default_project_chart","y2_delete_project_chart","y2_restore_project_chart_version"]) assert.ok(!tools.includes(name), name);
		await withClient({...env, Y2_MCP_ENABLE_WRITE_TOOLS:"1"}, async client => {
			const resource=await client.readResource({uri:"y2://charts/authoring"});
			assert.ok("text" in resource.contents[0]); const guide=JSON.parse(resource.contents[0].text);
			assert.deepEqual(guide.operations.map((entry:{op:string})=>entry.op),["nodes","links"]);
			const projectId="prj_"+"a".repeat(24);
			const chartId="pch_"+"b".repeat(24);
			const body={title:"Local charter",outline:{nodes:[{key:"city",name:"City"},{key:"vendor",name:"Vendor"}],links:[{from:"city",to:"vendor",caption:"paid"}]}};
			const result=await client.callTool({name:"y2_create_project_chart",arguments:{projectId,idempotencyKey:"create-charter-1",body}});
			assert.ok(!result.isError);
			assert.equal(requests[0].method, "POST");
			assert.equal(requests[0].url, `https://api.example.com/api/v1/projects/${projectId}/charts`);
			assert.equal(requests[0].headers.get("idempotency-key"), "create-charter-1");
			assert.deepEqual(await requests[0].json(),body);
			// A bare revision becomes the strong ETag the API expects.
			await client.callTool({name:"y2_update_project_chart",arguments:{chartId,ifMatch:"7",body:{operations:[{op:"remove",group:"nodes",id:crypto.randomUUID()}]}}});
			assert.equal(requests[1].method, "PATCH");
			assert.equal(requests[1].headers.get("if-match"), '"r7"');
			let offset: number | null = 0;
			let snapshot: string | undefined;
			let text="";
			while (offset !== null) {
				const reply = await client.callTool({ name:"y2_preview_project_chart",arguments:{chartId,ifMatch:'"r1"',offset,snapshot}});
				const data = JSON.parse((reply.content as {text:string}[])[0].text);
				assert.equal(snapshot ?? data.snapshot, data.snapshot);
				snapshot = data.snapshot;
				text+=data.chunk;
				offset=data.nextOffset;
				assert.ok(requests.length < 12);
			}
			assert.deepEqual(JSON.parse(text),payload);
			assert.equal(new URL(requests.at(-1)!.url).pathname, `/api/v1/project-charts/${chartId}/preview`);
			globalThis.fetch = async () => jsonResponse({data:{revision:1,svg:"changed",issues:[]}});
			const stale = await client.callTool({name:"y2_preview_project_chart",arguments:{chartId,offset:500,snapshot}});
			assert.equal(stale.isError,true);
			globalThis.fetch = async (input) => {
				assert.equal(new URL(new Request(input).url).searchParams.get("format"), "pdf");
				return new Response(Buffer.from("%PDF"), {headers:{"content-type":"application/pdf",etag:'"r2"',"content-disposition":'attachment; filename="texas-industrial-sites.pdf"'}});
			};
			const file=await client.callTool({name:"y2_export_project_chart",arguments:{chartId,format:"pdf",ifMatch:"r2"}});
			assert.deepEqual(file.content,[{type:"resource",resource:{uri:`y2://charts/${chartId}/r2/texas-industrial-sites.pdf`,mimeType:"application/pdf",blob:"JVBERg=="}}]);
			for (const name of ["../other.pdf", "bad.png", "pch_abc-r2.pdf"]) {
				globalThis.fetch = async () => new Response(Buffer.from("%PDF"), {headers:{
					"content-type":"application/pdf",
					"content-disposition":`attachment; filename="${name}"`,
				}});
				const fallback=await client.callTool({name:"y2_export_project_chart",arguments:{chartId,format:"pdf"}});
				assert.deepEqual(fallback.content,[{type:"resource",resource:{uri:`y2://charts/${chartId}/latest/project-chart.pdf`,mimeType:"application/pdf",blob:"JVBERg=="}}]);
			}
			globalThis.fetch = async () => new Response(null, {status:204,headers:{etag:'"r3"'}});
			const unlinked=await client.callTool({name:"y2_unlink_project_chart_entity",arguments:{chartId,nodeId:crypto.randomUUID(),entityId:"ent_"+"c".repeat(24),ifMatch:"2"}});
			assert.deepEqual(JSON.parse((unlinked.content as {text:string}[])[0].text),{status:204,etag:'"r3"'});
		});
	});

	it("sends the arrange operation and reports layout lint from chart updates and previews", async () => {
		const requests: Request[] = [];
		const [fund, firm, link] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
		const lint = { overlaps: [[fund, firm]], offPage: [link], labelCollisions: [] };
		let reply: unknown = { data: { revision: 3 }, meta: { layout: lint } };
		globalThis.fetch = async (input, init) => {
			requests.push(new Request(input, init));
			return jsonResponse(reply, { headers: { etag: '"r3"' } });
		};
		const env = { Y2_API_KEY: "y2_test", Y2_API_BASE_URL: "https://api.example.com", Y2_MCP_ENABLE_WRITE_TOOLS: "1", Y2_MCP_MAX_RESPONSE_CHARS: "1000" };
		await withClient(env, async (client) => {
			const { tools } = await client.listTools();
			for (const name of ["y2_update_project_chart", "y2_copy_project_chart"])
				assert.match(JSON.stringify(tools.find((tool) => tool.name === name)?.inputSchema), /"const":"arrange"/, name);
			const chartId = "pch_" + "b".repeat(24);
			const update = (operations: unknown[]) =>
				client.callTool({ name: "y2_update_project_chart", arguments: { chartId, ifMatch: "2", idempotencyKey: "arrange-by-type-1", body: { operations } } });
			const operations = [
				{ op: "nodes", create: false, item: { id: fund, pinned: true } },
				{ op: "arrange", by: "type" },
			];
			const result = await update(operations);
			assert.ok(!result.isError);
			assert.equal(requests[0].method, "PATCH");
			assert.equal(requests[0].headers.get("if-match"), '"r2"');
			assert.equal(requests[0].headers.get("idempotency-key"), "arrange-by-type-1");
			assert.deepEqual(await requests[0].json(), { operations });
			const [payload, note] = (result.content as { text: string }[]).map((part) => part.text);
			assert.deepEqual(JSON.parse(payload), reply);
			const [summary, findings] = note.split("\n");
			assert.match(summary, /^Layout lint: 1 overlapping node pair, 1 object off the page, 0 caption collisions\./);
			assert.deepEqual(JSON.parse(findings), lint);
			// Only the published layout is accepted; nothing reaches the API.
			for (const op of [{ op: "arrange", by: "date" }, { op: "arrange" }, { op: "arrange", by: "type", pinned: true }])
				assert.equal((await update([op])).isError, true, JSON.stringify(op));
			assert.equal(requests.length, 1);

			// Older API responses omit underLabels. Preserve their original summary.
			const legacy = { overlaps: [], offPage: [], labelCollisions: [] };
			reply = { data: { revision: 3, svg: "<svg/>", issues: [] }, meta: { layout: legacy } };
			const clear = await client.callTool({ name: "y2_preview_project_chart", arguments: { chartId, ifMatch: "3" } });
			assert.equal((clear.content as { text: string }[])[1].text, "Layout lint: clear. No overlapping nodes, nothing off the page and no caption collisions.");
			const crossing = { ...legacy, underLabels: [[link, firm]] };
			reply = { data: { revision: 3, svg: "<svg/>", issues: [] }, meta: { layout: crossing } };
			const preview = await client.callTool({ name: "y2_preview_project_chart", arguments: { chartId, ifMatch: "3" } });
			const [warning, pairs] = (preview.content as { text: string }[])[1].text.split("\n");
			assert.match(warning, /1 line under a label\./);
			assert.deepEqual(JSON.parse(pairs), crossing);
			// A chunked body carries the lint on its first page only.
			reply = { data: { revision: 3, svg: "a".repeat(2100), issues: [] }, meta: { layout: lint } };
			const first = await client.callTool({ name: "y2_preview_project_chart", arguments: { chartId } });
			const pages = first.content as { text: string }[];
			assert.equal(pages.length, 2);
			assert.match(pages[1].text, /^Layout lint: 1 overlapping node pair/);
			const { snapshot, nextOffset } = JSON.parse(pages[0].text);
			const next = await client.callTool({ name: "y2_preview_project_chart", arguments: { chartId, offset: nextOffset, snapshot } });
			assert.equal((next.content as unknown[]).length, 1);
			// Responses without lint keep a single text block.
			reply = { data: { revision: 3, svg: "<svg/>", issues: [] } };
			const plain = await client.callTool({ name: "y2_preview_project_chart", arguments: { chartId } });
			assert.deepEqual(plain.content, [{ type: "text", text: JSON.stringify(reply) }]);
		});
	});

	it("does not expose Agent Y2 by default", async () => {
		const tools = await listToolNames();
		for (const toolName of [
			"y2_get_openapi_operation",
			"y2_get_report",
			"y2_list_news",
			"y2_list_reports",
			...expandedReadToolNames,
		]) {
			assert.ok(tools.includes(toolName), toolName);
		}
		assert.equal(tools.includes("y2_ask_agent"), false);
		assert.equal(tools.includes("y2_create_chat_completion"), false);
		for (const toolName of expandedWriteToolNames) {
			assert.equal(tools.includes(toolName), false, toolName);
		}
	});

	it("exposes Agent Y2 only when explicitly enabled", async () => {
		const tools = await listToolNames({ Y2_MCP_ENABLE_AGENT: "1" });
		assert.ok(tools.includes("y2_ask_agent"));
		assert.ok(tools.includes("y2_create_chat_completion"));
	});

	it("advertises read-only hints for default external API tools", async () => {
		await withClient({}, async (client) => {
			const { tools } = await client.listTools();
			for (const tool of tools) {
				assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
				assert.equal(tool.annotations?.openWorldHint, true, tool.name);
				assert.ok(tool.title, tool.name);
			}
		});
	});

	it("advertises Agent Y2 as an opt-in action-capable tool", async () => {
		await withClient({ Y2_MCP_ENABLE_AGENT: "1" }, async (client) => {
			const { tools } = await client.listTools();
			const agentTool = tools.find((tool) => tool.name === "y2_ask_agent");
			assert.equal(agentTool?.annotations?.readOnlyHint, false);
			assert.equal(agentTool?.annotations?.destructiveHint, true);
			assert.equal(agentTool?.annotations?.idempotentHint, false);
			assert.equal(agentTool?.annotations?.openWorldHint, true);
			assert.equal(agentTool?.title, "Ask Agent Y2");
		});
	});

	it("exposes write tools only when explicitly enabled", async () => {
		const tools = await listToolNames({ Y2_MCP_ENABLE_WRITE_TOOLS: "1" });
		for (const toolName of expandedWriteToolNames) {
			assert.ok(tools.includes(toolName), toolName);
		}
	});

	it("advertises resource and prompt display metadata", async () => {
		await withClient({}, async (client) => {
			const [{ resources }, { prompts }] = await Promise.all([
				client.listResources(),
				client.listPrompts(),
			]);

			assert.ok(resources.find((resource) => resource.name === "y2-openapi")?.title);
			assert.ok(resources.find((resource) => resource.name === "y2-quickstart")?.description);
			assert.ok(prompts.find((prompt) => prompt.name === "integrate-y2-api")?.title);
			assert.ok(prompts.find((prompt) => prompt.name === "debug-y2-api-call")?.description);
		});
	});

	it("routes expanded v1 tools through the API v1 base with auth", async () => {
		const requests: Request[] = [];
		globalThis.fetch = async (input, init) => {
			requests.push(new Request(input, init));
			return jsonResponse({ ok: true });
		};

		await withClient(
			{ Y2_API_KEY: "y2_test", Y2_API_BASE_URL: "https://api.example.com" },
			async (client) => {
				const result = await client.callTool({
					name: "y2_get_country_predictions",
					arguments: { countryCode: "US", limit: 2 },
				});

				assert.equal(result.isError, undefined);
				assert.equal(requests[0].url, "https://api.example.com/api/v1/osint/countries/US/predictions?limit=2");
				assert.equal(requests[0].headers.get("authorization"), "Bearer y2_test");
			},
		);
	});

	it("routes expanded v2 tools through the API root with auth", async () => {
		const requests: Request[] = [];
		globalThis.fetch = async (input, init) => {
			requests.push(new Request(input, init));
			return jsonResponse({ ok: true });
		};

		await withClient(
			{ Y2_API_KEY: "y2_test", Y2_API_BASE_URL: "https://api.example.com" },
			async (client) => {
				await client.callTool({
					name: "y2_list_incidents_v2",
					arguments: { category: "cyber", limit: 3 },
				});

				assert.equal(requests[0].url, "https://api.example.com/api/v2/incidents?category=cyber&limit=3");
				assert.equal(requests[0].headers.get("authorization"), "Bearer y2_test");
			},
		);
	});

	it("forwards CVE catalog filters only when requested", async () => {
		const requests: Request[] = [];
		globalThis.fetch = async (input, init) => {
			requests.push(new Request(input, init));
			return jsonResponse({ ok: true });
		};

		await withClient(
			{ Y2_API_KEY: "y2_test", Y2_API_BASE_URL: "https://api.example.com" },
			async (client) => {
				// Any catalog filter switches the API to catalog mode, so none is sent by default.
				await client.callTool({ name: "y2_list_cves_v2", arguments: { q: "CVE-2024-3094" } });
				await client.callTool({
					name: "y2_list_cves_v2",
					arguments: { q: "openssl", catalog: true, severity: "critical", remediation: "fix_published", kev: "true", sort: "cvss", limit: 5 },
				});
				for (const args of [{ catalog: false }, { kev: "false" }, { severity: "severe" }]) {
					const result = await client.callTool({ name: "y2_list_cves_v2", arguments: args });
					assert.equal(result.isError, true, JSON.stringify(args));
				}

				assert.equal(requests.length, 2);
				assert.equal(requests[0].url, "https://api.example.com/api/v2/cyber/cves?q=CVE-2024-3094&limit=50");
				assert.equal(
					requests[1].url,
					"https://api.example.com/api/v2/cyber/cves?q=openssl&catalog=true&severity=critical&remediation=fix_published&kev=true&sort=cvss&limit=5",
				);
			},
		);
	});

	it("allows public x402 receipt lookup without Y2_API_KEY", async () => {
		const requests: Request[] = [];
		globalThis.fetch = async (input, init) => {
			requests.push(new Request(input, init));
			return jsonResponse({ ok: true });
		};

		await withClient({ Y2_API_BASE_URL: "https://api.example.com" }, async (client) => {
			const result = await client.callTool({
				name: "y2_get_x402_receipt",
				arguments: { nonce: "nonce_123" },
			});

			assert.equal(result.isError, undefined);
			assert.equal(requests[0].url, "https://api.example.com/api/v1/x402/receipts/nonce_123");
			assert.equal(requests[0].headers.has("authorization"), false);
		});
	});

	it("routes opt-in write tools with JSON body and write annotations", async () => {
		const requests: Request[] = [];
		globalThis.fetch = async (input, init) => {
			requests.push(new Request(input, init));
			return jsonResponse({ ok: true });
		};

		await withClient(
			{
				Y2_API_KEY: "y2_test",
				Y2_API_BASE_URL: "https://api.example.com",
				Y2_MCP_ENABLE_WRITE_TOOLS: "1",
			},
			async (client) => {
				const { tools } = await client.listTools();
				const patchProfile = tools.find((tool) => tool.name === "y2_patch_profile");
				assert.equal(patchProfile?.annotations?.readOnlyHint, false);
				assert.equal(patchProfile?.annotations?.destructiveHint, true);

				await client.callTool({
					name: "y2_patch_profile",
					arguments: { profileId: "profile_123", body: { status: "paused" } },
				});

				assert.equal(requests[0].url, "https://api.example.com/api/v1/profiles/profile_123");
				assert.equal(requests[0].method, "PATCH");
				assert.equal(requests[0].headers.get("authorization"), "Bearer y2_test");
				assert.deepEqual(await requests[0].json(), { status: "paused" });
			},
		);
	});

	it("does not execute ledger writes without the write opt-in", async () => {
		let requests = 0;
		globalThis.fetch = async () => {
			requests++;
			return jsonResponse({ ok: true });
		};
		await withClient({ Y2_API_KEY: "y2_test" }, async (client) => {
			for (const name of ["y2_open_ledger_subject_v2", "y2_append_ledger_record_v2"]) {
				const result = await client.callTool({ name, arguments: { body: {} } });
				assert.equal(result.isError, true, name);
			}
		});
		assert.equal(requests, 0);
	});

	it("forwards opted-in ledger subject and record bodies with retry keys", async () => {
		const requests: Request[] = [];
		globalThis.fetch = async (input, init) => {
			requests.push(new Request(input, init));
			return jsonResponse({ ok: true });
		};
		const cases = [
			{
				name: "y2_open_ledger_subject_v2",
				path: "/api/v2/ledger/subjects",
				body: { class: "organization", entityId: `ent_${"a".repeat(24)}` },
			},
			{
				name: "y2_append_ledger_record_v2",
				path: "/api/v2/ledger/records",
				body: {
					kind: "designator",
					designator: { kind: "ticker", value: "ACME", namespace: "NASDAQ" },
				},
			},
			{
				name: "y2_append_ledger_record_v2",
				path: "/api/v2/ledger/records",
				body: {
					kind: "observation",
					observation: {
						method: "public-registry",
						sourceGrade: "primary",
						collector: "review-test",
						retrievedAt: "2026-10-05T00:00:00Z",
						excerpt: "Synthetic public filing",
						sourceUrl: "https://example.test/filing",
					},
				},
			},
			{
				name: "y2_append_ledger_record_v2",
				path: "/api/v2/ledger/records",
				body: {
					kind: "claim",
					claim: {
						op: "assert",
						predicate: "designated-by",
						from: `sbj_${"a".repeat(24)}`,
						to: `dsg_${"b".repeat(24)}`,
						evidenceRefs: [`obv_${"c".repeat(24)}`],
						confidence: 80,
						verification: "located",
					},
				},
			},
		];
		await withClient(
			{
				Y2_API_KEY: "y2_test",
				Y2_MCP_ENABLE_WRITE_TOOLS: "1",
				Y2_API_BASE_URL: "https://api.example.com",
			},
			async (client) => {
				for (const [index, entry] of cases.entries()) {
					const idempotencyKey = `ledger-write-test-${index}`;
					const result = await client.callTool({
						name: entry.name,
						arguments: { body: entry.body, idempotencyKey },
					});
					assert.equal(result.isError, undefined, JSON.stringify(result.content));
					assert.equal(requests[index].url, `https://api.example.com${entry.path}`);
					assert.equal(requests[index].method, "POST");
					assert.equal(requests[index].headers.get("authorization"), "Bearer y2_test");
					assert.equal(requests[index].headers.get("Idempotency-Key"), idempotencyKey);
					assert.deepEqual(await requests[index].json(), entry.body);
				}
			},
		);
	});

	it("rejects invalid public IDs, bounds, and ledger bodies before making API requests", async () => {
		let requests = 0;
		globalThis.fetch = async () => {
			requests++;
			return jsonResponse({ ok: true });
		};
		const entityId = `ent_${"a".repeat(24)}`;
		const subjectId = `sbj_${"a".repeat(24)}`;
		const cases = [
			{ name: "y2_get_profile", args: { profileId: "internal-profile-id" } },
			{ name: "y2_list_profiles", args: { limit: 51 } },
			{
				name: "y2_list_company_financial_observations_v2",
				args: { entityId, factType: "forecast" },
			},
			{
				name: "y2_list_company_financial_observations_v2",
				args: { entityId, metricKey: "INVALID METRIC" },
			},
			{ name: "y2_get_entity_fusion_v2", args: { entityId, adjacencyDays: 91 } },
			{ name: "y2_get_ledger_subject_v2", args: { subjectId, recordedAt: "yesterday" } },
			{ name: "y2_get_ledger_subject_stix_v2", args: { subjectId, history: "false" } },
			{ name: "y2_verify_ledger_v2", args: { afterSeq: -1 } },
			{ name: "y2_list_ledger_records_v2", args: { limit: 201 } },
			{ name: "y2_open_ledger_subject_v2", args: { body: { class: "country" } } },
			{
				name: "y2_open_ledger_subject_v2",
				args: { body: { class: "person", workspaceId: "other-workspace" } },
			},
			{
				name: "y2_append_ledger_record_v2",
				args: {
					body: {
						kind: "observation",
						observation: {
							method: "authenticated-access",
							sourceGrade: "primary",
							collector: "test",
						},
					},
				},
			},
			{
				name: "y2_append_ledger_record_v2",
				args: {
					body: {
						kind: "claim",
						claim: { predicate: "same-as", from: subjectId, to: subjectId, evidenceRefs: [] },
					},
				},
			},
		];
		await withClient({ Y2_API_KEY: "y2_test", Y2_MCP_ENABLE_WRITE_TOOLS: "1" }, async (client) => {
			for (const entry of cases) {
				const result = await client.callTool({ name: entry.name, arguments: entry.args });
				assert.equal(result.isError, true, entry.name);
			}
		});
		assert.equal(requests, 0);
	});
	it("preserves Markdown, NDJSON, and streaming tool-call responses", async () => {
		const requests: Request[] = [];
		const cases = [
			{ name: "y2_get_report", args: { reportId: "rpt-1", format: "markdown", include: "content,sources", view: "agent" }, contentType: "text/markdown", text: "# Report\n\nFindings" },
			{ name: "y2_list_reports", args: { cursor: "next-reports", format: "ndjson" }, contentType: "application/x-ndjson", text: '{"id":1}\n{"id":2}\n' },
			{ name: "y2_list_news", args: { cursor: "next-news", format: "ndjson" }, contentType: "application/x-ndjson", text: '{"headline":"First"}\n{"headline":"Second"}\n' },
			{ name: "y2_create_chat_completion", args: { body: { messages: [{ role: "user", content: "Find reports" }], stream: true } }, contentType: "text/event-stream", text: 'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_1","function":{"name":"find_reports"}}]}}]}\n\ndata: [DONE]\n\n' },
			{ name: "y2_list_news", args: { format: "ndjson" }, contentType: "application/x-ndjson", text: '{"headline":"Only one row"}\n' },
		] as const;
		await withClient({ Y2_API_KEY: "y2_test", Y2_MCP_ENABLE_AGENT: "1" }, async (client) => {
			for (const entry of cases) {
				globalThis.fetch = async (input, init) => {
					requests.push(new Request(input, init));
					return new Response(entry.text, { headers: { "content-type": entry.contentType } });
				};
				const result = await client.callTool({ name: entry.name, arguments: entry.args });
				assert.equal(result.isError, undefined, entry.name);
				assert.deepEqual(result.content, [{ type: "text", text: entry.text }], entry.name);
			}
		});
		assert.equal(new URL(requests[0].url).searchParams.get("include"), "content,sources");
		assert.equal(new URL(requests[0].url).searchParams.get("view"), "agent");
		assert.equal(new URL(requests[1].url).searchParams.get("cursor"), "next-reports");
		assert.equal(new URL(requests[2].url).searchParams.get("cursor"), "next-news");
		assert.equal(new URL(requests[3].url).pathname, "/api/v1/chat/completions");
		assert.deepEqual(await requests[3].json(), cases[3].args.body);
	});
});
