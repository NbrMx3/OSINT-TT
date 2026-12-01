import { useCallback, useEffect, useMemo, useState } from "react";
import { Background, Controls, MiniMap, Position, ReactFlow, Handle, useEdgesState, useNodesState } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { AlertTriangle, Download, Filter, LoaderCircle, Network, Save, Search, Sparkles, X, Waypoints, Camera, RotateCcw } from "lucide-react";
import { useCorrelateGraph, useCreateGraphSnapshot, useGraph, useGraphPath, useGraphSnapshot, useGraphSnapshots, useSaveGraphLayout } from "../hooks/useGraph";
import type { EntityResolutionCandidate, GraphEdge, GraphEntity, GraphNode, GraphRelationship, GraphResponse } from "../types/graph";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { getApiErrorMessage } from "../utils/errors";
import { formatDate } from "../utils/format";

const typeColors: Record<string, string> = { DOMAIN: "border-cyan-400/40 bg-cyan-400/10 text-cyan-200", IP: "border-blue-400/40 bg-blue-400/10 text-blue-200", EMAIL: "border-violet-400/40 bg-violet-400/10 text-violet-200", USERNAME: "border-amber-400/40 bg-amber-400/10 text-amber-200", WEBSITE: "border-emerald-400/40 bg-emerald-400/10 text-emerald-200", PUBLIC_PROFILE: "border-fuchsia-400/40 bg-fuchsia-400/10 text-fuchsia-200", THREAT_INDICATOR: "border-rose-400/40 bg-rose-400/10 text-rose-200", ASN: "border-slate-400/40 bg-slate-400/10 text-slate-200" };

function EntityNode({ data }: { data: { entity: GraphEntity } }) {
  const entity = data.entity;
  return <div className={`min-w-[155px] max-w-[210px] rounded-lg border px-3 py-2 shadow-lg shadow-black/20 ${typeColors[entity.type] ?? "border-white/20 bg-white/[0.05] text-slate-200"}`}><Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-cyan-300" /><p className="text-[9px] font-bold uppercase tracking-[0.16em] opacity-70">{entity.type.replace("_", " ")}</p><p className="mt-1 truncate font-mono text-[11px]">{entity.name ?? entity.value}</p><Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0 !bg-cyan-300" /></div>;
}

const nodeTypes = { entity: EntityNode };

