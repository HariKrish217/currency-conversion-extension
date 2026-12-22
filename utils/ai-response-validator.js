/**
 * Safe parsing and validation helpers for Ollama JSON responses.
 */

/**
 * Extracts and parses a JSON object or array from raw LLM text.
 * Handles markdown ```json code fences and surrounding prose.
 *
 * @param {string} rawText
 * @returns {{ ok: true, value: any } | { ok: false, error: string }}
 */
export function extractJSON(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    return { ok: false, error: "Empty AI response." };
  }

  let cleaned = rawText.trim();

  // Strip ```json ... ``` fences if present
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  // Try direct parse first
  try {
    return { ok: true, value: JSON.parse(cleaned) };
  } catch {
    // Fall through to bracket slicing
  }

  // Find outermost JSON object or array
  const objStart = cleaned.indexOf("{");
  const arrStart = cleaned.indexOf("[");
  const start =
    objStart === -1
      ? arrStart
      : arrStart === -1
        ? objStart
        : Math.min(objStart, arrStart);

  if (start === -1) {
    return { ok: false, error: "No JSON object or array found in AI response." };
  }

  const endChar = cleaned[start] === "{" ? "}" : "]";
  const end = cleaned.lastIndexOf(endChar);

  if (end <= start) {
    return { ok: false, error: "Malformed JSON boundaries in AI response." };
  }

  try {
    const slice = cleaned.slice(start, end + 1);
    return { ok: true, value: JSON.parse(slice) };
  } catch (err) {
    return { ok: false, error: `Invalid JSON: ${err.message}` };
  }
}

/**
 * Validates that an object matches required field types.
 *
 * @param {unknown} value
 * @param {Record<string, "string" | "number" | "boolean" | "object" | "array">} schema
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateSchema(value, schema) {
  const errors = [];

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { valid: false, errors: ["Expected a JSON object."] };
  }

  for (const [key, expectedType] of Object.entries(schema)) {
    const field = value[key];
    if (expectedType === "array") {
      if (!Array.isArray(field)) {
        errors.push(`Field "${key}" must be an array.`);
      }
    } else if (typeof field !== expectedType) {
      errors.push(`Field "${key}" must be of type ${expectedType}.`);
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Extracts assistant message content from an Ollama /api/chat response payload.
 *
 * @param {any} payload
 * @returns {{ ok: true, content: string } | { ok: false, error: string }}
 */
export function validateOllamaChatResponse(payload) {
  if (!payload || typeof payload !== "object") {
    return { ok: false, error: "Invalid Ollama response payload." };
  }

  const content = payload.message?.content ?? payload.response;
  if (typeof content !== "string") {
    return { ok: false, error: "Ollama response missing message content." };
  }

  return { ok: true, content: content.trim() };
}
