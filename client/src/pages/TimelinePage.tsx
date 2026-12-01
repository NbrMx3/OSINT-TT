import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Activity, AlertTriangle, ArrowUpRight, CalendarClock, Clock3, FileCheck2, Filter, Globe2, LoaderCircle, Search, UserRound, Wifi } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { EmptyState } from "../components/EmptyState";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { useTimeline } from "../hooks/useTimeline";
import type { TimelineEvent, TimelineEventType } from "../services/timelineService";
import { formatDate } from "../utils/format";
import { getApiErrorMessage } from "../utils/errors";

const typeOptions: Array<{ value: TimelineEventType | "all"; label: string }> = [
  { value: "all", label: "All events" },
  { value: "domain_change", label: "Domain changes" },
  { value: "ip_history", label: "IP history" },
  { value: "account_activity", label: "Account activity" },
  { value: "evidence", label: "Evidence" },
  { value: "activity", label: "Investigation events" },
  { value: "finding", label: "Findings" },
  { value: "collection", label: "Other collections" },
];

const typeStyle: Record<TimelineEventType, { label: string; color: string; icon: typeof Activity }> = {
  activity: { label: "Investigation", color: "text-slate-300 bg-slate-400/10 border-slate-400/20", icon: Activity },
  domain_change: { label: "Domain change", color: "text-cyan-200 bg-cyan-400/10 border-cyan-400/20", icon: Globe2 },
  ip_history: { label: "IP history", color: "text-blue-200 bg-blue-400/10 border-blue-400/20", icon: Wifi },
  account_activity: { label: "Account activity", color: "text-violet-200 bg-violet-400/10 border-violet-400/20", icon: UserRound },
  evidence: { label: "Evidence", color: "text-emerald-200 bg-emerald-400/10 border-emerald-400/20", icon: FileCheck2 },
  collection: { label: "Collection", color: "text-amber-200 bg-amber-400/10 border-amber-400/20", icon: Search },
  finding: { label: "Finding", color: "text-rose-200 bg-rose-400/10 border-rose-400/20", icon: AlertTriangle },
};

function getWindow(days: number) {
  const to = new Date();
  const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000);
  return { from: from.toISOString(), to: to.toISOString() };
}

