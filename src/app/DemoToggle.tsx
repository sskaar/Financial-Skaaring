"use client";

/** The Demo button beside Refresh: switches demo mode (every number blurred) on and off. See DemoMode.tsx. */
import { Eye, EyeOff } from "lucide-react";
import { useEffect, useState } from "react";
import { DEMO_EVENT, DEMO_STORAGE_KEY } from "./DemoMode";

export function DemoToggle() {
  const [on, setOn] = useState(false);

  useEffect(() => {
    const read = () => {
      try {
        setOn(window.localStorage.getItem(DEMO_STORAGE_KEY) === "1");
      } catch {
        setOn(false);
      }
    };
    read();
    window.addEventListener(DEMO_EVENT, read);
    return () => window.removeEventListener(DEMO_EVENT, read);
  }, []);

  function toggle() {
    const next = !on;
    try {
      window.localStorage.setItem(DEMO_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // Storage unavailable: nothing to persist.
    }
    window.dispatchEvent(new Event(DEMO_EVENT));
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={on}
      className={`btn btn-sm shrink-0 ${on ? "btn-primary" : "btn-secondary"}`}
    >
      {on ? <EyeOff size={15} strokeWidth={2.5} /> : <Eye size={15} strokeWidth={2.5} />}
      Demo
    </button>
  );
}
