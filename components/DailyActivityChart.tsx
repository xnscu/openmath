import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

// Geometry, in px.
const PLOT_HEIGHT = 150;
const AXIS_WIDTH = 28;
const X_AXIS_HEIGHT = 20;
// Room at both ends of the track, so the first and last date labels (centred
// on their day) do not spill past the scrollable area.
const TRACK_PADDING = 28;
// Days never get narrower than this; past it the track scrolls sideways.
const MIN_SLOT_WIDTH = 3;
const MAX_BAR_WIDTH = 48;
// Date labels closer than this would run into each other.
const LABEL_SPACING = 48;
// Slots at least this wide get the weekday printed next to the date.
const WEEKDAY_SLOT_WIDTH = 72;
const TOOLTIP_WIDTH = 160;

const DAY_MS = 86_400_000;
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** One day's work, in Beijing time. */
export interface DailyCount {
  date: string; // YYYY-MM-DD
  solved: number;
  reviewed: number;
}

/** What the chart is asked to show. */
export type ChartRange =
  | { kind: "loading" }
  | { kind: "empty"; message: string }
  | { kind: "days"; start: string; end: string };

interface Props {
  range: ChartRange;
  /** Only the days with activity, ascending. */
  days: DailyCount[] | null;
  /** Work whose timestamp is missing, so no day can account for it. */
  undated: { solved: number; reviewed: number } | null;
  onSelectDay: (date: string) => void;
}

/** 'YYYY-MM-DD' as UTC midnight, so day arithmetic never crosses a DST edge. */
function toUtcMs(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

const toDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The date, plus the weekday once a slot is wide enough to hold both. */
function axisLabel(date: string, withWeekday: boolean): string {
  const [, m, d] = date.split("-");
  const weekday = withWeekday ? ` ${WEEKDAYS[new Date(toUtcMs(date)).getUTCDay()]}` : "";
  return `${Number(m)}/${Number(d)}${weekday}`;
}

/**
 * Smallest round even number that is >= value, so the half-height gridline
 * lands on a whole number too.
 */
function niceCeil(value: number): number {
  if (value < 10) return [2, 4, 6, 8].find((n) => n >= value) ?? 10;
  const scale = 10 ** (Math.floor(Math.log10(value)) - 1);
  const nice = [10, 12, 16, 20, 24, 30, 40, 50, 60, 80, 100].find((n) => n >= value / scale) ?? 100;
  return nice * scale;
}

/** An element's width, kept current as it resizes. */
function useElementWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);

  // Measured before first paint so the bars never flash at the wrong width.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return [ref, width];
}

const Dot: React.FC<{ cls: string }> = ({ cls }) => (
  <span className={`inline-block w-2 h-2 rounded-full mr-1.5 align-middle ${cls}`} />
);

/**
 * Stacked bars, one per day: solved underneath, reviewed on top. A bar's height
 * is the day's total work and its split is the reviewed share.
 */
