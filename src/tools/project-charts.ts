import { z } from "zod";
import type { ApiToolDefinition } from "./api-definition.js";
import { additiveExternalToolAnnotations, destructiveExternalToolAnnotations, readOnlyExternalToolAnnotations } from "./metadata.js";

const id = z.string().min(1).max(128);
const project = { projectId: id.describe("Public prj_ ID from y2_list_projects.") };
const target = { ...project, chartId: id };
const revision = { ...target, expectedRevision: z.number().int().positive() };
const node = { ...revision, nodeId: id };
const request = {
	requestId: id.describe("New UUID per action. Reuse the identical request for retries."),
	sentAt: z.number().int().positive().describe("Unix milliseconds at the time of the original request."),
};
const write = { ...revision, ...request };
const title = z.string().min(1).max(200);
const row = z.record(z.string(), z.unknown());
const operations = z.array(row).min(1).max(100).describe(
	"Each operation is {op:'page',value:{title,header}}, {op:'remove',group,id}, {op:'order',group,ids}, or {op:group,create:boolean,item:completeRecord}. Groups are nodes, links, types, predicates, lines and sources. Read the current document first. New items require fresh UUIDs. Use y2_get_openapi_operation with operationId applyProjectChart for complete item schemas. Read y2://charts/authoring for examples.",
);
const outline = z.object({
	header: row.optional(),
	types: z.array(z.object({name: title, color: z.string(), symbol: z.enum(["person","team","building","agency","fund","heart","document","circle","diamond"]), kind: z.string().optional()})).optional(),
	sources: z.array(z.object({key:id,label:title,url:z.string().optional()})).optional(),
	nodes: z.array(z.object({key:id,name:title,type:title.optional(),lines:z.string().optional(),focus:z.boolean().optional(),center:z.object({x:z.number(),y:z.number()}).optional(),citations:z.array(id).optional()})),
	links: z.array(z.object({from:id,to:id,caption:title,relationship:title.optional(),reported:z.boolean().optional(),direction:z.enum(["forward","none","both"]).optional(),citations:z.array(id).optional()})).optional(),
}).optional().describe("Local keys must be unique. Type references are names. Endpoints and citations use node and source keys. Sheet is 1408 by 996, with drawing area y 65 to 898.");

function chart(action: string, fields: z.ZodRawShape, description: string, access: "read" | "write", intel = false): ApiToolDefinition {
	const scopes = ["projects:" + access, ...(intel ? ["intel:explorer"] : [])];
	const read = access === "read";
	const paged = read || action === "export";
	return {
		name: "y2_" + action + "_project_chart",
		title: action.charAt(0).toUpperCase() + action.slice(1) + " Project chart",
		description: description + " Requires " + scopes.join(" and ") + (read ? "." : " and Y2_MCP_ENABLE_WRITE_TOOLS=1.") +
			(paged ? " Large results return JSON text chunks. Repeat with snapshot and nextOffset as offset. Concatenate chunks before parsing. Restart if the response changes." : ""),
		method: "POST", path: "/project-charts/" + action, scopes,
		inputSchema: {body: z.strictObject(fields), ...(paged ? {offset: z.number().int().nonnegative().default(0).optional(), snapshot:z.string().optional()} : {})},
		bodyParam: "body",
		annotations: read || action === "export" ? readOnlyExternalToolAnnotations :
			["create", "duplicate"].includes(action) ? additiveExternalToolAnnotations : destructiveExternalToolAnnotations,
	};
}

export const chartReadTools = [
	chart("list", project, "List your private investigation charts and default.", "read"),
	chart("get", target, "Read the complete chart, custom vocabulary, revision and recent activity.", "read"),
	chart("find", {...node, query: z.string().min(2), kind: z.string().optional()}, "Find Y2 candidates for a saved node. No identity changes.", "read", true),
	chart("context", {...node, entityId: id.optional()}, "Inspect linked intelligence or preview a candidate, neighbors and public sources.", "read", true),
];
export const chartWriteTools = [
	chart("create", {...project, ...request, title, locale: z.enum(["en","es"]).optional(), outline}, "Create a blank or fully composed private link analysis.", "write"),
	chart("apply", {...write, operations, reviewed: z.array(id).optional()}, "Edit, move, hide, cite, reorder or delete individual objects atomically. Include reviewed IDs only for supported links deliberately confirmed by the analyst.", "write"),
	chart("default", {...write, previous: id.nullable(), selected:z.boolean()}, "Set or clear the personal default. Supply the known previous default ID or null.", "write"),
	chart("duplicate", {...write, title, operations: operations.optional()}, "Copy the local chart with fresh IDs and no live Y2 links.", "write"),
	chart("match", {...write,nodeId:id,entityId:id,action:z.enum(["identity","background","disconnect"]),version:z.number().optional()}, "Connect Y2 as an identity or background with the candidate version, or disconnect. Preserves authored content.", "write", true),
	chart("export", {...revision,format:z.enum(["svg","pdf","png"]).optional()}, "Export the specified saved revision. SVG returns text with layout issues. PDF and PNG return an embedded MCP file.", "write"),
	chart("delete", {...write,title}, "Delete a chart permanently. Supply the exact saved title.", "write"),
];
