/** Collapse one log detail to a single bounded line shared by runner log sites. */
export function oneLine(text: string, max = 240): string {
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}