function GraphAnalysisPage() {
  const graph = useGraph();
  const correlate = useCorrelateGraph();
  const saveLayout = useSaveGraphLayout();
  const createSnapshot = useCreateGraphSnapshot();
  const snapshots = useGraphSnapshots();
  const [nodes, setNodes, onNodesChange] = useNodesState<GraphNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<GraphEdge>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [snapshotId, setSnapshotId] = useState<string>();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("ALL");
  const [relationshipTypes, setRelationshipTypes] = useState<string[]>([]);
  const [minimumConfidence, setMinimumConfidence] = useState(0);
  const [evidenceBackedOnly, setEvidenceBackedOnly] = useState(false);
  const [confidenceOverlay, setConfidenceOverlay] = useState(true);
  const [fromEntityId, setFromEntityId] = useState("");
  const [toEntityId, setToEntityId] = useState("");
  const [maxHops, setMaxHops] = useState(6);
  const [pathRequested, setPathRequested] = useState(false);
  const [snapshotName, setSnapshotName] = useState("");
  const [error, setError] = useState("");
  const snapshotQuery = useGraphSnapshot(snapshotId);
  const activeGraph: GraphResponse | undefined = snapshotId ? snapshotQuery.data?.snapshot : graph.data;
  const path = useGraphPath({ fromEntityId, toEntityId, minimumConfidence: minimumConfidence / 100, relationshipTypes, evidenceBackedOnly, maxHops }, pathRequested && Boolean(fromEntityId && toEntityId));
  const selected = activeGraph?.entities.find((entity) => entity.id === selectedId);

  useEffect(() => {
    if (!activeGraph) return;
    const previousPositions = new Map(nodes.map((node) => [node.id, node.position]));
    const nextNodes: GraphNode[] = activeGraph.entities.map((entity, index) => ({ id: entity.id, type: "entity", position: previousPositions.get(entity.id) ?? { x: (index % 5) * 230, y: Math.floor(index / 5) * 130 }, data: { entity } }));
    const nextEdges: GraphEdge[] = activeGraph.relationships.map((relationship) => ({ id: relationship.id, source: relationship.fromEntityId, target: relationship.toEntityId, label: `${relationship.type} · ${Math.round((relationship.confidence ?? 0) * 100)}%`, data: { relationship }, labelStyle: { fill: "#94a3b8", fontSize: 9 } }));
    setNodes(nextNodes);
    setEdges(nextEdges);
  // Keep the user's node layout when a snapshot or refreshed graph updates its entities.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGraph, setEdges, setNodes]);

  const visibleNodeIds = useMemo(() => new Set((activeGraph?.entities ?? []).filter((entity) => (filter === "ALL" || entity.type === filter) && (!query || `${entity.type} ${entity.value} ${entity.name ?? ""}`.toLowerCase().includes(query.toLowerCase()))).map((entity) => entity.id)), [filter, activeGraph?.entities, query]);
  const matchingRelationshipIds = useMemo(() => new Set((activeGraph?.relationships ?? []).filter((relationship) =>
    (!relationshipTypes.length || relationshipTypes.includes(relationship.type)) &&
    (relationship.confidence ?? 0) >= minimumConfidence / 100 &&
    (!evidenceBackedOnly || relationship.evidence.length > 0),
  ).map((relationship) => relationship.id)), [activeGraph?.relationships, evidenceBackedOnly, minimumConfidence, relationshipTypes]);
  const pathRelationshipIds = new Set((path.data?.relationships ?? []).map((relationship) => relationship.id));
  const pathEntityIds = new Set((path.data?.entities ?? []).map((entity) => entity.id));
  const displayNodes = nodes.map((node) => ({ ...node, hidden: !visibleNodeIds.has(node.id), style: pathRequested && path.data?.found ? { opacity: pathEntityIds.has(node.id) ? 1 : 0.2, outline: pathEntityIds.has(node.id) ? "2px solid #22d3ee" : undefined } : undefined }));
  const displayEdges = edges.map((edge) => {
    const relationship = edge.data?.relationship;
    if (!relationship) return { ...edge, hidden: true };
    const confidence = relationship.confidence ?? 0;
    const color = confidence >= 0.8 ? "#22d3ee" : confidence >= 0.5 ? "#fbbf24" : "#fb7185";
    const highlighted = pathRelationshipIds.has(edge.id);
    return {
      ...edge,
      hidden: !visibleNodeIds.has(edge.source) || !visibleNodeIds.has(edge.target) || !matchingRelationshipIds.has(edge.id),
      animated: highlighted,
      style: { stroke: confidenceOverlay ? color : "#64748b", strokeWidth: highlighted ? 4 : confidenceOverlay ? 1.5 + confidence * 2.5 : 1.5, opacity: pathRequested && path.data?.found && !highlighted ? 0.12 : confidenceOverlay ? 0.35 + confidence * 0.65 : 0.8 },
      labelStyle: { fill: "#cbd5e1", fontSize: 9 },
    };
  });

  const runCorrelation = async () => { setError(""); try { await correlate.mutateAsync(undefined); } catch (reason) { setError(getApiErrorMessage(reason, "Correlation failed.")); } };
  const save = async () => { setError(""); try { await saveLayout.mutateAsync({ name: `Graph layout ${new Date().toLocaleString()}`, nodes, edges }); } catch (reason) { setError(getApiErrorMessage(reason, "Unable to save graph layout.")); } };
  const saveSnapshot = async () => { setError(""); try { await createSnapshot.mutateAsync({ name: snapshotName.trim() || `Graph snapshot ${new Date().toLocaleString()}` }); setSnapshotName(""); } catch (reason) { setError(getApiErrorMessage(reason, "Unable to create graph snapshot.")); } };
  const exportGraph = useCallback(() => { if (!activeGraph) return; const blob = new Blob([JSON.stringify(activeGraph, null, 2)], { type: "application/json" }); const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = "osint-x-graph.json"; link.click(); URL.revokeObjectURL(link.href); }, [activeGraph]);

  return <div className="mx-auto max-w-[1550px] space-y-5">
    <section className="flex flex-col justify-between gap-4 border-b border-white/[0.07] pb-5 lg:flex-row lg:items-end"><div><p className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.22em] text-cyan-300"><Network size={14} /> Analysis / Graph</p><h2 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Intelligence graph</h2><p className="mt-2 max-w-3xl text-xs leading-5 text-slate-500">Explore attributed relationships across collected intelligence. Confidence reflects source reliability, evidence quality, corroboration, and freshness; shared identifiers never establish common ownership.</p></div><div className="flex flex-wrap gap-2"><Button variant="secondary" onClick={runCorrelation} disabled={correlate.isPending}><Sparkles size={14} />{correlate.isPending ? "Correlating..." : "Run correlation"}</Button><Button variant="outline" onClick={save} disabled={saveLayout.isPending}><Save size={14} />Save layout</Button><Button variant="outline" onClick={exportGraph} disabled={!activeGraph}><Download size={14} />Export JSON</Button></div></section>
    {(error || path.isError || snapshotQuery.isError) && <div className="flex items-center gap-2 rounded-md border border-rose-400/20 bg-rose-400/[0.08] px-4 py-3 text-xs text-rose-200"><AlertTriangle size={15} />{error || (path.isError ? getApiErrorMessage(path.error, "Unable to find a graph path.") : getApiErrorMessage(snapshotQuery.error, "Unable to load graph snapshot."))}<button className="ml-auto" onClick={() => setError("")}><X size={14} /></button></div>}
    <div className="grid gap-4 lg:grid-cols-1 xl:grid-cols-[1fr_310px]">
      <Card className="min-h-[520px] overflow-hidden sm:min-h-[620px] xl:min-h-[680px]">
        <CardHeader className="space-y-3 border-b border-white/[0.06] pb-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-center"><div className="relative flex-1"><Search className="absolute left-3 top-2.5 text-slate-600" size={14} /><Input className="pl-9" placeholder="Search entities..." value={query} onChange={(event) => setQuery(event.target.value)} /></div><div className="flex items-center gap-2"><Filter size={14} className="text-slate-500" /><select className="h-9 rounded-md border border-white/10 bg-[#0b121c] px-3 text-xs text-slate-300" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="ALL">All entity types</option>{["DOMAIN", "IP", "EMAIL", "USERNAME", "WEBSITE", "PUBLIC_PROFILE", "ASN", "THREAT_INDICATOR"].map((type) => <option key={type} value={type}>{type.replace("_", " ")}</option>)}</select></div></div>
          <div className="grid gap-3 md:grid-cols-[1fr_auto_auto] md:items-end">
            <label className="space-y-1 text-[10px] text-slate-500">Relationship types <select multiple size={2} className="block w-full rounded-md border border-white/10 bg-[#0b121c] px-2 py-1 text-[10px] text-slate-300" value={relationshipTypes} onChange={(event) => setRelationshipTypes(Array.from(event.currentTarget.selectedOptions, (option) => option.value))}>{Array.from(new Set((activeGraph?.relationships ?? []).map((relationship) => relationship.type))).sort().map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
            <label className="space-y-1 text-[10px] text-slate-500">Minimum confidence: {minimumConfidence}%<input aria-label="Minimum relationship confidence" className="block w-36 accent-cyan-400" type="range" min="0" max="100" step="5" value={minimumConfidence} onChange={(event) => setMinimumConfidence(Number(event.target.value))} /></label>
            <div className="space-y-2 pb-1 text-[10px] text-slate-400"><label className="flex items-center gap-2"><input type="checkbox" checked={evidenceBackedOnly} onChange={(event) => setEvidenceBackedOnly(event.target.checked)} />Evidence-backed only</label><label className="flex items-center gap-2"><input type="checkbox" checked={confidenceOverlay} onChange={(event) => setConfidenceOverlay(event.target.checked)} />Confidence overlay</label></div>
          </div>
          {confidenceOverlay && <p className="text-[9px] text-slate-600">Confidence: <span className="text-rose-300">low &lt;50%</span> · <span className="text-amber-300">moderate 50–79%</span> · <span className="text-cyan-300">high ≥80%</span></p>}
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_90px_auto_auto]">
            <select aria-label="Path start entity" className="h-9 min-w-0 rounded-md border border-white/10 bg-[#0b121c] px-2 text-[10px] text-slate-300" value={fromEntityId} onChange={(event) => setFromEntityId(event.target.value)}><option value="">Path start entity</option>{(activeGraph?.entities ?? []).map((entity) => <option key={entity.id} value={entity.id}>{entity.type}: {entity.name ?? entity.value}</option>)}</select>
            <select aria-label="Path destination entity" className="h-9 min-w-0 rounded-md border border-white/10 bg-[#0b121c] px-2 text-[10px] text-slate-300" value={toEntityId} onChange={(event) => setToEntityId(event.target.value)}><option value="">Path destination entity</option>{(activeGraph?.entities ?? []).map((entity) => <option key={entity.id} value={entity.id}>{entity.type}: {entity.name ?? entity.value}</option>)}</select>
            <label className="flex items-center gap-1 text-[10px] text-slate-500">Hops <input className="w-12 rounded border border-white/10 bg-[#0b121c] px-1 py-2 text-center text-slate-300" type="number" min="1" max="20" value={maxHops} onChange={(event) => setMaxHops(Math.min(20, Math.max(1, Number(event.target.value))))} /></label>
            <Button variant="secondary" onClick={() => { setError(""); setPathRequested(true); }} disabled={!fromEntityId || !toEntityId || path.isFetching || Boolean(snapshotId)}><Waypoints size={13} />{path.isFetching ? "Searching..." : "Find path"}</Button>
            <Button variant="outline" onClick={() => { setPathRequested(false); setFromEntityId(""); setToEntityId(""); }}><X size={13} />Clear</Button>
          </div>
          {snapshotId && <p className="text-[10px] text-slate-500">Path finding is available on the live graph; this snapshot remains an immutable record.</p>}
          {pathRequested && path.data && !snapshotId && <div className="rounded-md border border-cyan-400/15 bg-cyan-400/[0.04] p-2 text-[10px] text-slate-300">{path.data.found ? <><span className="text-cyan-300">Path found · {path.data.relationships.length} hop(s)</span><p className="mt-1">{path.data.entities.map((entity) => entity.name ?? entity.value).join(" → ")}</p></> : <span className="text-amber-200">No path found with the current filters and hop limit.</span>}</div>}
        </CardHeader>
        <div className="h-[430px] bg-[#070d15] sm:h-[520px] xl:h-[590px]"><ReactFlow nodes={displayNodes} edges={displayEdges} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onNodeClick={(_, node) => setSelectedId(node.id)} nodeTypes={nodeTypes} fitView proOptions={{ hideAttribution: true }}><Background color="#1e3a4a" gap={24} size={1} /><Controls /><MiniMap nodeColor={(node) => (node.data as { entity?: GraphEntity } | undefined)?.entity?.type === "THREAT_INDICATOR" ? "#fb7185" : "#22d3ee"} maskColor="rgba(3,8,15,0.75)" /></ReactFlow></div>
      </Card>
      <Card><CardHeader><CardTitle>Graph intelligence</CardTitle><CardDescription className="mt-2">{snapshotId ? "Viewing an immutable graph snapshot." : "Select a node to inspect attribution and supporting evidence."}</CardDescription></CardHeader><CardContent className="space-y-4">
        {(graph.isLoading || (snapshotId && snapshotQuery.isLoading)) ? <div className="flex items-center gap-2 text-xs text-slate-500"><LoaderCircle className="animate-spin" size={14} />Loading graph...</div> : <>
          <div className="grid grid-cols-2 gap-2"><Metric label="Entities" value={activeGraph?.entities.length ?? 0} /><Metric label="Relationships" value={activeGraph?.relationships.length ?? 0} /></div>
          {snapshotId && <Button variant="outline" className="w-full" onClick={() => setSnapshotId(undefined)}><RotateCcw size={13} />Return to live graph</Button>}
          {selected ? <EntityDetail entity={selected} relationships={(activeGraph?.relationships ?? []).filter((relationship) => relationship.fromEntityId === selected.id || relationship.toEntityId === selected.id)} /> : <p className="rounded-md border border-dashed border-white/10 p-4 text-[11px] leading-5 text-slate-500">No entity selected. Drag nodes to arrange the graph, zoom or pan to navigate, and use filters to focus the investigation.</p>}
          <ResolutionCandidates candidates={activeGraph?.resolutionCandidates ?? []} entities={activeGraph?.entities ?? []} onSelect={setSelectedId} />
          <div className="space-y-2 border-t border-white/[0.07] pt-4"><div><p className="flex items-center gap-2 text-[9px] font-bold uppercase tracking-[0.16em] text-slate-500"><Camera size={12} />Graph snapshots</p><p className="mt-1 text-[9px] text-slate-600">Capture the current investigation graph for later review.</p></div><Input aria-label="Snapshot name" placeholder="Snapshot name (optional)" value={snapshotName} onChange={(event) => setSnapshotName(event.target.value)} /><Button className="w-full" variant="outline" onClick={saveSnapshot} disabled={createSnapshot.isPending || !graph.data}><Save size={13} />{createSnapshot.isPending ? "Saving..." : "Create snapshot"}</Button>
            {snapshots.isLoading ? <p className="text-[10px] text-slate-600">Loading snapshots...</p> : snapshots.isError ? <p className="text-[10px] text-rose-300">{getApiErrorMessage(snapshots.error, "Unable to load graph snapshots.")}</p> : snapshots.data?.snapshots.length ? <div className="max-h-40 space-y-1 overflow-y-auto">{snapshots.data.snapshots.map((snapshot) => <button key={snapshot.id} className={`w-full rounded-md border px-2 py-2 text-left ${snapshotId === snapshot.id ? "border-cyan-400/30 bg-cyan-400/[0.06]" : "border-white/[0.06] bg-white/[0.02] hover:bg-white/[0.05]"}`} onClick={() => { setSnapshotId(snapshot.id); setSelectedId(undefined); setPathRequested(false); }}><span className="block truncate text-[10px] text-slate-300">{snapshot.name}</span><span className="mt-1 block text-[9px] text-slate-600">{formatDate(snapshot.capturedAt)} · {snapshot.entityCount} entities · {snapshot.relationshipCount} relationships</span></button>)}</div> : <p className="text-[10px] text-slate-600">No snapshots saved.</p>}
          </div>
        </>}
      </CardContent></Card>
    </div>
  </div>;
}

function EntityDetail({ entity, relationships }: { entity: GraphEntity; relationships: GraphRelationship[] }) {
  const resolution = entity.metadata?.resolution && typeof entity.metadata.resolution === "object" ? entity.metadata.resolution as Record<string, unknown> : null;
  const aliases = Array.isArray(entity.metadata?.aliases) ? entity.metadata.aliases.filter((alias): alias is string => typeof alias === "string") : [];
  return <div className="space-y-3 border-t border-white/[0.07] pt-4"><div><Badge className={typeColors[entity.type]}>{entity.type.replace("_", " ")}</Badge><p className="mt-2 break-all font-mono text-xs text-slate-200">{entity.value}</p></div>{resolution && <div className="rounded-md border border-cyan-400/15 bg-cyan-400/[0.04] p-3"><div className="flex justify-between gap-2 text-[10px]"><span className="text-slate-400">Resolution confidence</span><span className="text-cyan-300">{Math.round(Number(resolution.confidence ?? 0) * 100)}%</span></div><p className="mt-1 text-[9px] leading-4 text-slate-500">{String(resolution.rationale ?? "Exact normalized identifier.")}</p>{aliases.length > 0 && <p className="mt-2 break-words text-[9px] text-slate-400">Aliases: {aliases.join(", ")}</p>}</div>}<div><p className="text-[9px] font-bold uppercase tracking-[0.16em] text-slate-600">Related entities</p>{relationships.length ? <div className="mt-2 space-y-2">{relationships.map((relationship) => { const rationale = relationship.metadata?.rationale; return <div className="rounded-md border border-white/[0.06] bg-white/[0.02] p-2" key={relationship.id}><div className="flex justify-between gap-2 text-[10px] text-slate-300"><span>{relationship.type}</span><span className="text-cyan-300">{Math.round((relationship.confidence ?? 0) * 100)}%</span></div><p className="mt-1 text-[9px] text-slate-500">{relationship.fromEntityId === entity.id ? relationship.toEntity.value : relationship.fromEntity.value}</p><p className="mt-1 text-[9px] text-slate-600">{relationship.sourceReferences?.length ?? 0} source reference(s) · {relationship.evidence.length} evidence item(s)</p>{typeof rationale === "string" && <p className="mt-1 text-[9px] leading-4 text-slate-500">{rationale}</p>}</div>; })}</div> : <p className="mt-2 text-[10px] text-slate-500">No relationships recorded.</p>}</div><p className="text-[10px] leading-4 text-amber-200/70">A relationship is an investigative lead, not proof of shared identity or control.</p></div>;
}
function ResolutionCandidates({ candidates, entities, onSelect }: { candidates: EntityResolutionCandidate[]; entities: GraphEntity[]; onSelect: (id: string) => void }) {
  const labels = new Map(entities.map((entity) => [entity.id, entity.name ?? entity.value]));
  return <div className="border-t border-white/[0.07] pt-4"><p className="text-[9px] font-bold uppercase tracking-[0.16em] text-slate-600">Resolution candidates · {candidates.length}</p><p className="mt-1 text-[9px] leading-4 text-slate-500">Scores are rule-based match confidence, not probabilities. Exact normalized duplicates are deterministic; alias matches require analyst review and are never merged automatically.</p>{candidates.length ? <div className="mt-2 max-h-56 space-y-2 overflow-y-auto">{candidates.slice(0, 20).map((candidate) => <div key={`${candidate.method}:${candidate.entityIds.join(":")}`} className="rounded-md border border-white/[0.06] bg-white/[0.02] p-2"><div className="flex items-start justify-between gap-2"><button className="text-left text-[10px] text-slate-300 hover:text-cyan-200" onClick={() => onSelect(candidate.entityIds[0])}>{candidate.entityIds.map((id) => labels.get(id) ?? id).join(" · ")}</button><span className="shrink-0 text-[9px] text-cyan-300">{Math.round(candidate.confidence * 100)}%</span></div><p className="mt-1 text-[9px] leading-4 text-slate-600">{candidate.rationale}</p></div>)}</div> : <p className="mt-2 text-[10px] text-slate-500">No duplicate or shared-alias candidates.</p>}</div>;
}
function Metric({ label, value }: { label: string; value: number }) { return <div className="rounded-md border border-white/[0.06] bg-white/[0.02] p-2"><p className="text-[9px] uppercase tracking-[0.14em] text-slate-600">{label}</p><p className="mt-1 text-lg font-semibold text-slate-200">{value}</p></div>; }

export default GraphAnalysisPage;
