/**
 * FundIconKey -> lucide-react component. Kept separate from
 * src/server/budget/fundIcons.ts (which only exports the plain string keys)
 * so that module stays importable from pure server code without pulling in
 * a view-layer icon library.
 */
import {
  Baby,
  Bike,
  Camera,
  Car,
  Cat,
  Dog,
  Gift,
  GraduationCap,
  Heart,
  Home,
  PartyPopper,
  PiggyBank,
  Plane,
  Umbrella,
  type LucideIcon,
} from "lucide-react";
import type { FundIconKey } from "@/server/budget/fundIcons";

export const FUND_ICON_COMPONENTS: Record<FundIconKey, LucideIcon> = {
  gift: Gift,
  dog: Dog,
  cat: Cat,
  baby: Baby,
  car: Car,
  plane: Plane,
  home: Home,
  heart: Heart,
  graduationCap: GraduationCap,
  umbrella: Umbrella,
  piggyBank: PiggyBank,
  partyPopper: PartyPopper,
  bike: Bike,
  camera: Camera,
};

export const FUND_ICON_LABELS: Record<FundIconKey, string> = {
  gift: "Gift",
  dog: "Dog",
  cat: "Cat",
  baby: "Baby",
  car: "Car",
  plane: "Plane",
  home: "Home",
  heart: "Heart",
  graduationCap: "Education",
  umbrella: "Rainy day",
  piggyBank: "Savings",
  partyPopper: "Celebration",
  bike: "Bike",
  camera: "Camera",
};
