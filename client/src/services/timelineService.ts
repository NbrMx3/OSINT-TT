import { api } from "./api";

export type TimelineEventType = "activity" | "domain_change" | "ip_history" | "account_activity" | "evidence" | "collection" | "finding";
export interface TimelineEvent {
  id: string;
  type: TimelineEventType;
  occurredAt: string;
  title: string;
  description: string;
  investigation: { id: string; name: string } | null;
  target?: string;
  sourceUrl?: string;
}
export interface TimelineResponse {
  from: string;
  to: string;
  total: number;
  truncated: boolean;
  events: TimelineEvent[];
}
export async function getTimeline(params: { from: string; to: string; type?: TimelineEventType; search?: string }): Promise<TimelineResponse> {
  const response = await api.get<TimelineResponse>("/timeline", { params });
  return response.data;
}
