import type { Json } from "@/types/supabase.generated";

/**
 * A value as the JSON an RPC receives. supabase-js sends RPC arguments through JSON.stringify,
 * so this round trip changes nothing on the wire (undefined keys drop out, dates become strings);
 * it only gives typed app objects (interfaces, Record<string, unknown>) the Json type a jsonb
 * argument needs.
 */
export function toJson(value: unknown): Json {
  if (value === undefined) return null;
  const json: Json = JSON.parse(JSON.stringify(value));
  return json;
}
