/**
 * Readable text for a failed API call. apiFetch throws "API error 400: <body>", where the
 * body is { error: "text" } or a list of validation issues.
 */
export function errorText(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  const message = err instanceof Error ? err.message : String(err ?? '');
  const match = /^API error (\d+): ([\s\S]*)$/.exec(message);
  if (!match) return message || fallback;
  try {
    const { error } = JSON.parse(match[2] ?? '') as {
      error?: string | { issues?: { message: string; path?: (string | number)[] }[] };
    };
    if (typeof error === 'string') return error;
    const issues = error?.issues ?? [];
    if (issues.length) return issues.map((i) => [i.path?.join('.'), i.message].filter(Boolean).join(': ')).join('. ');
  } catch {
    // The body was not JSON.
  }
  return `${fallback} (${match[1]})`;
}
