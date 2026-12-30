export type { NumericParams } from '../validate';

export interface AdapterResult {
  /** Payload passed to env.AI.run: JSON object or `{ multipart: { body, contentType } }`. */
  inputs: unknown;
  /** Output dimensions reported to the client, or null when the model does not take them. */
  width: number | null;
  height: number | null;
}
