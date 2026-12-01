// The text size chosen in Settings: every size in the app is in rem, so one root size scales words, controls and the
// room around them together. Kept in this browser only, like the language.
export const TEXT_SIZES = ["standard", "large", "larger"] as const;
export type TextSize = (typeof TEXT_SIZES)[number];
const STORAGE_KEY = "textSize";

export function storedTextSize(): TextSize {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if ((TEXT_SIZES as readonly string[]).includes(v ?? "")) return v as TextSize;
  } catch {}
  return "standard";
}

export function applyTextSize(size: TextSize, store = false) {
  if (size === "standard") delete document.documentElement.dataset.textSize;
  else document.documentElement.dataset.textSize = size;
  if (!store) return;
  try {
    localStorage.setItem(STORAGE_KEY, size);
  } catch {}
}
