export interface PathEdge {
  id: string;
  fromEntityId: string;
  toEntityId: string;
  type: string;
  confidence: number | null;
  evidence: unknown[];
}

export interface PathFilters {
  minimumConfidence: number;
  relationshipTypes?: Set<string>;
  evidenceBackedOnly?: boolean;
  maxHops?: number;
}

export function findShortestPath<T extends PathEdge>(
  edges: T[],
  startId: string,
  endId: string,
  filters: PathFilters = { minimumConfidence: 0 },
): T[] | null {
  if (startId === endId) return [];
  const adjacency = new Map<string, T[]>();
  for (const edge of edges) {
    if ((edge.confidence ?? 0) < filters.minimumConfidence) continue;
    if (filters.relationshipTypes?.size && !filters.relationshipTypes.has(edge.type)) continue;
    if (filters.evidenceBackedOnly && edge.evidence.length === 0) continue;
    addEdge(adjacency, edge.fromEntityId, edge);
    addEdge(adjacency, edge.toEntityId, edge);
  }

  const queue = [startId];
  const visited = new Set([startId]);
  const depths = new Map([[startId, 0]]);
  const cameFrom = new Map<string, { previousId: string; edge: T }>();
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const currentId = queue[cursor];
    if ((depths.get(currentId) ?? 0) >= (filters.maxHops ?? Number.POSITIVE_INFINITY)) continue;
    for (const edge of adjacency.get(currentId) ?? []) {
      const nextId = edge.fromEntityId === currentId ? edge.toEntityId : edge.fromEntityId;
      if (visited.has(nextId)) continue;
      visited.add(nextId);
      depths.set(nextId, (depths.get(currentId) ?? 0) + 1);
      cameFrom.set(nextId, { previousId: currentId, edge });
      if (nextId === endId) return reconstructPath(cameFrom, startId, endId);
      queue.push(nextId);
    }
  }
  return null;
}

function addEdge<T extends PathEdge>(adjacency: Map<string, T[]>, entityId: string, edge: T) {
  const edges = adjacency.get(entityId);
  if (edges) edges.push(edge);
  else adjacency.set(entityId, [edge]);
}

function reconstructPath<T extends PathEdge>(cameFrom: Map<string, { previousId: string; edge: T }>, startId: string, endId: string): T[] {
  const path: T[] = [];
  let currentId = endId;
  while (currentId !== startId) {
    const step = cameFrom.get(currentId);
    if (!step) return [];
    path.unshift(step.edge);
    currentId = step.previousId;
  }
  return path;
}
