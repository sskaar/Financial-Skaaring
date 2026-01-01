"use client";

/**
 * One-at-a-time card review for pending transactions (docs/DESIGN.md §9.3).
 *
 * The row-based queue showed every pending transaction at once, each with its
 * own 45-option category <select>. With 74 pending that is a wall. Here one
 * card is the whole screen: tap Accept to take the suggestion, Skip to send it
 * to the bottom of the queue, or change the category first and then Accept.
 *
 * NOTE ON THE QUEUE SNAPSHOT: `cards` is seeded from props exactly once, via
 * useState's initializer. It deliberately does NOT track the prop afterwards.
 * Each decision changes what `listPendingReview()` would return, so a
 * re-render from the server mid-session would renumber the stack underneath
 * the household and skip or repeat cards. The snapshot is frozen for the
 * session and the server is re-read once on exit (finishCardReviewAction).
 */
import { Ban, BellRing, Check, PiggyBank, RotateCcw } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import type { CategoryGroupNode, CategoryOption } from "@/server/categorization/groupedCategoryOptions";
import { categoryOptionPath } from "@/server/categorization/groupedCategoryOptions";
import { UNSORTED_GROUP_NAME } from "@/server/budget/unsortedLine";
import { DollarInput } from "@/app/DollarInput";
import { CategoryChooser } from "./CategoryChooser";
import { RuleToggle } from "./RuleToggle";
import {
  excludeTransactionAction,
  finishCardReviewAction,
  setRecoupAction,
  skipReviewAction,
  reviewCardAction,
} from "./actions";
import { stopWatchingAction, watchChargeAction } from "../chargeWatchActions";

export interface ReviewCard {
  id: string;
  merchant: string;
  postedDate: string;
  amountLabel: string;
  /** Absolute bank charge, for showing what is left after a recoup. */
  chargeCents: number;
  /** False for deposits and receipt-split charges: the recoup tab is not offered. */
  canRecoup: boolean;
  recoupCents: number;
  /** False for deposits: there is nothing to be charged again. */
  canWatch: boolean;
  /** Suggested text to watch for (the merchant's first word); editable in the tab. */
  watchPattern: string;
  /** Id of the watch already covering this charge, or null. */
  watchId: string | null;
  suggestedPath: string | null;
  confidenceLabel: string;
}

