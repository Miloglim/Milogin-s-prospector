const PERSONALIZATION_VARIABLE = /\{\{\s*[a-zA-Z_.]+\s*\}\}/;

/** BCC shares one rendered message across recipients, so tokenized content is unsafe. */
export function hasPersonalizationVariables(...values: Array<string | null | undefined>): boolean {
  return values.some(value => !!value && PERSONALIZATION_VARIABLE.test(value));
}
