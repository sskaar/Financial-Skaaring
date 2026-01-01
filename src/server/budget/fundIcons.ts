/**
 * Curated Fund icon keys (docs/DESIGN.md §10.x). Kept as plain string keys
 * (not lucide-react components) so this stays importable from pure server
 * code -- the client-side key -> component mapping lives in
 * src/app/funds/iconMap.tsx instead.
 */
import { z } from "zod";

export const FUND_ICON_KEYS = [
  "gift",
  "dog",
  "cat",
  "baby",
  "car",
  "plane",
  "home",
  "heart",
  "graduationCap",
  "umbrella",
  "piggyBank",
  "partyPopper",
  "bike",
  "camera",
] as const;

export type FundIconKey = (typeof FUND_ICON_KEYS)[number];

export const fundIconKeySchema = z.enum(FUND_ICON_KEYS);
