import { z } from "zod";
import type { ApiToolDefinition } from "./api-definition.js";
import { additiveExternalToolAnnotations, destructiveExternalToolAnnotations, readOnlyExternalToolAnnotations } from "./metadata.js";

// Typed tools for the Project chart REST routes. Paths, parameters, scopes and
// enums are checked against the published OpenAPI by scripts/check-openapi.ts.
const publicId = (prefix: string, about: string) =>
	z.string().regex(new RegExp(`^${prefix}_[a-f0-9]{24}$`)).describe(about);
const projectId = publicId("prj", "Public prj_ ID from y2_list_projects.");
const chartId = publicId("pch", "Public pch_ chart ID from y2_list_project_charts.");
const versionId = publicId("pcv", "Public pcv_ version ID from y2_list_project_chart_versions.");
const entityId = publicId("ent", "Public ent_ entity ID from y2_find_project_chart_entities.");
const itemId = z.string().uuid().describe("Document-local item ID from the chart document.");
const hex = z.string().regex(/^[0-9a-f]{64}$/);
const title = z.string().min(1).max(200);
const row = z.record(z.string(), z.unknown());
const ifMatch = z.string().min(1).max(40).describe(
	'The chart ETag from your last read: "r" plus its revision in quotes, such as "r7". A bare revision such as 7 also works. A stale value fails with 412 and the current ETag; read again and reconcile.',
);
const idempotencyKey = z.string().min(8).max(200).regex(/^[A-Za-z0-9._:-]+$/).optional().describe(
	"Optional retry key. Reuse it with the identical request after a lost response to get the original result for 24 hours.",
);
const arrange = z.strictObject({
	op: z.literal("arrange"),
	by: z.enum(["type"]).describe("type: columns of investors, companies, people, places, then everything else."),
}).describe("Lay out the visible, unpinned objects as the document stands at this point in the batch. Pinned and hidden objects stay put.");
const operation = z.union([arrange, row.refine((op) => op.op !== "arrange", {message: "arrange takes only by:'type'."})]);
const operations = z.array(operation).min(1).max(100).describe(
	"Each operation is {op:'page',value:{title,header}}, {op:'remove',group,id}, {op:'order',group,ids}, {op:'arrange',by:'type'}, or {op:group,create:boolean,item:completeRecord}. Groups are nodes, links, types, predicates, lines and sources. Read the current document first. New items require fresh UUIDs. Pin objects that must keep their place before arranging. Use y2_get_openapi_operation with operationId updateProjectChart for complete item schemas. Read y2://charts/authoring for examples.",
);
const outline = z.object({
	header: row.optional(),
	types: z.array(z.object({name: title, color: z.string(), symbol: z.enum(["person","team","building","agency","fund","heart","document","circle","diamond"]), kind: z.string().optional()})).optional(),
	sources: z.array(z.object({key:z.string().min(1).max(128),label:title,url:z.string().optional()})).optional(),
	nodes: z.array(z.object({key:z.string().min(1).max(128),name:title,type:title.optional(),lines:z.string().optional(),focus:z.boolean().optional(),center:z.object({x:z.number(),y:z.number()}).optional(),citations:z.array(z.string()).optional()})),
	links: z.array(z.object({from:z.string(),to:z.string(),caption:title,relationship:title.optional(),reported:z.boolean().optional(),direction:z.enum(["forward","none","both"]).optional(),citations:z.array(z.string()).optional()})).optional(),
}).optional().describe("Local keys must be unique. Type references are names. Endpoints and citations use node and source keys. Sheet is 1408 by 996, with drawing area y 65 to 898.");
const origin = z.discriminatedUnion("kind", [
	z.object({kind:z.literal("report"),reportId:publicId("rpt","Report linked to the Project."),keys:z.array(z.string().min(1).max(120)).min(1).max(50).optional()}),
	z.object({kind:z.literal("incident"),incidentId:publicId("inc","Incident ID."),observationIds:z.array(publicId("obs","Observation ID.")).min(1).max(25).optional()}),
	z.object({kind:z.literal("ledger"),subjectId:z.string().min(1).max(200).describe("Ledger subject ID."),claimKeys:z.array(z.string().min(1).max(400)).min(1).max(50).optional()}),
]).describe("Where candidates come from. Reports need reports:read, incidents intel:explorer and ledger subjects ledger:read.");
const cursor = z.string().regex(/^\d{1,4}$/).nullable().optional().describe("nextCursor from the previous preview page.");
const entityKinds = ["person","organization","country","region","vessel","aircraft","facility","asset","indicator","cve","malware_family","threat_actor","vendor","software","ai_model","api_service","protocol"] as const;
const selector = z.string().regex(/^(current|pcv_[a-f0-9]{24})$/).describe("current or a pcv_ version ID.");

