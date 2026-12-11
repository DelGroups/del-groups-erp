// Renders the small part of Go templates that docs/email-templates uses (Supabase renders the real ones):
// {{ .Field }}, {{ $var }}, $var := / = "text" or printf "%v" .Data.locale, if / else if / else / end with eq, ne, and.

function evaluate(expr, data, vars) {
  const tokens = expr.match(/"(?:\\.|[^"\\])*"|[()]|[^\s()]+/g) ?? [];
  let i = 0;
  const term = () => {
    const token = tokens[i++];
    if (token === "(") {
      const value = call();
      if (tokens[i++] !== ")") throw new Error(`missing ) in: ${expr}`);
      return value;
    }
    if (token?.startsWith('"')) return JSON.parse(token);
    if (token?.startsWith("$")) {
      if (!(token in vars)) throw new Error(`unknown variable ${token}`);
      return vars[token];
    }
    if (token?.startsWith(".")) return token.slice(1).split(".").reduce((value, key) => value?.[key], data);
    throw new Error(`unexpected "${token}" in: ${expr}`);
  };
  const call = () => {
    const name = tokens[i];
    if (!["eq", "ne", "and", "printf"].includes(name)) return term();
    i += 1;
    const args = [];
    while (i < tokens.length && tokens[i] !== ")") args.push(term());
    if (name === "eq") return args[0] === args[1];
    if (name === "ne") return args[0] !== args[1];
    if (name === "and") return args.every(Boolean);
    return args[0].replace("%v", args[1] === undefined ? "<nil>" : String(args[1]));
  };
  const value = call();
  if (i !== tokens.length) throw new Error(`unexpected "${tokens[i]}" in: ${expr}`);
  return value;
}

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&#34;", "'": "&#39;" })[c]);

export function renderGoTemplate(source, data, { html = true } = {}) {
  const vars = {};
  const stack = []; // one per open if: { on, done, parent }
  const active = () => stack.every((frame) => frame.on);
  let out = "";
  let trimNext = false;

  for (const part of source.split(/(\{\{[\s\S]*?\}\})/)) {
    if (!part.startsWith("{{")) {
      const text = trimNext ? part.trimStart() : part;
      trimNext = false;
      if (active()) out += text;
      continue;
    }
    if (part.startsWith("{{- ")) out = out.trimEnd();
    trimNext = part.endsWith(" -}}");
    const expr = part.replace(/^\{\{-?/, "").replace(/-?\}\}$/, "").trim();
    const assign = /^(\$\w+)\s*(:?=)\s*([\s\S]+)$/.exec(expr);

    if (expr.startsWith("if ")) {
      const outer = active();
      const on = outer && Boolean(evaluate(expr.slice(3), data, vars));
      stack.push({ on, done: on || !outer });
    } else if (expr === "else" || expr.startsWith("else if ")) {
      const frame = stack.at(-1);
      frame.on = !frame.done && (expr === "else" || Boolean(evaluate(expr.slice(8), data, vars)));
      frame.done ||= frame.on;
    } else if (expr === "end") {
      if (!stack.pop()) throw new Error("end without if");
    } else if (assign) {
      const [, name, op, value] = assign;
      if (op === "=" && !(name in vars)) throw new Error(`${name} assigned before it is declared`);
      if (active()) vars[name] = evaluate(value, data, vars);
    } else if (active()) {
      const value = evaluate(expr, data, vars);
      out += html ? escapeHtml(value) : value;
    }
  }
  if (stack.length) throw new Error("if without end");
  return out;
}