function TimelinePage() {
  const [days, setDays] = useState(90);
  const [type, setType] = useState<TimelineEventType | "all">("all");
  const [search, setSearch] = useState("");
  const [visibleCount, setVisibleCount] = useState(100);
  const window = useMemo(() => getWindow(days), [days]);
  const timeline = useTimeline({ ...window, ...(type !== "all" ? { type } : {}), ...(search.trim() ? { search: search.trim() } : {}) });
  const events = timeline.data?.events ?? [];
  const counts = useMemo(() => ({
    changes: events.filter((event) => event.type === "domain_change").length,
    ips: events.filter((event) => event.type === "ip_history").length,
    accounts: events.filter((event) => event.type === "account_activity").length,
    evidence: events.filter((event) => event.type === "evidence").length,
  }), [events]);
  const chartData = useMemo(() => {
    const daily = new Map<string, { label: string; domainChanges: number; ipHistory: number; accountActivity: number; evidence: number; other: number }>();
    for (let offset = days; offset >= 0; offset--) {
      const date = new Date();
      date.setDate(date.getDate() - offset);
      const key = date.toISOString().slice(0, 10);
      daily.set(key, { label: date.toLocaleDateString(undefined, { month: "short", day: "numeric" }), domainChanges: 0, ipHistory: 0, accountActivity: 0, evidence: 0, other: 0 });
    }
    for (const event of events) {
      const bucket = daily.get(event.occurredAt.slice(0, 10));
      if (!bucket) continue;
      if (event.type === "domain_change") bucket.domainChanges += 1;
      else if (event.type === "ip_history") bucket.ipHistory += 1;
      else if (event.type === "account_activity") bucket.accountActivity += 1;
      else if (event.type === "evidence") bucket.evidence += 1;
      else bucket.other += 1;
    }
    return [...daily.values()];
  }, [days, events]);

  const setRange = (value: string) => {
    setDays(Number(value));
    setVisibleCount(100);
  };
  const setFilter = (value: string) => {
    setType(value as TimelineEventType | "all");
    setVisibleCount(100);
  };

  return <div className="mx-auto max-w-[1500px] space-y-6">
    <section className="flex flex-col justify-between gap-4 border-b border-white/[0.07] pb-5 lg:flex-row lg:items-end">
      <div><p className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.22em] text-cyan-300"><CalendarClock size={14} /> Analysis / Timeline</p><h2 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Timeline analysis</h2><p className="mt-2 max-w-3xl text-xs leading-5 text-slate-500">Review recorded investigation events, domain changes, IP observations, public account activity, findings, and evidence in chronological context.</p></div>
      <div className="flex flex-wrap gap-2"><label className="sr-only" htmlFor="timeline-range">Time range</label><select id="timeline-range" className="h-9 rounded-md border border-white/10 bg-[#0b121c] px-3 text-xs text-slate-300" value={days} onChange={(event) => setRange(event.target.value)}><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option><option value={365}>Last year</option></select><Button variant="outline" onClick={() => void timeline.refetch()} disabled={timeline.isFetching}><Clock3 size={14} />{timeline.isFetching ? "Updating" : "Refresh"}</Button></div>
    </section>

    {timeline.isError && <div role="alert" className="flex items-center gap-2 rounded-md border border-rose-400/20 bg-rose-400/[0.08] px-4 py-3 text-xs text-rose-200"><AlertTriangle size={15} />{getApiErrorMessage(timeline.error, "Unable to load timeline data.")}</div>}

    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Metric label="Domain changes" value={counts.changes} icon={Globe2} color="text-cyan-300" />
      <Metric label="IP observations" value={counts.ips} icon={Wifi} color="text-blue-300" />
      <Metric label="Account activity" value={counts.accounts} icon={UserRound} color="text-violet-300" />
      <Metric label="Evidence captured" value={counts.evidence} icon={FileCheck2} color="text-emerald-300" />
    </section>

    <Card>
      <CardHeader><CardTitle>Activity over time</CardTitle><CardDescription className="mt-2">Recorded events by day within the selected period. Empty dates remain visible to preserve the timeline scale.</CardDescription></CardHeader>
      <CardContent>{timeline.isLoading ? <div className="flex h-[250px] items-center justify-center gap-2 text-xs text-slate-500"><LoaderCircle className="animate-spin" size={16} />Loading timeline data</div> : <div className="h-[270px] w-full"><ResponsiveContainer width="100%" height="100%"><AreaChart data={chartData} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}><defs><linearGradient id="timelineDomain" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#22d3ee" stopOpacity={0.28} /><stop offset="100%" stopColor="#22d3ee" stopOpacity={0} /></linearGradient><linearGradient id="timelineAccount" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#a78bfa" stopOpacity={0.25} /><stop offset="100%" stopColor="#a78bfa" stopOpacity={0} /></linearGradient></defs><CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} /><XAxis dataKey="label" axisLine={false} tickLine={false} interval="preserveStartEnd" tick={{ fill: "#64748b", fontSize: 10 }} /><YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={{ fill: "#64748b", fontSize: 10 }} /><Tooltip contentStyle={{ background: "#0b121c", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8, fontSize: 11 }} /><Area type="monotone" dataKey="domainChanges" name="Domain changes" stroke="#22d3ee" fill="url(#timelineDomain)" strokeWidth={2} /><Area type="monotone" dataKey="ipHistory" name="IP observations" stroke="#60a5fa" fill="transparent" strokeWidth={2} /><Area type="monotone" dataKey="accountActivity" name="Account activity" stroke="#a78bfa" fill="url(#timelineAccount)" strokeWidth={2} /><Area type="monotone" dataKey="evidence" name="Evidence" stroke="#34d399" fill="transparent" strokeWidth={2} /><Area type="monotone" dataKey="other" name="Other events" stroke="#94a3b8" fill="transparent" strokeWidth={1.5} /></AreaChart></ResponsiveContainer></div>}</CardContent>
    </Card>

    <Card>
      <CardHeader><CardTitle className="flex items-center gap-2"><Activity size={16} className="text-cyan-300" />Event stream</CardTitle><CardDescription className="mt-2">{timeline.data?.total ?? 0} events in the selected range, newest first.</CardDescription></CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 md:grid-cols-[1fr_220px]"><div className="relative"><Search className="absolute left-3 top-2.5 text-slate-600" size={14} /><Input className="pl-9" placeholder="Search events, targets, investigations..." value={search} onChange={(event) => { setSearch(event.target.value); setVisibleCount(100); }} /></div><div className="flex items-center gap-2"><Filter size={14} className="text-slate-500" /><select aria-label="Filter timeline events" className="h-9 w-full rounded-md border border-white/10 bg-[#0b121c] px-3 text-xs text-slate-300" value={type} onChange={(event) => setFilter(event.target.value)}>{typeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></div></div>
        {timeline.isLoading ? <div className="flex justify-center py-16 text-slate-500"><LoaderCircle className="animate-spin" size={20} /></div> : events.length ? <div className="relative ml-2 space-y-0 border-l border-white/[0.08] pl-5">{events.slice(0, visibleCount).map((event) => <TimelineRow key={event.id} event={event} />)}</div> : <EmptyState icon={CalendarClock} title="No timeline events found" description="Try widening the time range or changing your search and event filters." />}
        {events.length > visibleCount && <div className="flex justify-center"><Button variant="outline" onClick={() => setVisibleCount((count) => count + 100)}>Load older events</Button></div>}
        {timeline.data?.truncated && <p className="text-center text-[10px] text-amber-300">The timeline reached its event limit. Narrow the date range or search to inspect a smaller slice.</p>}
      </CardContent>
    </Card>
  </div>;
}