type Base = "projects" | "project-charts" | "project-chart-versions";
const bases: Record<Base, ["projectId" | "chartId" | "versionId", string]> = {
	"projects": ["projectId", "/projects/{projectId}"],
	"project-charts": ["chartId", "/project-charts/{chartId}"],
	"project-chart-versions": ["versionId", "/project-chart-versions/{versionId}"],
};
const ids = { projectId, chartId, versionId };
type Spec = {
	name: string;
	title: string;
	description: string;
	method: ApiToolDefinition["method"];
	base: Base;
	suffix?: string;
	scopes: string[];
	query?: z.ZodRawShape;
	body?: z.ZodRawShape;
	ifMatch?: "required" | "optional";
	idempotent?: boolean;
	kind: "read" | "add" | "change";
};
function tool(spec: Spec): ApiToolDefinition {
	const [param, path] = bases[spec.base];
	const write = spec.kind !== "read";
	const chunked = spec.method !== "DELETE";
	return {
		name: spec.name,
		title: spec.title,
		description: spec.description + " Requires " + spec.scopes.join(" and ") + (write ? " and Y2_MCP_ENABLE_WRITE_TOOLS=1." : ".") +
			(chunked ? " Large results return JSON text chunks. Repeat with snapshot and nextOffset as offset. Concatenate chunks before parsing. Restart if the response changes." : ""),
		method: spec.method,
		path: path + (spec.suffix ?? ""),
		scopes: spec.scopes,
		inputSchema: {
			[param]: ids[param],
			...spec.query,
			...(spec.ifMatch ? {ifMatch: spec.ifMatch === "required" ? ifMatch : ifMatch.optional()} : {}),
			...(spec.idempotent ? {idempotencyKey} : {}),
			...(spec.body ? {body: z.strictObject(spec.body)} : {}),
			...(chunked ? {offset: z.number().int().nonnegative().default(0).optional(), snapshot: z.string().optional()} : {}),
		},
		pathParams: [param],
		queryParams: Object.keys(spec.query ?? {}),
		headerParams: [...(spec.ifMatch ? ["ifMatch:If-Match"] : []), ...(spec.idempotent ? ["idempotencyKey:Idempotency-Key"] : [])],
		...(spec.body ? {bodyParam: "body"} : {}),
		annotations: spec.kind === "read" ? readOnlyExternalToolAnnotations : spec.kind === "add" ? additiveExternalToolAnnotations : destructiveExternalToolAnnotations,
	};
}

const read = ["projects:read"];
const write = ["projects:write"];
const intelRead = ["projects:read", "intel:explorer"];
const intelWrite = ["projects:write", "intel:explorer"];

