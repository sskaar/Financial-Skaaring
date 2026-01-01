"use client";

/** The app's on/off switch. State is carried by the control alone; the caller supplies the visible label. */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Accessible name. */
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full border-2 transition-colors disabled:opacity-50 motion-reduce:transition-none ${
        checked ? "border-accent bg-accent" : "border-line bg-surface-2"
      }`}
    >
      <span
        className={`h-4 w-4 rounded-full bg-card transition-transform motion-reduce:transition-none ${
          checked ? "translate-x-[22px]" : "translate-x-[2px]"
        }`}
      />
    </button>
  );
}