export const DailyActivityChart: React.FC<Props> = ({ range, days, undated, onSelectDay }) => {
  // The plot's own element: measured for its width, scrolled to its latest
  // days, and read for the tooltip's position.
  const [plotRef, plotWidth] = useElementWidth<HTMLDivElement>();
  // The day under the pointer, and where the plot was scrolled to at the
  // time, since that is what the tooltip is positioned against.
  const [hover, setHover] = useState<{ index: number; scrollLeft: number } | null>(null);

  // One entry per calendar day in range, gaps included, so bars keep their
  // place on the time axis.
  const bars = useMemo(() => {
    if (range.kind !== "days") return [];
    const byDate = new Map(days?.map((d) => [d.date, d] as const));
    const last = toUtcMs(range.end);
    const out: DailyCount[] = [];
    for (let t = toUtcMs(range.start); t <= last; t += DAY_MS) {
      const date = toDate(t);
      const count = byDate.get(date);
      out.push({ date, solved: count?.solved ?? 0, reviewed: count?.reviewed ?? 0 });
    }
    return out;
  }, [range, days]);

  const totals = useMemo(
    () =>
      bars.reduce(
        (acc, b) => ({ solved: acc.solved + b.solved, reviewed: acc.reviewed + b.reviewed }),
        { solved: 0, reviewed: 0 },
      ),
    [bars],
  );

  // Bars fill the width they have; once a day would be too thin to see, the
  // track grows wider than the card and scrolls instead.
  const available = Math.max(plotWidth - 2 * TRACK_PADDING, 0);
  const slotWidth = bars.length > 0 ? Math.max(available / bars.length, MIN_SLOT_WIDTH) : 0;
  const trackWidth = bars.length > 0 ? Math.max(slotWidth * bars.length, available) : available;
  const barWidth = Math.max(2, Math.min(slotWidth - 1, MAX_BAR_WIDTH));
  const axisMax = niceCeil(Math.max(0, ...bars.map((b) => b.solved + b.reviewed)));
  const labelStride = slotWidth > 0 ? Math.max(1, Math.ceil(LABEL_SPACING / slotWidth)) : 1;

  const rangeLabel =
    range.kind === "days"
      ? range.start === range.end
        ? range.start
        : `${range.start} ~ ${range.end}`
      : "";

  // The range can be known before the per-day counts arrive, so an empty range
  // and a not-yet-loaded one have to be told apart.
  const emptyMessage =
    range.kind === "loading"
      ? "加载中…"
      : range.kind === "empty"
        ? range.message
        : days === null
          ? "加载中…"
          : totals.solved + totals.reviewed === 0
            ? "该时间范围内没有解答或核查记录"
            : null;

  const unplaced = [
    undated?.solved ? `${undated.solved} 道解答` : "",
    undated?.reviewed ? `${undated.reviewed} 道核查` : "",
  ].filter(Boolean);

  // The latest days sit at the right-hand end, so that is where an
  // overflowing track opens.
  useEffect(() => {
    const el = plotRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [trackWidth]);

  // A different range means a different day at every index.
  useEffect(() => setHover(null), [range]);

  // Park the tooltip beside the hovered bar rather than over it, on whichever
  // side has room, so the bar's own split stays visible.
  let tooltipLeft = 0;
  if (hover && bars[hover.index]) {
    const center = AXIS_WIDTH + TRACK_PADDING + (hover.index + 0.5) * slotWidth - hover.scrollLeft;
    const clearance = barWidth / 2 + 8;
    const plotLeft = AXIS_WIDTH;
    const plotRight = AXIS_WIDTH + plotWidth;
    tooltipLeft = center < (plotLeft + plotRight) / 2 ? center + clearance : center - clearance - TOOLTIP_WIDTH;
    tooltipLeft = Math.min(Math.max(tooltipLeft, plotLeft), plotRight - TOOLTIP_WIDTH);
  }
  const hovered = hover ? bars[hover.index] : null;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm mb-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 mb-4">
        <h3 className="text-sm font-semibold text-slate-700">
          每日解答与核查
          {rangeLabel && <span className="ml-2 font-normal text-slate-400">{rangeLabel}</span>}
        </h3>
        <div className="flex items-center gap-4 text-xs text-slate-500 tabular-nums">
          <span>
            <Dot cls="bg-indigo-300" />
            解答 {totals.solved}
          </span>
          <span>
            <Dot cls="bg-indigo-600" />
            核查 {totals.reviewed}
          </span>
        </div>
      </div>

      <div
        className="relative flex"
        role="img"
        aria-label={`每日解答与核查：${rangeLabel}，解答 ${totals.solved} 道，核查 ${totals.reviewed} 道`}
        onMouseLeave={() => setHover(null)}
      >
        {/* Y axis: top, middle and baseline, matching the gridlines. */}
        <div
          className="relative shrink-0 text-[10px] leading-4 text-slate-400 tabular-nums"
          style={{ width: AXIS_WIDTH, height: PLOT_HEIGHT }}
        >
          <span className="absolute right-1.5 top-0 -translate-y-1/2">{axisMax}</span>
          <span className="absolute right-1.5 top-1/2 -translate-y-1/2">{axisMax / 2}</span>
          <span className="absolute bottom-0 right-1.5 translate-y-1/2">0</span>
        </div>

        {/* Plot: scrolls sideways once the days stop fitting. The padded box is
            what gets scrolled, so at either end there is still room for the
            date label that overhangs its day. */}
        <div ref={plotRef} className="flex-1 overflow-x-auto" onScroll={() => setHover(null)}>
          <div
            className="relative"
            style={{ width: trackWidth + 2 * TRACK_PADDING, height: PLOT_HEIGHT + X_AXIS_HEIGHT }}
          >
            <div className="absolute" style={{ left: TRACK_PADDING, right: TRACK_PADDING, top: 0, height: PLOT_HEIGHT }}>
              <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-slate-200" />
              <div className="pointer-events-none absolute inset-x-0 border-t border-dashed border-slate-200" style={{ top: "50%" }} />
              <div className="pointer-events-none absolute inset-x-0 bottom-0 border-t border-slate-200" />

              <div className="absolute inset-0 flex">
                {bars.map((bar, index) => {
                  const total = bar.solved + bar.reviewed;
                  return (
                    <div
                      key={bar.date}
                      className="relative h-full cursor-pointer hover:bg-indigo-50/70"
                      style={{ width: slotWidth }}
                      onMouseEnter={() =>
                        setHover({ index, scrollLeft: plotRef.current?.scrollLeft ?? 0 })
                      }
                      onClick={() => onSelectDay(bar.date)}
                    >
                      {total > 0 && (
                        <div
                          className="absolute bottom-0 left-1/2 flex -translate-x-1/2 flex-col overflow-hidden rounded-t-[2px]"
                          style={{ width: barWidth, height: `${(total / axisMax) * 100}%`, minHeight: 2 }}
                        >
                          {bar.reviewed > 0 && (
                            <div className="bg-indigo-600" style={{ height: `${(bar.reviewed / total) * 100}%` }} />
                          )}
                          {bar.solved > 0 && (
                            <div className="bg-indigo-300" style={{ height: `${(bar.solved / total) * 100}%` }} />
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {emptyMessage && (
                <div className="absolute inset-0 flex items-center justify-center bg-white/60 text-xs text-slate-400">
                  {emptyMessage}
                </div>
              )}
            </div>

            {/* X axis */}
            <div
              className="absolute flex text-[10px] leading-4 text-slate-400 tabular-nums"
              style={{
                left: TRACK_PADDING,
                right: TRACK_PADDING,
                top: PLOT_HEIGHT,
                height: X_AXIS_HEIGHT,
              }}
            >
              {bars.map((bar, index) => (
                <div
                  key={bar.date}
                  className="shrink-0 whitespace-nowrap text-center"
                  style={{ width: slotWidth }}
                >
                  {index % labelStride === 0
                    ? axisLabel(bar.date, slotWidth >= WEEKDAY_SLOT_WIDTH)
                    : ""}
                </div>
              ))}
            </div>
          </div>
        </div>

        {hovered && (
          <div
            className="pointer-events-none absolute z-10 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg"
            style={{ left: tooltipLeft, top: 4, width: TOOLTIP_WIDTH }}
          >
            <div className="font-medium text-slate-700">
              {hovered.date} ({WEEKDAYS[new Date(toUtcMs(hovered.date)).getUTCDay()]})
            </div>
            <div className="mt-1.5 space-y-0.5 text-slate-500">
              <div className="flex items-center justify-between">
                <span>
                  <Dot cls="bg-indigo-300" />
                  解答
                </span>
                <span className="font-medium text-slate-700 tabular-nums">{hovered.solved}</span>
              </div>
              <div className="flex items-center justify-between">
                <span>
                  <Dot cls="bg-indigo-600" />
                  核查
                </span>
                <span className="font-medium text-slate-700 tabular-nums">{hovered.reviewed}</span>
              </div>
              <div className="flex items-center justify-between border-t border-slate-100 pt-1 mt-1">
                <span>合计</span>
                <span className="font-medium text-slate-700 tabular-nums">
                  {hovered.solved + hovered.reviewed}
                </span>
              </div>
            </div>
            <div className="mt-1 text-[10px] text-slate-400">点击查看当天题目</div>
          </div>
        )}
      </div>

      {unplaced.length > 0 && (
        <div className="mt-3 text-[11px] text-slate-400">
          {`另有 ${unplaced.join("、")}未记录日期，未计入图表`}
        </div>
      )}
    </div>
  );
};
