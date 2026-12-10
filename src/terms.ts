import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

export const TERMS_FILE = path.join(import.meta.dirname, '../data/terms.json');

export const CATEGORIES = [
  'cardiology',
  'neurology',
  'pulmonology',
  'gastroenterology',
  'hematology',
  'infectious disease',
  'pharmacology',
  'laboratory',
  'imaging',
  'procedures',
] as const;

const text = z.string().trim().min(1);

// Field names stay snake_case, as in the JSON and the database columns, so
// there is no mapping layer between the three.
export const termSchema = z.strictObject({
  // Upper-case letters and digits, with an optional suffix after a hyphen:
  // "VRS", "PFX-30", "CSD-A".
  acronym: z.string().regex(/^[A-Z][A-Z0-9]{1,5}(-[A-Z0-9]{1,2})?$/, 'acronym must look like ABC or ABC-1'),
  full_name: text,
  category: z.enum(CATEGORIES),
  definition: text.min(40, 'definition is too short to be useful for retrieval'),
  usage_example: text,
});

export type Term = z.infer<typeof termSchema>;

export const termsSchema = z.array(termSchema).superRefine((terms, ctx) => {
  const seen = new Map<string, number>();
  terms.forEach((term, index) => {
    const key = term.acronym.toUpperCase();
    const first = seen.get(key);
    if (first === undefined) {
      seen.set(key, index);
    } else {
      ctx.addIssue({
        code: 'custom',
        path: [index, 'acronym'],
        message: `duplicate acronym "${term.acronym}" (first seen at index ${first})`,
      });
    }
  });
});

/** Parses and validates a list of terms, throwing a readable error on the first bad file. */
export function parseTerms(input: unknown): Term[] {
  const result = termsSchema.safeParse(input);
  if (!result.success) {
    throw new Error(`Invalid terms dataset:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export async function loadTerms(file: string = TERMS_FILE): Promise<Term[]> {
  return parseTerms(JSON.parse(await readFile(file, 'utf8')));
}
