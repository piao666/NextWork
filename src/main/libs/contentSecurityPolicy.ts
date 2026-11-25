export interface MainApplicationDocumentRequest {
  applicationUrl: string;
  requestedUrl: string;
  resourceType: string;
}

export function isMainApplicationDocument({
  applicationUrl,
  requestedUrl,
  resourceType,
}: MainApplicationDocumentRequest): boolean {
  if (resourceType !== 'mainFrame') return false;

  try {
    const applicationDocumentUrl = new URL(applicationUrl);
    const requestedDocumentUrl = new URL(requestedUrl);
    return requestedDocumentUrl.protocol === applicationDocumentUrl.protocol
      && requestedDocumentUrl.host === applicationDocumentUrl.host
      && requestedDocumentUrl.pathname === applicationDocumentUrl.pathname;
  } catch {
    return false;
  }
}
