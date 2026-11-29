/**
 * The conversation text settings (#124) an element is rendered with: those of the nearest region carrying them
 * (globals.css sizes and sets its text from them: the Ask screen and the Settings preview); null anywhere else.
 */
export function chatTextOf(element: Element): { size: string | null; font: string | null } | null {
  const scope = element.closest("[data-chat-size]");
  return scope && { size: scope.getAttribute("data-chat-size"), font: scope.getAttribute("data-chat-font") };
}
