// Chart building blocks. Colours come from CSS custom properties (validated
// categorical slots 1–3, light & dark), status hues are reserved for state.
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CountUp, fmtDate } from "./ui";

const axis = { stroke: "var(--text-3)", fontSize: 11, tickLine: false, axisLine: false };

function Tip({ active, payload, label, labelFmt }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="chart-tip">
      <div style={{ fontWeight: 600, marginBottom: 4 }}>{labelFmt ? labelFmt(label) : label}</div>
      {payload.map((p) => (
        <div key={p.dataKey} className="row" style={{ gap: 6 }}>
          <i style={{ width: 8, height: 8, borderRadius: 2, background: p.color, display: "inline-block" }} />
          <span className="k">{p.name}</span><b style={{ marginLeft: "auto" }}>{p.value}</b>
        </div>
      ))}
    </div>
  );
}

const weekLabel = (w) => `Week of ${fmtDate(w, { day: "numeric", month: "short" })}`;
const shortWeek = (w) => fmtDate(w, { day: "numeric", month: "short" });

export function Legend({ items }) {
  return <div className="chart-legend">{items.map((i) => <span key={i.label}><i style={{ background: i.color }} />{i.label}</span>)}</div>;
}

/** Weekly bars for one series (title names it, so no legend). */
export function WeeklyBars({ data, dataKey, name, height = 180 }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 8, right: 4, left: -24, bottom: 0 }} barCategoryGap="28%">
        <CartesianGrid vertical={false} stroke="var(--grid)" />
        <XAxis dataKey="week" tickFormatter={shortWeek} {...axis} />
        <YAxis allowDecimals={false} {...axis} />
        <Tooltip cursor={{ fill: "var(--surface-sunken)" }} content={<Tip labelFmt={weekLabel} />} />
        <Bar dataKey={dataKey} name={name} fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={28} />
      </BarChart>
    </ResponsiveContainer>
  );
}

/** Two-series trend (created vs approved) with legend + crosshair tooltip. */
export function TrendArea({ data, height = 230 }) {
  return (
    <div className="stack" style={{ gap: 8 }}>
      <Legend items={[{ label: "Jobs created", color: "var(--series-1)" }, { label: "Jobs approved", color: "var(--series-2)" }]} />
      <ResponsiveContainer width="100%" height={height}>
        <AreaChart data={data} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
          <defs>
            <linearGradient id="g1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--series-1)" stopOpacity={0.18} /><stop offset="1" stopColor="var(--series-1)" stopOpacity={0} /></linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="week" tickFormatter={shortWeek} {...axis} minTickGap={16} />
          <YAxis allowDecimals={false} {...axis} />
          <Tooltip cursor={{ stroke: "var(--line-strong)" }} content={<Tip labelFmt={weekLabel} />} />
          <Area type="monotone" dataKey="created" name="Jobs created" stroke="var(--series-1)" strokeWidth={2} fill="url(#g1)" dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }} />
          <Area type="monotone" dataKey="approved" name="Jobs approved" stroke="var(--series-2)" strokeWidth={2} fill="none" dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Score ring: a hero number with a thin arc. */
export function ScoreRing({ value, label = "score" }) {
  const r = 48, c = 2 * Math.PI * r;
  const v = value == null ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div className="score-ring" role="img" aria-label={`Performance ${label} ${value ?? "not available"}`}>
      <svg width="112" height="112" viewBox="0 0 112 112">
        <circle cx="56" cy="56" r={r} fill="none" stroke="var(--surface-sunken)" strokeWidth="8" />
        {value != null && <circle className="ring-arc" cx="56" cy="56" r={r} fill="none" stroke="var(--accent)" strokeWidth="8" strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} style={{ "--c": c }} />}
      </svg>
      <div className="v"><div><b>{value == null ? "—" : <CountUp value={Math.round(value)} duration={1100} />}</b><small>{value == null ? "not enough data" : `/ 100 ${label}`}</small></div></div>
    </div>
  );
}

/** Horizontal labelled bars (status distribution, department completion). */
export function HBars({ rows, max, fmt = (v) => v }) {
  const m = max ?? Math.max(1, ...rows.map((r) => r.value || 0));
  return (
    <div>
      {rows.map((r) => (
        <div className="bar-row" key={r.label} title={`${r.label}: ${fmt(r.value)}`}>
          <span className="muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.label}</span>
          <span className="track"><i style={{ width: `${((r.value || 0) / m) * 100}%`, background: r.color }} /></span>
          <b style={{ textAlign: "right" }}>{r.value == null ? "—" : fmt(r.value)}</b>
        </div>
      ))}
    </div>
  );
}
