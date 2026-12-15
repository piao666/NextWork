/**
 * Extract fillable PDF form values (Mike's lib/pdfText.ts extractFormFields).
 * Password fields are never surfaced; radio widgets only report the selected export value.
 */
const PDF_FIELD_FLAG_RADIO = 1 << 15;
const PDF_FIELD_FLAG_PUSHBUTTON = 1 << 16;
const PDF_FIELD_FLAG_PASSWORD = 1 << 13;

export interface ExtractedPdfFormField {
  name: string;
  value: string;
}

type LooseAnnotation = Record<string, unknown>;

function asRecord(value: unknown): LooseAnnotation | undefined {
  return typeof value === 'object' && value !== null ? value as LooseAnnotation : undefined;
}

function scalarText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

function formValueText(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    const parts = value.map(scalarText).filter((part): part is string => part !== undefined);
    return parts.length > 0 ? parts.join(', ') : undefined;
  }
  return scalarText(value);
}

function fieldFlagsOf(annotation: LooseAnnotation): number {
  const flags = annotation.fieldFlags;
  return typeof flags === 'number' && Number.isFinite(flags) ? flags : 0;
}

function fieldNameOf(annotation: LooseAnnotation): string | undefined {
  return scalarText(annotation.fieldName) ?? scalarText(annotation.alternativeText);
}

function isPasswordField(annotation: LooseAnnotation): boolean {
  if (annotation.password === true) return true;
  return (fieldFlagsOf(annotation) & PDF_FIELD_FLAG_PASSWORD) !== 0;
}

function isPushButton(annotation: LooseAnnotation): boolean {
  return (fieldFlagsOf(annotation) & PDF_FIELD_FLAG_PUSHBUTTON) !== 0;
}

function isRadioWidget(annotation: LooseAnnotation): boolean {
  return annotation.radioButton === true || (fieldFlagsOf(annotation) & PDF_FIELD_FLAG_RADIO) !== 0;
}

function radioSelection(annotation: LooseAnnotation): string | undefined {
  const fieldValue = formValueText(annotation.fieldValue);
  if (fieldValue === undefined) return undefined;
  const buttonValue = formValueText(annotation.buttonValue) ?? formValueText(annotation.exportValue);
  if (buttonValue !== undefined && buttonValue !== fieldValue) return undefined;
  return fieldValue;
}

/**
 * Convert pdf.js annotations to plain `name: value` entries, in annotation order.
 * Non-widget annotations, unnamed fields, password fields and push buttons are skipped.
 */
export function extractPdfFormFields(annotations: readonly unknown[]): ExtractedPdfFormField[] {
  const fields: ExtractedPdfFormField[] = [];
  const seen = new Set<string>();
  for (const raw of annotations) {
    const annotation = asRecord(raw);
    if (!annotation) continue;
    if (annotation.subtype !== undefined && annotation.subtype !== 'Widget') continue;
    const name = fieldNameOf(annotation);
    if (!name) continue;
    if (isPasswordField(annotation) || isPushButton(annotation)) continue;
    const value = isRadioWidget(annotation) ? radioSelection(annotation) : formValueText(annotation.fieldValue);
    if (value === undefined) continue;
    const key = `${name}\u0000${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    fields.push({ name, value });
  }
  return fields;
}
