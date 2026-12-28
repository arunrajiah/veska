export interface DocumentTemplate {
  id: string;
  name: string;
  type: string;
  description: string | null;
  variables: { name: string; label: string }[];
  htmlBody: string;
  createdAt: string;
}

export interface RenderedDocument {
  id: string;
  name: string;
  htmlOutput: string;
  createdAt: string;
}

/** Prints a document from a hidden frame in which the document's own scripts cannot run. */
export function printHtml(html: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.style.position = 'fixed';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  frame.srcdoc = html;
  frame.onload = () => {
    if (!frame.contentWindow) return;
    frame.contentWindow.onafterprint = () => frame.remove();
    frame.contentWindow.print();
  };
  document.body.appendChild(frame);
}

/** The readable reason a request failed. */
export async function errorOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string | { issues?: { path?: (string | number)[]; message?: string }[] };
  };
  if (typeof body.error === 'string') return body.error;
  const issue = body.error?.issues?.[0];
  if (issue?.message) return `${String(issue.path?.at(-1) ?? 'Form')}: ${issue.message}`;
  return `Something went wrong (${res.status}). Please try again.`;
}
