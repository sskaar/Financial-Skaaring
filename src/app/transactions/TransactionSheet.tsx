"use client";

import { Bell, BellOff, Receipt, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { categoryClassesFor } from "@/server/budget/categoryColors";
import { formatMoneyCents } from "@/server/budget/moneyFlowSeries";
import type { CategoryGroupNode } from "@/server/categorization/groupedCategoryOptions";
import type { DetailResult, TransactionDetail } from "@/server/transactions/detail";
import type { TransactionRow } from "@/server/transactions/rows";
import { CategoryChooser } from "../review/CategoryChooser";
import { RuleToggle } from "../review/RuleToggle";
import { DollarInput } from "../DollarInput";
import { Switch } from "../Switch";
import {
  changeCategoryAction,
  getTransactionDetailAction,
  saveCountsTowardAction,
  saveNoteAction,
  saveRecoupAction,
  setExcludedAction,
  startWatchAction,
  stopWatchAction,
} from "./actions";

function centsToDollarString(cents: number): string {
  if (cents <= 0) return "";
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

function formatDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-4">
      <h3 className="text-xs font-semibold text-ink-soft">{title}</h3>
      {children}
    </section>
  );
}

export function TransactionSheet({
  row,
  groups,
  onClose,
  onUpdated,
}: {
  row: TransactionRow;
  groups: CategoryGroupNode[];
  onClose: () => void;
  onUpdated: (detail: TransactionDetail) => void;
}) {
  const [detail, setDetail] = useState<TransactionDetail | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [makeRule, setMakeRule] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [noteDraft, setNoteDraft] = useState(row.note);
  const [recoupDraft, setRecoupDraft] = useState(centsToDollarString(row.recoupCents));
  const panel = useRef<HTMLDivElement>(null);

  // The row already has enough to draw the header; the rest (receipt items, watch state, month
  // choices) arrives from the server.
  useEffect(() => {
    let cancelled = false;
    void getTransactionDetailAction(row.id).then((d) => {
      if (!cancelled && d) setDetail(d);
    });
    return () => {
      cancelled = true;
    };
  }, [row.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (choosing) setChoosing(false);
        else onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [choosing, onClose]);

  const current: TransactionRow = detail ?? row;

  const run = useCallback(
    async (action: () => Promise<DetailResult>) => {
      setBusy(true);
      setError(null);
      try {
        const result = await action();
        if (result.ok) {
          setDetail(result.detail);
          setNoteDraft(result.detail.note);
          setRecoupDraft(centsToDollarString(result.detail.recoupCents));
          onUpdated(result.detail);
        } else {
          setError(result.error);
        }
        return result.ok;
      } catch {
        setError("Could not save that.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [onUpdated],
  );

  const incoming = current.amountCents > 0 && current.kind !== "transfer";
  const spending = current.kind === "spending";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center"
      onClick={onClose}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={current.title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-t-3xl bg-surface p-5 outline-none sm:rounded-3xl"
      >
        {choosing ? (
          <div className="flex h-[70vh] flex-col">
            <RuleToggle checked={makeRule} onChange={setMakeRule} />
            <div className="mt-3 min-h-0 flex-1">
              <CategoryChooser
                groups={groups}
                onCancel={() => setChoosing(false)}
                onPick={(option) => {
                  setChoosing(false);
                  void run(() => changeCategoryAction(row.id, option.key, makeRule));
                }}
              />
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-1">
                <h2 className="break-words font-display text-xl font-extrabold text-ink">{current.title}</h2>
                <span className="text-sm text-ink-soft">{formatDay(current.day)}</span>
                <span className="text-sm text-ink-soft">
                  {current.accountName}
                  {current.status === "pending" ? " · Pending" : ""}
                </span>
              </div>
              <div className="flex shrink-0 items-start gap-2">
                <span
                  className={`font-display text-2xl font-black tabular-nums ${
                    incoming ? "text-good-dark" : current.kind === "transfer" ? "text-ink-soft" : "text-ink"
                  }`}
                >
                  {incoming ? "+" : ""}
                  {formatMoneyCents(Math.abs(current.amountCents))}
                </span>
                <button type="button" onClick={onClose} className="btn-icon" aria-label="Close">
                  <X size={18} strokeWidth={2.5} />
                </button>
              </div>
            </div>

            {error && (
              <p className="rounded-2xl bg-danger-soft p-3 text-sm text-danger" role="alert">
                {error}
              </p>
            )}

            {spending && (
              <Section title="Category">
                {detail && detail.splitItemCount !== null ? (
                  <ul className="flex flex-col divide-y divide-line rounded-2xl border-2 border-line bg-card">
                    {detail.lineItems.map((item) => (
                      <li key={item.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate font-semibold text-ink">{item.name}</span>
                          <span className="truncate text-xs text-ink-soft">{item.categoryLabel ?? "Uncategorized"}</span>
                        </span>
                        <span className="shrink-0 font-semibold tabular-nums text-ink">{formatMoneyCents(item.totalCents)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="flex items-center justify-between gap-3">
                    {current.categoryLabel && current.categoryGroup ? (
                      <span
                        className={`inline-flex min-w-0 items-center gap-1.5 truncate rounded-full px-3 py-1 text-sm font-semibold ${categoryClassesFor(current.categoryGroup).band} ${categoryClassesFor(current.categoryGroup).text}`}
                      >
                        <span className={`h-2 w-2 shrink-0 rounded-full ${categoryClassesFor(current.categoryGroup).dot}`} />
                        {current.categoryGroup} · {current.categoryLabel}
                      </span>
                    ) : (
                      <span className="text-sm font-semibold text-caution">Uncategorized</span>
                    )}
                    <button type="button" onClick={() => setChoosing(true)} disabled={busy} className="btn btn-secondary btn-sm shrink-0">
                      Change
                    </button>
                  </div>
                )}
              </Section>
            )}

            <Section title="Note">
              <textarea
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                rows={2}
                maxLength={500}
                aria-label="Note"
                className="input"
              />
              <button
                type="button"
                disabled={busy || noteDraft.trim() === current.note}
                onClick={() => void run(() => saveNoteAction(row.id, noteDraft))}
                className="btn btn-secondary btn-sm self-start disabled:opacity-50"
              >
                Save note
              </button>
            </Section>

            {spending && (
              <>
                <Section title="Budget">
                  <div className="flex items-center justify-between gap-3 rounded-2xl border-2 border-line bg-card px-3 py-2.5">
                    <span className="text-sm font-semibold text-ink">Keep out of budget</span>
                    <Switch
                      checked={current.excluded}
                      disabled={busy}
                      onChange={(next) => void run(() => setExcludedAction(row.id, next))}
                      label="Keep out of budget"
                    />
                  </div>
                  {detail && (
                    <label className="flex flex-col gap-1 text-sm text-ink-soft">
                      Counts toward
                      <select
                        className="input"
                        value={detail.countsTowardValue}
                        disabled={busy}
                        onChange={(e) => void run(() => saveCountsTowardAction(row.id, e.target.value))}
                      >
                        {detail.countsTowardChoices.map((choice) => (
                          <option key={choice.value} value={choice.value}>
                            {choice.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </Section>

                {detail?.canRecoup && (
                  <Section title="Recoup">
                    <div className="flex items-center gap-2">
                      <DollarInput
                        name="recoup"
                        min="0"
                        placeholder="0.00"
                        value={recoupDraft}
                        onValueChange={setRecoupDraft}
                        className="input min-w-0 flex-1"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void run(() => saveRecoupAction(row.id, recoupDraft))}
                        className="btn btn-secondary btn-sm shrink-0"
                      >
                        Save
                      </button>
                    </div>
                    {current.recoupCents > 0 && (
                      <span className="text-xs font-semibold tabular-nums text-good-dark">
                        {formatMoneyCents(Math.abs(current.amountCents) - current.recoupCents)} counts toward the budget
                      </span>
                    )}
                  </Section>
                )}
              </>
            )}

            {detail?.canWatch && (
              <Section title="Charge alert">
                {detail.watchId ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(() => stopWatchAction(row.id, detail.watchId as string))}
                    className="btn btn-secondary btn-sm self-start"
                  >
                    <BellOff size={14} strokeWidth={2} />
                    Stop watching
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(() => startWatchAction(row.id, detail.watchPattern))}
                    className="btn btn-secondary btn-sm self-start"
                  >
                    <Bell size={14} strokeWidth={2} />
                    Alert me if charged again
                  </button>
                )}
              </Section>
            )}

            {current.receiptId && (
              <Section title="Receipt">
                <Link href={`/receipts/${current.receiptId}`} className="btn btn-secondary btn-sm self-start">
                  <Receipt size={14} strokeWidth={2} />
                  View receipt
                </Link>
              </Section>
            )}

            <Section title="Bank description">
              <p className="break-words font-mono text-xs text-ink-soft">{current.rawDescription}</p>
            </Section>
          </>
        )}
      </div>
    </div>
  );
}
