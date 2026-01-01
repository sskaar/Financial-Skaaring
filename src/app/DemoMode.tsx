"use client";

/**
 * Demo mode: blurs every number in the app so the screen can be shown to other people.
 *
 * It works on the rendered page, not on the data, so it covers every screen, chart label,
 * tooltip and input without each one needing to know about it. Any element whose own text
 * (or input value) contains a digit gets a `data-demo-blur` attribute, and CSS blurs those
 * while `<html data-demo="on">`.
 *
 * Calendar dates ("Nov 15", "November 2026", "Day 15 of 30", the day numbers on the income
 * calendar) are not financial, so they are left readable: an element whose only digits are
 * part of a date is not marked, and `data-demo-keep` opts an element out explicitly.
 *
 * Elements are marked rather than their text being rewrapped in spans, because React owns
 * the text nodes: moving them would break its later updates. A data attribute is something
 * React never touches.
 *
 * Safari (every iPhone browser) does not apply CSS `filter: blur()` to elements INSIDE an SVG, so
 * chart labels and tooltips-in-SVG stayed sharp on phones. It does honor a referenced SVG filter
 * (`filter: url(#demo-blur)`), so the SVG elements use the filter defined below instead.
 *
 * A MutationObserver keeps new content (client navigation, chart tooltips, live updates)
 * covered before it is painted. The on/off choice is remembered in localStorage and
 * shared with the Demo button through a window event.
 */
import { useEffect } from "react";

export const DEMO_STORAGE_KEY = "demo-mode";
export const DEMO_EVENT = "demo-mode-change";

const DIGIT = /\d/;
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA"]);
const VALUE_INPUT_TYPES = new Set(["text", "number", "tel", "search", "email", "url", ""]);

const MONTH = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?`;
/** Text that is only a calendar date or month progress, none of it money. Removed before looking for digits. */
const DATE_PATTERNS = new RegExp(
  [
    String.raw`\b${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b`, // Nov 15, November 15, 2026
    String.raw`\b${MONTH},?\s+\d{4}\b`, // November 2026
    String.raw`\b\d{1,2}/\d{1,2}(?:/\d{2,4})?\b`, // 11/15/2026
    String.raw`\b\d{4}-\d{2}-\d{2}\b`, // 2026-11-15
    String.raw`\bDay\s+\d+\s+of\s+\d+\b`, // Day 15 of 30
    String.raw`\b\d+%\s+through the month\b`,
  ].join("|"),
  "gi",
);

/** Does this text contain a number that is not part of a calendar date? */
export function hasNonDateDigits(text: string): boolean {
  return DIGIT.test(text.replace(DATE_PATTERNS, " "));
}

function hasDigits(el: Element): boolean {
  if (el instanceof HTMLInputElement) {
    return VALUE_INPUT_TYPES.has(el.type) && DIGIT.test(el.value);
  }
  // React splits "Nov {day}" into several text nodes, so judge the element's own text as a whole.
  let own = "";
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) own += node.nodeValue ?? "";
  }
  return hasNonDateDigits(own);
}

function evaluate(el: Element): void {
  if (SKIP_TAGS.has(el.tagName)) return;
  if (el.hasAttribute("data-demo-keep")) {
    el.removeAttribute("data-demo-blur");
    return;
  }
  if (hasDigits(el)) el.setAttribute("data-demo-blur", "");
  else el.removeAttribute("data-demo-blur");
}

function scan(root: Node): void {
  if (root.nodeType === Node.ELEMENT_NODE) {
    const el = root as Element;
    evaluate(el);
    el.querySelectorAll("*").forEach(evaluate);
  } else if (root.nodeType === Node.TEXT_NODE && root.parentElement) {
    evaluate(root.parentElement);
  }
}

export function DemoMode() {
  useEffect(() => {
    const html = document.documentElement;
    let observer: MutationObserver | null = null;

    const onInput = (e: Event) => {
      if (e.target instanceof Element) evaluate(e.target);
    };

    function turnOn() {
      html.dataset.demo = "on";
      scan(document.body);
      observer?.disconnect();
      observer = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (m.type === "childList") {
            m.addedNodes.forEach(scan);
            if (m.target.nodeType === Node.ELEMENT_NODE) evaluate(m.target as Element);
          } else if (m.type === "characterData") {
            scan(m.target);
          } else if (m.target instanceof Element) {
            evaluate(m.target);
          }
        }
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["value"],
      });
      document.addEventListener("input", onInput, true);
      document.addEventListener("change", onInput, true);
      // Until this point the page is hidden (see globals.css), so no real number is ever shown.
      html.dataset.demoReady = "1";
    }

    function turnOff() {
      observer?.disconnect();
      observer = null;
      document.removeEventListener("input", onInput, true);
      document.removeEventListener("change", onInput, true);
      document.querySelectorAll("[data-demo-blur]").forEach((el) => el.removeAttribute("data-demo-blur"));
      delete html.dataset.demo;
      delete html.dataset.demoReady;
    }

    function sync() {
      let on = false;
      try {
        on = window.localStorage.getItem(DEMO_STORAGE_KEY) === "1";
      } catch {
        // Storage unavailable: demo mode simply stays off.
      }
      if (on) turnOn();
      else turnOff();
    }

    sync();
    window.addEventListener(DEMO_EVENT, sync);
    return () => {
      window.removeEventListener(DEMO_EVENT, sync);
      turnOff();
    };
  }, []);

  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: "absolute" }}>
      <defs>
        {/* A roomy region so the blur is not clipped to a small text box. */}
        <filter id="demo-blur" x="-30%" y="-60%" width="160%" height="220%" colorInterpolationFilters="sRGB">
          <feGaussianBlur stdDeviation="4" />
        </filter>
      </defs>
    </svg>
  );
}