export function CardReview({
  cards: initialCards,
  groups,
}: {
  cards: ReviewCard[];
  groups: CategoryGroupNode[];
}) {
  const [open, setOpen] = useState(false);
  // Snapshot — see the note in this file's header for why this never re-syncs.
  const [cards] = useState(() => initialCards);
  const [index, setIndex] = useState(0);
  const [overrides, setOverrides] = useState<Record<string, CategoryOption>>({});
  const [choosing, setChoosing] = useState(false);
  // The household's explicit choice for the current card; undefined = nobody
  // touched the switch, so it follows the default (on when they changed the
  // category per §9.2, off for a plain accept).
  const [ruleChoice, setRuleChoice] = useState<boolean | undefined>(undefined);
  const [acceptedCount, setAcceptedCount] = useState(0);
  const [skippedCount, setSkippedCount] = useState(0);
  const [excludedCount, setExcludedCount] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);

  // Recoup tab (see RecoupTab below). `recoups` holds what has been saved this
  // session, `drafts` what is typed but not yet saved; both are per card id so
  // paging through the stack never shows one card's number on another.
  const [recoups, setRecoups] = useState<Record<string, number>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [recoupError, setRecoupError] = useState<string | null>(null);

  // Watch tab: what's been started/stopped this session, per card id (a card's own
  // `watchId` is only the state at page load).
  const [watchStates, setWatchStates] = useState<Record<string, { watchId: string; pattern: string } | null>>({});
  const [watchError, setWatchError] = useState<string | null>(null);

  // Set for the moment between a decision and the next card, so a double tap cannot decide twice.
  const [leaving, setLeaving] = useState<"accept" | "skip" | null>(null);

  const card = cards[index];
  const override = card ? overrides[card.id] : undefined;
  const effectivePath = override ? categoryOptionPath(override) : card?.suggestedPath ?? null;
  // A changed category defaults the rule on (§9.2) — except "I Don't Know", where
  // a standing rule would file every future charge from the merchant as unknown.
  const makeRule =
    ruleChoice ?? (override !== undefined && override.groupName !== UNSORTED_GROUP_NAME);
  const recoupCents = card ? (recoups[card.id] ?? card.recoupCents) : 0;
  // Nothing to confirm without a category: accepting would mark it reviewed
  // with no budget line, silently excluding it from every line's spending.
  const canAccept = Boolean(effectivePath);

  const advance = useCallback(() => {
    setLeaving(null);
    // The rule choice resets for every card, deliberately. It's a per-merchant
    // decision, not a mode — leaving it latched would quietly turn the rest of
    // the stack into standing rules (or silently stop learning from them).
    setRuleChoice(undefined);
    setRecoupError(null);
    setWatchError(null);
    setIndex((i) => i + 1);
  }, []);

  const commit = useCallback(
    (decision: "accept" | "skip") => {
      if (!card || leaving) return;
      if (decision === "accept" && !canAccept) return;

      setLeaving(decision);

      if (decision === "accept") {
        setAcceptedCount((n) => n + 1);
        const chosen = overrides[card.id];
        // Fire and continue — the household should never wait on the network
        // between cards. Failures surface in the summary rather than blocking.
        void reviewCardAction({
          transactionId: card.id,
          ...(chosen ? { categoryKey: chosen.key } : {}),
          // Always sent explicitly: for a changed category `false` is the
          // opt-out, and for a plain accept `true` is the opt-in.
          makeRule,
        }).then((result) => {
          if (!result.ok) {
            setErrors((prev) => [...prev, `${card.merchant}: ${result.error}`]);
          }
        });
      } else {
        setSkippedCount((n) => n + 1);
        // Persist the skip so the transaction sorts to the bottom of the queue
        // next time, rather than reappearing on top.
        void skipReviewAction(card.id).then((result) => {
          if (!result.ok) {
            setErrors((prev) => [...prev, `${card.merchant}: ${result.error}`]);
          }
        });
      }

      // Let the card fade out before the next one shows.
      window.setTimeout(advance, 180);
    },
    [advance, canAccept, card, leaving, makeRule, overrides],
  );

  // Exclude tab: one-off spending (wedding, a move) taken out of the budget. It
  // leaves the Review Queue, so the card goes away like a decided one.
  const exclude = useCallback(() => {
    if (!card || leaving) return;
    setLeaving("skip");
    setExcludedCount((n) => n + 1);
    void excludeTransactionAction(card.id).then((result) => {
      if (!result.ok) {
        setErrors((prev) => [...prev, `${card.merchant}: ${result.error}`]);
      }
    });
    window.setTimeout(advance, 180);
  }, [advance, card, leaving]);

  const close = useCallback(() => {
    setOpen(false);
    setChoosing(false);
    // One revalidation for the whole session — see actions.ts.
    void finishCardReviewAction();
  }, []);

  const start = () => {
    setIndex(0);
    setRuleChoice(undefined);
    setOverrides({});
    setRecoups({});
    setDrafts({});
    setWatchStates({});
    setWatchError(null);
    setRecoupError(null);
    setAcceptedCount(0);
    setSkippedCount(0);
    setExcludedCount(0);
    setErrors([]);
    setLeaving(null);
    setOpen(true);
  };

  if (initialCards.length === 0) return null;

  if (!open) {
    return (
      <button type="button" onClick={start} className="btn btn-primary w-full">
        <Check size={16} strokeWidth={2.5} />
        Review {initialCards.length} transaction{initialCards.length === 1 ? "" : "s"}
      </button>
    );
  }

  const done = index >= cards.length;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface">
      <div className="flex items-center gap-3 border-b-2 border-line px-4 py-3">
        <span className="text-sm font-semibold text-ink">
          {done ? "Done" : `${index + 1} of ${cards.length}`}
        </span>
        <span className="text-xs text-ink-soft">
          {acceptedCount} accepted · {skippedCount} skipped
          {excludedCount > 0 ? ` · ${excludedCount} excluded` : ""}
        </span>
        <button type="button" onClick={close} className="btn btn-secondary btn-sm ml-auto">
          {done ? "Close" : "Exit"}
        </button>
      </div>

      {done ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <div className="rounded-full bg-good-soft p-4">
            <Check size={28} strokeWidth={2.5} className="text-good" />
          </div>
          <h2 className="font-display text-2xl font-extrabold text-ink">Review complete</h2>
          <p className="text-sm text-ink-soft">
            {acceptedCount} accepted, {skippedCount} skipped
            {excludedCount > 0 ? `, ${excludedCount} excluded from the budget` : ""}.
          </p>
          {errors.length > 0 && (
            <div className="mt-2 w-full max-w-sm rounded-2xl bg-danger-soft p-3 text-left text-xs text-danger">
              <p className="font-semibold">
                {errors.length} didn&apos;t save — they stay in the queue:
              </p>
              <ul className="mt-1 flex flex-col gap-0.5">
                {errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          )}
          <button type="button" onClick={close} className="btn btn-primary mt-2">
            Back to queue
          </button>
        </div>
      ) : choosing && card ? (
        <div className="flex-1 overflow-hidden p-4">
          <CategoryChooser
            groups={groups}
            onCancel={() => setChoosing(false)}
            onPick={(option) => {
              setOverrides((prev) => ({ ...prev, [card.id]: option }));
              setChoosing(false);
            }}
          />
        </div>
      ) : card ? (
        <>
          <div className="relative flex flex-1 items-center justify-center overflow-hidden p-4">
            {/* Outer wrapper carries the side tabs, so the tabs fade out with the card. */}
            <div
              style={{ opacity: leaving ? 0 : 1, transition: "opacity 180ms ease-out" }}
              className="relative w-full max-w-sm pr-8"
            >
              <div className="card p-6">
              <div className="flex items-start justify-between gap-3">
                <div className="flex flex-col">
                  <span className="font-display text-xl font-extrabold text-ink">{card.merchant}</span>
                  <span className="text-xs text-ink-soft">{card.postedDate}</span>
                </div>
                <div className="flex flex-col items-end">
                  <span className="font-display text-xl font-black tabular-nums text-ink">
                    {card.amountLabel}
                  </span>
                  {recoupCents > 0 && (
                    <span className="text-xs font-semibold tabular-nums text-good-dark">
                      {formatDollars(card.chargeCents - recoupCents)} charged to budget
                    </span>
                  )}
                </div>
              </div>

              <div className="mt-5 rounded-2xl border-2 border-line bg-surface p-4">
                <span className="text-xs font-semibold uppercase tracking-wide text-ink-soft">
                  {override ? "Selected" : "Suggested"}
                </span>
                <p className="mt-1 font-display text-base font-extrabold text-ink">
                  {effectivePath ?? "Uncategorized"}
                </p>
                {!override && (
                  <p className="mt-1 text-xs text-ink-soft">Confidence: {card.confidenceLabel}</p>
                )}
              </div>

              {!canAccept && (
                <p className="mt-3 text-xs text-ink-soft">Category required.</p>
              )}

              <button
                type="button"
                onClick={() => setChoosing(true)}
                className="btn btn-secondary mt-4 w-full"
              >
                Change category
              </button>

              {/*
                Rule switch. Defaults on after a category change (§9.2) and off
                for a plain accept, but is always switchable — a merchant like
                Target spans many categories and shouldn't be pinned to one.
              */}
              {canAccept && <RuleToggle checked={makeRule} onChange={setRuleChoice} />}
              </div>

              {/* Keyed per card so each card gets fresh tabs (no leftover open panel or typed amount). */}
              <div key={card.id} className="absolute right-0 top-4 z-10 flex flex-col gap-1.5">
              {card.canRecoup && (
                <RecoupTab
                  chargeCents={card.chargeCents}
                  recoupCents={recoupCents}
                  value={drafts[card.id] ?? centsToDollarString(recoupCents)}
                  error={recoupError}
                  onValueChange={(value) => {
                    setRecoupError(null);
                    setDrafts((prev) => ({ ...prev, [card.id]: value }));
                  }}
                  onSave={async (value) => {
                    const result = await setRecoupAction(card.id, value);
                    if (result.ok) {
                      setRecoupError(null);
                      setRecoups((prev) => ({ ...prev, [card.id]: result.recoupCents }));
                      setDrafts((prev) => ({
                        ...prev,
                        [card.id]: centsToDollarString(result.recoupCents),
                      }));
                    } else {
                      setRecoupError(result.error);
                    }
                    return result.ok;
                  }}
                />
              )}
              {card.canWatch && (
                <WatchTab
                  defaultPattern={card.watchPattern}
                  watching={
                    card.id in watchStates
                      ? watchStates[card.id]
                      : card.watchId
                        ? { watchId: card.watchId, pattern: card.watchPattern }
                        : null
                  }
                  error={watchError}
                  onWatch={async (pattern) => {
                    const result = await watchChargeAction(card.id, pattern);
                    if (result.ok) {
                      setWatchError(null);
                      setWatchStates((prev) => ({
                        ...prev,
                        [card.id]: { watchId: result.watchId, pattern: result.pattern },
                      }));
                    } else {
                      setWatchError(result.error);
                    }
                  }}
                  onStop={async (watchId) => {
                    await stopWatchingAction(watchId);
                    setWatchError(null);
                    setWatchStates((prev) => ({ ...prev, [card.id]: null }));
                  }}
                />
              )}
              <ExcludeTab onExclude={exclude} />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-center gap-3 border-t-2 border-line px-4 py-4">
            <button
              type="button"
              onClick={() => commit("skip")}
              className="btn btn-secondary flex-1"
              aria-label="Skip this transaction"
            >
              <RotateCcw size={16} strokeWidth={2.5} />
              Skip
            </button>
            <button
              type="button"
              onClick={() => commit("accept")}
              disabled={!canAccept}
              className="btn btn-primary flex-1"
              aria-label="Accept this category"
            >
              <Check size={16} strokeWidth={2.5} />
              Accept
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

/** Display only (UI edge) - the stored value is always integer cents. */
function formatDollars(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** Integer-only cents -> "300.00" for the input; "" for none so the field shows its placeholder. */
function centsToDollarString(cents: number): string {
  if (cents <= 0) return "";
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

/**
 * Shared shell for the colored tabs hanging off the card's right edge. Each tab
 * owns a fixed slot (`h-28`) so tabs never shift as another opens; an open
 * panel slides out leftward over the card, above its neighbours. Hovering opens
 * it on desktop; tapping the tab toggles it on a phone.
 */
function SideTab({
  label,
  icon,
  open,
  onToggle,
  onHoverChange,
  tabClass,
  panelClass,
  panelWidthClass,
  badge,
  children,
}: {
  label: string;
  icon: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  onHoverChange: (hovering: boolean) => void;
  /** Color of the tab handle itself. */
  tabClass: string;
  /** Border + background of the slid-out panel. */
  panelClass: string;
  /** Open width of the panel (the closed width is always the handle's). */
  panelWidthClass: string;
  badge?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className="relative h-24 w-8"
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
    >
      <div
        className={`absolute right-0 top-0 flex flex-row-reverse overflow-hidden rounded-l-2xl rounded-r-xl border-2 shadow-[var(--hard-sm)] transition-[width] duration-200 motion-reduce:transition-none ${panelClass} ${
          open ? `${panelWidthClass} z-20` : "w-8"
        }`}
      >
        <button
          type="button"
          aria-label={label}
          aria-expanded={open}
          onClick={onToggle}
          className={`relative flex w-7 flex-none flex-col items-center gap-2 px-0 py-3 text-white ${tabClass}`}
        >
          {icon}
          <span className="text-xs font-extrabold uppercase tracking-wider [writing-mode:vertical-rl]">
            {label}
          </span>
          {badge && !open && (
            <span className="absolute right-1 top-1 h-2 w-2 rounded-full border border-white bg-accent" />
          )}
        </button>
        {children}
      </div>
    </div>
  );
}

/**
 * Recoup: money from this charge that came back another way, so only the
 * difference counts against the category (docs/DESIGN.md section 10.2). It
 * saves on blur or Enter, and stays open while the field is focused, so moving
 * the pointer off it mid-typing does not snap it shut.
 */
function RecoupTab({
  chargeCents,
  recoupCents,
  value,
  error,
  onValueChange,
  onSave,
}: {
  chargeCents: number;
  recoupCents: number;
  value: string;
  error: string | null;
  onValueChange: (value: string) => void;
  onSave: (value: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const focused = useRef(false);

  return (
    <SideTab
      label="Recoup"
      icon={<PiggyBank size={16} strokeWidth={2.5} />}
      open={open}
      onToggle={() => setOpen((o) => !o)}
      onHoverChange={(hovering) => {
        if (hovering) setOpen(true);
        else if (!focused.current) setOpen(false);
      }}
      tabClass="bg-good"
      panelClass="border-good-dark bg-good-soft"
      panelWidthClass="w-64"
      badge={recoupCents > 0}
    >
      <div className="flex w-56 flex-none flex-col gap-1.5 p-3">
        <label htmlFor="recoup-amount" className="text-xs font-semibold text-good-dark">
          Got some of this back? Only the rest counts against the category.
        </label>
        <div className="flex items-center gap-1.5">
          <span className="font-display text-base font-extrabold text-ink">$</span>
          <DollarInput
            id="recoup-amount"
            name="recoup"
            min="0"
            placeholder="0.00"
            value={value}
            onValueChange={onValueChange}
            onFocus={() => {
              focused.current = true;
              setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            onBlur={() => {
              focused.current = false;
              void onSave(value).then((ok) => {
                if (ok) setOpen(false);
              });
            }}
            className="w-full rounded-xl border-2 border-line bg-surface px-2 py-1.5 text-sm font-semibold text-ink"
          />
        </div>
        {/*
          Presets: Half (rounded down to a whole cent, so the recoup never
          exceeds the charge) and Full (nothing counts against the category).
          mouseDown is prevented so pressing one doesn't blur the field first
          and save the old number on its way out.
        */}
        <div className="flex gap-1.5">
          {(
            [
              { label: "Half", cents: Math.floor(chargeCents / 2) },
              { label: "Full", cents: chargeCents },
            ] as const
          ).map((preset) => (
            <button
              key={preset.label}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const amount = centsToDollarString(preset.cents);
                onValueChange(amount);
                void onSave(amount).then((ok) => {
                  if (ok) setOpen(false);
                });
              }}
              className={`btn btn-sm flex-1 ${
                recoupCents === preset.cents ? "btn-primary" : "btn-secondary"
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>
        {error && <p className="text-xs font-semibold text-danger">{error}</p>}
      </div>
    </SideTab>
  );
}

/**
 * Exclude: one-off spending (a wedding, a move, a medical event) taken out of
 * the budget entirely. It needs a deliberate second press inside the opened
 * panel, since the row leaves the queue and there is no one-tap way back (see
 * excludeTransaction.ts).
 */
function ExcludeTab({ onExclude }: { onExclude: () => void }) {
  const [open, setOpen] = useState(false);

  return (
    <SideTab
      label="Exclude"
      icon={<Ban size={16} strokeWidth={2.5} />}
      open={open}
      onToggle={() => setOpen((o) => !o)}
      onHoverChange={setOpen}
      tabClass="bg-accent"
      panelClass="border-accent-dark bg-accent-soft"
      panelWidthClass="w-64"
    >
      <div className="flex w-56 flex-none flex-col gap-2 p-3">
        <p className="text-xs font-semibold text-accent-dark">
          One-off spending, like a wedding or a move? Take it out of the budget. It won&apos;t count
          toward any category.
        </p>
        <button type="button" onClick={onExclude} className="btn btn-primary btn-sm w-full">
          Exclude from budget
        </button>
      </div>
    </SideTab>
  );
}

/**
 * Watch: "alert me if this charges again" (docs/DESIGN.md section 10.7) - for a
 * subscription the household believes it cancelled and wants to be sure of. The
 * text to match is editable because the same merchant can arrive under
 * different descriptors; the default is the charge's first word. Once watching,
 * the panel offers to stop instead.
 */
function WatchTab({
  defaultPattern,
  watching,
  error,
  onWatch,
  onStop,
}: {
  defaultPattern: string;
  watching: { watchId: string; pattern: string } | null;
  error: string | null;
  onWatch: (pattern: string) => Promise<void>;
  onStop: (watchId: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [pattern, setPattern] = useState(defaultPattern);
  const [busy, setBusy] = useState(false);
  const focused = useRef(false);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  return (
    <SideTab
      label="Watch"
      icon={<BellRing size={16} strokeWidth={2.5} />}
      open={open}
      onToggle={() => setOpen((o) => !o)}
      onHoverChange={(hovering) => {
        if (hovering) setOpen(true);
        else if (!focused.current) setOpen(false);
      }}
      tabClass="bg-cat-blue"
      panelClass="border-cat-blue bg-cat-blue-soft"
      panelWidthClass="w-64"
      badge={watching !== null}
    >
      <div className="flex w-56 flex-none flex-col gap-2 p-3">
        {watching ? (
          <>
            <p className="text-xs font-semibold text-ink">
              Watching: <span className="font-extrabold">{watching.pattern}</span>. An alert appears if it charges again.
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(() => onStop(watching.watchId))}
              className="btn btn-secondary btn-sm w-full"
            >
              Stop watching
            </button>
          </>
        ) : (
          <>
            <label htmlFor="watch-pattern" className="text-xs font-semibold text-ink">
              Not sure it&apos;s cancelled? Get an alert if a charge containing this shows up again:
            </label>
            <input
              id="watch-pattern"
              type="text"
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              onFocus={() => {
                focused.current = true;
                setOpen(true);
              }}
              onBlur={() => {
                focused.current = false;
              }}
              className="w-full rounded-xl border-2 border-line bg-surface px-2 py-1.5 text-sm font-semibold uppercase text-ink"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(() => onWatch(pattern))}
              className="btn btn-primary btn-sm w-full"
            >
              Alert me if charged again
            </button>
          </>
        )}
        {error && <p className="text-xs font-semibold text-danger">{error}</p>}
      </div>
    </SideTab>
  );
}
