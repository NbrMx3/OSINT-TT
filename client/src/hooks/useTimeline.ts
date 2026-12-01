import { useQuery } from "@tanstack/react-query";
import { getTimeline } from "../services/timelineService";
import type { TimelineEventType } from "../services/timelineService";

export function useTimeline(params: { from: string; to: string; type?: TimelineEventType; search?: string }) {
  return useQuery({ queryKey: ["timeline", params], queryFn: () => getTimeline(params), staleTime: 30_000 });
}
