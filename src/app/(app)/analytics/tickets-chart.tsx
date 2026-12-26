"use client";

import { useState } from "react";
import { Card, CardBody } from "@/components";

export type Column = { name: string; full: string; opened: number; finished: number };
/** Blue and near-black: they differ in lightness, so they stay apart for people who don't see colours well. */
const SERIES = [{ key: "opened", label: "Opened", fill: "bg-ink" }, { key: "finished", label: "Finished by IT", fill: "bg-chart-1" }] as const;

/** A round number at or above the highest column, that halves to a whole number. */
export function topOf(max: number) {
  if (max <= 2) return 2;
  const unit = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 4, 6, 8, 10].map((n) => n * unit).find((n) => n >= max && n % 2 === 0) ?? 10 * unit;
}

/** Tickets opened and finished over time. Point at a column, or use the arrow keys, to read it. The table under it has every number. */
export function TicketsChart({ columns }: { columns: Column[] }) {
  const [at, setAt] = useState<number | null>(null);
  const top = topOf(Math.max(...columns.flatMap((c) => [c.opened, c.finished])));
  const show = at === null ? null : columns[at];
  const every = Math.ceil(columns.length / 6); // names under at most six columns
  const move = (e: React.KeyboardEvent) => {
    const to = { ArrowLeft: (at ?? columns.length) - 1, ArrowRight: (at ?? -1) + 1, Home: 0, End: columns.length - 1 }[e.key];
    if (e.key === "Escape") setAt(null);
    if (to === undefined) return;
    e.preventDefault();
    setAt(Math.max(0, Math.min(columns.length - 1, to)));
  };
  return (
    <Card>
      <CardBody className="flex flex-col gap-4">
        <ul className="m-0 flex list-none flex-wrap gap-4 p-0 text-small text-ink-2">
          {SERIES.map((s) => <li key={s.key} className="flex items-center gap-1.5"><span aria-hidden className={`size-2.5 rounded-[2px] ${s.fill}`} />{s.label}</li>)}
        </ul>
        <div className="flex gap-2">
          <div aria-hidden className="flex h-40 flex-col justify-between text-right text-caption text-ink-3 tabular-nums">
            {[top, top / 2, 0].map((n) => <span key={n} className="-my-2">{n}</span>)}
          </div>
          <div className="min-w-0 flex-1">
            <div role="group" tabIndex={0} aria-label="Tickets opened and finished. Use the left and right arrow keys to read each column." onKeyDown={move} onBlur={() => setAt(null)} onPointerLeave={() => setAt(null)} className="relative h-40 rounded-inline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus">
              {[0, 50, 100].map((y) => <div key={y} aria-hidden className="absolute inset-x-0 h-px bg-line" style={{ bottom: `${y}%` }} />)}
              <div className="absolute inset-0 flex">
                {columns.map((c, i) => (
                  <div key={c.full} onPointerEnter={() => setAt(i)} onPointerDown={() => setAt(i)} className={`flex h-full min-w-0 flex-1 items-end justify-center gap-0.5 px-px ${i === at ? "bg-hover" : ""}`}>
                    {SERIES.map((s) => <div key={s.key} className={`w-full max-w-4 rounded-t-[3px] ${s.fill}`} style={{ height: c[s.key] ? `max(2px, ${(c[s.key] / top) * 100}%)` : 0 }} />)}
                  </div>
                ))}
              </div>
              {show && (
                <div aria-hidden className="pointer-events-none absolute bottom-full z-10 mb-1 w-40 rounded-control bg-ink px-2.5 py-1.5 text-small text-on-ink" style={{ left: `clamp(0px, calc(${((at! + 0.5) / columns.length) * 100}% - 5rem), calc(100% - 10rem))` }}>
                  <div className="text-caption">{show.full}</div>
                  <div><strong className="tabular-nums">{show.opened}</strong> opened</div>
                  <div><strong className="tabular-nums">{show.finished}</strong> finished</div>
                </div>
              )}
              <span className="sr-only" aria-live="polite">{show && `${show.full}: ${show.opened} opened, ${show.finished} finished`}</span>
            </div>
            <div aria-hidden className="mt-2 flex text-caption text-ink-3">
              {columns.map((c, i) => <span key={c.full} className="w-0 flex-1 whitespace-nowrap">{i % every === 0 ? c.name : ""}</span>)}
            </div>
          </div>
        </div>
      </CardBody>
    </Card>
  );
}