export const chartReadTools = [
	tool({name:"y2_list_project_charts",title:"List Project charts",description:"List your private investigation charts in a Project, the default chart and which chart features are enabled.",method:"GET",base:"projects",suffix:"/charts",scopes:read,kind:"read"}),
	tool({name:"y2_get_project_chart",title:"Get Project chart",description:"Read the complete chart document, custom vocabulary, revision and recent activity. Use the revision for ifMatch on writes.",method:"GET",base:"project-charts",scopes:read,kind:"read"}),
	tool({name:"y2_preview_project_chart",title:"Preview Project chart",description:"Render the saved page as SVG with layout issues, plus layout lint naming overlapping, off-page and colliding objects by item ID. Resolve issues before exporting PDF or PNG. Pass ifMatch to preview the exact revision you will export.",method:"GET",base:"project-charts",suffix:"/preview",scopes:write,ifMatch:"optional",kind:"read"}),
	tool({name:"y2_export_project_chart",title:"Export Project chart",description:"Download the saved page. SVG returns text; PDF and PNG return an embedded MCP file. Pass ifMatch to export the revision you previewed.",method:"GET",base:"project-charts",suffix:"/export",scopes:write,query:{format:z.enum(["svg","pdf","png"]).optional().describe("File format; PDF when omitted.")},ifMatch:"optional",kind:"read"}),
	tool({name:"y2_find_project_chart_entities",title:"Find Y2 entities for a chart node",description:"Find up to 10 Y2 entities that may match a saved node. Nothing is linked.",method:"GET",base:"project-charts",suffix:"/candidates",scopes:intelRead,query:{nodeId:itemId,q:z.string().min(2).max(160).describe("Search text."),kind:z.enum(entityKinds).optional()},kind:"read"}),
	tool({name:"y2_get_project_chart_node_context",title:"Get chart node context",description:"Inspect a node's linked Y2 entities, neighbors and public reporting, or preview a candidate with entityId.",method:"GET",base:"project-charts",suffix:"/context",scopes:intelRead,query:{nodeId:itemId,entityId:entityId.optional()},kind:"read"}),
	tool({name:"y2_preview_project_chart_import",title:"Preview chart import",description:"Read up to 50 reviewable candidates from a report, incident or ledger subject, with quality, permitted uses and conflicts. Nothing changes.",method:"POST",base:"project-charts",suffix:"/import-previews",scopes:read,ifMatch:"optional",body:{origin,cursor},kind:"read"}),
	tool({name:"y2_list_project_chart_import_decisions",title:"List chart import decisions",description:"List dismissed, ignored and removed candidates. Follow meta.nextCursor.",method:"GET",base:"project-charts",suffix:"/import-decisions",scopes:read,query:{cursor:z.string().max(400).optional()},kind:"read"}),
	tool({name:"y2_list_project_chart_versions",title:"List chart versions",description:"List saved versions, newest first, with their state and retention.",method:"GET",base:"project-charts",suffix:"/versions",scopes:read,kind:"read"}),
	tool({name:"y2_get_project_chart_version_impact",title:"Check chart version impact",description:"Name the saved versions that removing items or clearing private notes would invalidate. Nothing changes.",method:"POST",base:"project-charts",suffix:"/versions/impact",scopes:read,body:{itemIds:z.array(itemId).max(1200),notes:z.array(z.union([itemId,z.literal("page")])).max(760).optional()},kind:"read"}),
	tool({name:"y2_compare_project_chart_versions",title:"Compare chart versions",description:"Compare two versions, or a version and current. From current to a version, the result previews the restore and carries the digest it needs.",method:"GET",base:"project-charts",suffix:"/comparison",scopes:read,query:{from:selector,to:selector},kind:"read"}),
];
export const chartWriteTools = [
	tool({name:"y2_create_project_chart",title:"Create Project chart",description:"Create a blank or fully composed private link analysis from an outline.",method:"POST",base:"projects",suffix:"/charts",scopes:write,idempotent:true,body:{title,locale:z.enum(["en","es"]).optional(),outline},kind:"add"}),
	tool({name:"y2_set_default_project_chart",title:"Set default Project chart",description:"Choose the chart that opens first for you in a Project, or pass chartId null to clear it.",method:"PUT",base:"projects",suffix:"/charts/default",scopes:write,body:{chartId:chartId.nullable()},kind:"change"}),
	tool({name:"y2_update_project_chart",title:"Edit Project chart",description:"Edit, move, hide, cite, reorder, arrange or delete objects atomically at the revision named by ifMatch. {op:'arrange',by:'type'} lays out the unpinned objects by type. The result reports layout lint for the saved chart. Include reviewed link IDs only when the analyst deliberately confirmed them.",method:"PATCH",base:"project-charts",scopes:write,ifMatch:"required",idempotent:true,body:{operations,reviewed:z.array(itemId).max(500).optional()},kind:"change"}),
	tool({name:"y2_copy_project_chart",title:"Copy Project chart",description:"Copy the chart with fresh item IDs and no live Y2 links, optionally editing the copy.",method:"POST",base:"project-charts",suffix:"/copies",scopes:write,ifMatch:"optional",idempotent:true,body:{title,operations:operations.optional()},kind:"add"}),
	tool({name:"y2_delete_project_chart",title:"Delete Project chart",description:"Delete a chart and its versions permanently at the revision named by ifMatch. Confirm the title with the analyst first.",method:"DELETE",base:"project-charts",scopes:write,ifMatch:"required",kind:"change"}),
	tool({name:"y2_link_project_chart_entity",title:"Link chart node to Y2",description:"Attach a reviewed Y2 entity as the node's identity or as background context, with the candidate version you reviewed. Authored content is preserved.",method:"POST",base:"project-charts",suffix:"/references",scopes:intelWrite,ifMatch:"required",idempotent:true,body:{nodeId:itemId,entityId,role:z.enum(["identity","background"]),version:z.number()},kind:"change"}),
	tool({name:"y2_unlink_project_chart_entity",title:"Unlink chart node from Y2",description:"Remove one entity reference from a node. Values already copied stay.",method:"DELETE",base:"project-charts",suffix:"/references",scopes:intelWrite,query:{nodeId:itemId,entityId},ifMatch:"required",kind:"change"}),
	tool({name:"y2_import_project_chart_candidates",title:"Import chart candidates",description:"Accept, map, rename, dismiss or ignore candidates from a previewed page. Pass the preview's version and digest.",method:"POST",base:"project-charts",suffix:"/imports",scopes:write,ifMatch:"required",idempotent:true,body:{
		origin,cursor,version:z.string().min(1).max(200),digest:hex,
		selected:z.array(hex).max(50).optional(),
		mappings:z.array(z.object({key:hex,targetId:itemId})).max(50).optional(),
		overrides:z.array(z.object({key:hex,name:z.string().min(1).max(160).optional(),typeId:itemId.optional()})).max(50).optional(),
		decisions:z.array(z.object({key:hex,disposition:z.enum(["dismissed","ignored"]),scope:z.enum(["chart","endpoints"]).optional()})).max(50).optional(),
	},kind:"change"}),
	tool({name:"y2_clear_project_chart_import_decision",title:"Clear chart import decision",description:"Forget a dismissal, ignore or removal so the candidate can be reviewed again.",method:"DELETE",base:"project-charts",suffix:"/import-decisions",scopes:write,query:{key:hex,versionSelector:z.string().min(1).max(200).optional()},ifMatch:"required",kind:"change"}),
	tool({name:"y2_create_project_chart_version",title:"Save chart version",description:"Save the revision named by ifMatch as a named version. At ten versions pass replace.",method:"POST",base:"project-charts",suffix:"/versions",scopes:write,ifMatch:"required",idempotent:true,body:{name:z.string().min(1).max(80),replace:versionId.optional()},kind:"add"}),
	tool({name:"y2_delete_project_chart_version",title:"Delete chart version",description:"Delete one saved version. The chart does not change.",method:"DELETE",base:"project-chart-versions",scopes:write,kind:"change"}),
	tool({name:"y2_restore_project_chart_version",title:"Restore chart version",description:"Save a version as the chart's next revision. ifMatch names the chart revision you compared; pass the comparison digest.",method:"POST",base:"project-chart-versions",suffix:"/restorations",scopes:write,ifMatch:"required",idempotent:true,body:{digest:hex},kind:"change"}),
];
export const chartToolNames = new Set([...chartReadTools, ...chartWriteTools].map((entry) => entry.name));

