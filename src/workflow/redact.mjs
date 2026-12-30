export function redactTokens(text) {
  if (text == null) return text;
  return String(text).replace(/\b(ghp_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|squ_[A-Za-z0-9_]+|Bearer [A-Za-z0-9_]+)\b/g, '[redacted]');
}