function Metric({ label, value, icon: Icon, color }: { label: string; value: number; icon: typeof Activity; color: string }) {
  return <Card><CardContent className="flex items-center justify-between p-4"><div><p className="text-[10px] uppercase tracking-[0.16em] text-slate-600">{label}</p><p className="mt-2 text-2xl font-semibold text-slate-100">{value}</p></div><Icon className={color} size={19} /></CardContent></Card>;
}

function TimelineRow({ event }: { event: TimelineEvent }) {
  const style = typeStyle[event.type];
  const Icon = style.icon;
  return <article className="relative border-b border-white/[0.05] py-4 last:border-0">
    <span className="absolute -left-[26px] top-5 flex h-4 w-4 items-center justify-center rounded-full border border-white/10 bg-[#0b121c]"><Icon className={style.color.split(" ")[0]} size={9} /></span>
    <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-start"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><Badge className={style.color}>{style.label}</Badge>{event.target && <span className="max-w-[360px] truncate font-mono text-[10px] text-slate-500">{event.target}</span>}</div><h3 className="mt-2 text-xs font-medium text-slate-200">{event.title}</h3><p className="mt-1 text-[10px] leading-5 text-slate-500">{event.description}</p><div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[9px] text-slate-600">{event.investigation && <Link className="inline-flex items-center gap-1 hover:text-cyan-300" to={`/investigations/${event.investigation.id}`}>{event.investigation.name}<ArrowUpRight size={10} /></Link>}{event.sourceUrl && <a className="inline-flex items-center gap-1 hover:text-cyan-300" href={event.sourceUrl} target="_blank" rel="noreferrer">Open source<ArrowUpRight size={10} /></a>}</div></div><time className="shrink-0 text-[9px] text-slate-600">{formatDate(event.occurredAt)}</time></div>
  </article>;
}

export default TimelinePage;
