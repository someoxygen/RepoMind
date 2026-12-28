/** Indexed paths never contain control characters (archive rules); a NUL would also make Postgres throw. */
export const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
