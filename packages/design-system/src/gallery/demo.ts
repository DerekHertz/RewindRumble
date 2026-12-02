import type { ToyColorId, ToyHatId } from "@rewind-rumble/protocol";

export interface DemoPlayer {
  id: string;
  name: string;
  color: ToyColorId;
  hat: ToyHatId;
}

export const FAMILY: DemoPlayer[] = [
  { id: "jo", name: "Grandma Jo", color: "lavender", hat: "crown" },
  { id: "lou", name: "Grandpa Lou", color: "sky", hat: "beanie" },
  { id: "mom", name: "Mom", color: "coral", hat: "sunglasses" },
  { id: "dad", name: "Dad", color: "mint", hat: "chef" },
  { id: "bee", name: "Aunt Bee", color: "berry", hat: "party" },
  { id: "ray", name: "Uncle Ray", color: "tangerine", hat: "cone" },
  { id: "maya", name: "Maya", color: "sunbeam", hat: "cat-ears" },
  { id: "leo", name: "Leo", color: "peach", hat: "none" },
  { id: "sam", name: "Cousin Sam", color: "sky", hat: "party" },
  { id: "pearl", name: "Nana Pearl", color: "mint", hat: "crown" },
];

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (h: string) => {
  const [r, g, b] = hex(h).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG contrast ratio between two hex colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

export function contrastGrade(ratio: number): string {
  if (ratio >= 7) return "AAA";
  if (ratio >= 4.5) return "AA";
  if (ratio >= 3) return "AA large";
  return "fail";
}