type Layout = {overlaps?: unknown; offPage?: unknown; labelCollisions?: unknown; underLabels?: unknown};
const count = (list: unknown, one: string, many: string) => {
	const n = Array.isArray(list) ? list.length : 0;
	return `${n} ${n === 1 ? one : many}`;
};
/** Reads meta.layout from a chart update or preview response as a short note. */
export function chartLayoutNote(text: string): string | undefined {
	let layout: Layout | undefined;
	try {
		layout = (JSON.parse(text) as {meta?: {layout?: Layout}}).meta?.layout;
	} catch {
		return undefined;
	}
	if (!layout || typeof layout !== "object") return undefined;
	const {overlaps, offPage, labelCollisions, underLabels} = layout;
	if (![overlaps, offPage, labelCollisions, underLabels].some((list) => Array.isArray(list) && list.length))
		return "Layout lint: clear. No overlapping nodes, nothing off the page and no caption collisions.";
	const counts = [
		count(overlaps, "overlapping node pair", "overlapping node pairs"),
		count(offPage, "object off the page", "objects off the page"),
		count(labelCollisions, "caption collision", "caption collisions"),
	];
	if (Array.isArray(underLabels))
		counts.push(count(underLabels, "line under a label", "lines under labels"));
	return "Layout lint: " + counts.join(", ") + ". Each list names at most 100 item IDs. Move or pin nodes, or send {op:'arrange',by:'type'}.\n" +
		JSON.stringify({overlaps, offPage, labelCollisions, underLabels});
}

/** Accepts a bare revision such as 7 or r7 as the strong ETag "r7". */
export function chartIfMatch(value: unknown) {
	if (typeof value !== "string") return value;
	const revision = /^r?([1-9]\d{0,9})$/.exec(value.trim())?.[1];
	return revision ? `"r${revision}"` : value;
}
