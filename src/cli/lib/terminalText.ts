/**
 * Text from outside, made safe to print to a terminal.
 *
 * Onion page titles and model output can carry escape sequences once HTML
 * entities are decoded (`&#27;` is ESC): an OSC 52 sequence writes the
 * operator's clipboard, others retitle the window or clear the screen. Every
 * C0 and C1 control character except newline and tab is dropped.
 */
export function safeTerminalText(value: unknown): string {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
}
