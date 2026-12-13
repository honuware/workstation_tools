// What the page shows, as plain functions: page.html calls them, and view.test.ts tests them.

/** The list's values as the page's list items. */
export function itemsHtml(values) {
  return values.map((v) => `<li>${v}</li>`).join('');
}

/** Turns the box's text into a number, or null when it isn't one. */
export function readValue(text) {
  const n = Number(String(text).trim());
  return String(text).trim() !== '' && Number.isFinite(n) ? n : null;
}
