import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { correlateGraph, createGraphSnapshot, getGraph, getGraphPath, getGraphSnapshot, getGraphSnapshots, saveGraphLayout } from "../services/graphService";

export function useGraph() { return useQuery({ queryKey: ["graph"], queryFn: () => getGraph(), staleTime: 30_000 }); }
export function useCorrelateGraph() { const queryClient = useQueryClient(); return useMutation({ mutationFn: correlateGraph, onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ["graph"] }); } }); }
export function useSaveGraphLayout() { return useMutation({ mutationFn: saveGraphLayout }); }
export function useGraphPath(params: { fromEntityId: string; toEntityId: string; minimumConfidence: number; relationshipTypes: string[]; evidenceBackedOnly: boolean; maxHops: number }, enabled: boolean) {
  return useQuery({ queryKey: ["graph-path", params], queryFn: () => getGraphPath(params), enabled, staleTime: 30_000 });
}
export function useGraphSnapshots() { return useQuery({ queryKey: ["graph-snapshots"], queryFn: getGraphSnapshots }); }
export function useGraphSnapshot(id: string | undefined) { return useQuery({ queryKey: ["graph-snapshot", id], queryFn: () => getGraphSnapshot(id as string), enabled: Boolean(id) }); }
export function useCreateGraphSnapshot() {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: createGraphSnapshot, onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ["graph-snapshots"] }); } });
}
