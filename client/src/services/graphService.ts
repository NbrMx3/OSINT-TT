import { api } from "./api";
import type { GraphPathResponse, GraphResponse, GraphSnapshot, GraphSnapshotSummary } from "../types/graph";

export async function getGraph(params?: { investigationId?: string; type?: string }) { const response = await api.get<GraphResponse>("/graph", { params }); return response.data; }
export async function correlateGraph(investigationId?: string) { const response = await api.post<{ graph: GraphResponse; entities: number; relationships: number }>("/graph/correlate", { investigationId }); return response.data; }
export async function saveGraphLayout(payload: { name: string; investigationId?: string; nodes: unknown[]; edges: unknown[] }) { const response = await api.post("/graph/layouts", payload); return response.data; }
export async function getGraphPath(params: { fromEntityId: string; toEntityId: string; minimumConfidence: number; relationshipTypes?: string[]; evidenceBackedOnly: boolean; maxHops: number }) { const response = await api.get<GraphPathResponse>("/graph/path", { params, paramsSerializer: { indexes: null } }); return response.data; }
export async function getGraphSnapshots(): Promise<{ snapshots: GraphSnapshotSummary[] }> { const response = await api.get<{ snapshots: GraphSnapshotSummary[] }>("/graph/snapshots"); return response.data; }
export async function getGraphSnapshot(id: string): Promise<{ snapshot: GraphSnapshot }> { const response = await api.get<{ snapshot: GraphSnapshot }>(`/graph/snapshots/${id}`); return response.data; }
export async function createGraphSnapshot(payload: { name: string }): Promise<{ snapshot: GraphSnapshotSummary }> { const response = await api.post<{ snapshot: GraphSnapshotSummary }>("/graph/snapshots", payload); return response.data; }
