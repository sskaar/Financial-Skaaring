"use client";

/**
 * A dollar-amount <input type="number"> used across Budget/Funds forms.
 * `step="5"` so every native increment mechanism (arrow keys, the spinner
 * buttons, mouse wheel where a browser supports it) moves by $5 by default —
 * a plain keydown-only override (this component's first version) missed
 * spinner-button clicks and wheel scroll entirely, since those don't fire a
 * keydown event at all; setting the real `step` attribute is what makes ALL
 * of them behave consistently, natively, with no JS needed for the stepping
 * itself. Typing a more specific value directly (including cents, if you
 * want one) still works exactly as typed and submits verbatim — nothing
 * here rounds or coerces it. Wrapping <form>s need `noValidate` so a typed
 * value that isn't an exact multiple of the $5 step (e.g. "137") isn't
 * blocked by the browser's native step-mismatch validation.
 *
 * Works both uncontrolled (pass `defaultValue`, like a plain <input>) and
 * controlled (pass `value` + `onValueChange`, e.g. NewFundForm's target ->
 * monthly-contribution auto-default).
 */
import type { ChangeEvent, FocusEventHandler, KeyboardEventHandler } from "react";

export function DollarInput({
  name,
  id,
  required,
  min,
  placeholder,
  className,
  defaultValue,
  value,
  onValueChange,
  onFocus,
  onBlur,
  onKeyDown,
}: {
  name: string;
  id?: string;
  required?: boolean;
  min?: string;
  placeholder?: string;
  className?: string;
  defaultValue?: string;
  value?: string;
  onValueChange?: (value: string) => void;
  onFocus?: FocusEventHandler<HTMLInputElement>;
  onBlur?: FocusEventHandler<HTMLInputElement>;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
}) {
  const isControlled = value !== undefined;

  function handleChange(e: ChangeEvent<HTMLInputElement>) {
    onValueChange?.(e.target.value);
  }

  return (
    <input
      type="number"
      inputMode="decimal"
      step="5"
      name={name}
      id={id}
      required={required}
      min={min}
      placeholder={placeholder}
      defaultValue={isControlled ? undefined : defaultValue}
      value={isControlled ? value : undefined}
      onChange={isControlled ? handleChange : undefined}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      className={className}
    />
  );
}
