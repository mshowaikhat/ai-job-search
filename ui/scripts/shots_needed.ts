// Which screenshot states a change needs, worked out from the code (shots.ts --changed), never by judgment.
//
// A change is the difference between two git trees, a base and a head (the working tree is written as a tree first).
// Each changed file is cut into units: a TypeScript file into its top-level statements, with each entry of the records
// that name states (shots.ts), kinds of made-up user (scenarios.ts) or message keys (src/messages) a unit of its own; a
// CSS file into its rules. A unit has changed when its tokens differ, so a comment or a reflow changes nothing, and a
// type changes nothing at run time. A changed unit reaches what reads it: the statements in its file that name it, the
// files that import it, the code that names a CSS class or a message key of it, the file that loads it as a worker or
// a font. Where that ends says what to shoot:
//   - a screen's own component (SCREEN_ENTRY): the states that open that screen (a state's path, and its `opens`);
//   - the app's root (src/main.tsx), or a file every page loads (EVERY_PAGE): every state;
//   - a state's entry in shots.ts: that state; a made-up user's entry in scenarios.ts: the states of that kind;
//   - what serves the made-up users (scenarios.ts, fixture_workspace.ts) outside their entries: every state.
// The server, the tests and every other script reach no state; nor does the screenshot tool's own machinery (how a shot
// is taken, planned or recorded: the runner in shots.ts, this planner, its record, the page checks), which changes no
// screen and is proven by its tests. The plan names the changed units it exempted that way (machineryOf).
import { posix } from "node:path";
import { tmpdir } from "node:os";
import { rmSync } from "node:fs";
import ts from "typescript";

// ---------------------------------------------------------------- what the rule declares

// The component each screen renders (src/App.tsx picks one by the path's screen). A test checks App imports each.
export const SCREEN_ENTRY: Record<string, string> = {
  inbox: "ui/src/inbox/Inbox.tsx",
  tracker: "ui/src/tracker/Tracker.tsx",
  companies: "ui/src/companies/Companies.tsx",
  preferences: "ui/src/prefs/Preferences.tsx",
  settings: "ui/src/settings/Settings.tsx",
};
const APP_ROOT = "ui/src/main.tsx";
const SHOTS_ROOT = "ui/scripts/shots.ts";
// What every page loads besides the app's own code.
export const EVERY_PAGE = (path: string) => path === "ui/index.html" || path === "ui/vite.config.ts" || path.startsWith("ui/public/");
// Choose what to shoot; draw nothing.
const PLANNER = new Set(["ui/scripts/shots_needed.ts", "ui/scripts/shots_record.ts"]);
// How a shot is taken, planned or recorded, whole files: the planner, and the checks a shot runs on the page (layout
// shift, overflow), which read the page and change nothing on it. See machineryOf for the rest of the machinery.
const MACHINERY_FILES = new Set([...PLANNER, "ui/scripts/shift.ts", "ui/scripts/overflow.ts"]);
// The paths a tree is read for.
const SCOPE = ["ui/src", "ui/scripts", "ui/index.html", "ui/vite.config.ts", "ui/public"];

// Records whose entries are units of their own, and what an entry stands for.
type Out = { state: string } | { kind: string } | { key: string } | { rule: string[][] } | { frames: string };
type Records = { out: "state" | "kind" | "key"; holds: (annotation: string) => boolean; exported?: boolean };
function recordsIn(path: string): Records | undefined {
  if (path === SHOTS_ROOT) return { out: "state", holds: (a) => a === "Record<string, Def>" };
  if (path === "ui/scripts/scenarios.ts") return { out: "kind", holds: (a) => a.includes("Record<ShotKind,") };
  if (/^ui\/src\/messages\/[a-z]+\/[^/]+\.ts$/.test(path)) return { out: "key", holds: () => true, exported: true };
  return undefined;
}

// ---------------------------------------------------------------- trees

export type Tree = { id: string; blobs: Map<string, string>; read(path: string): string | undefined };

function git(cwd: string, args: string[], env?: Record<string, string>, stdin?: Uint8Array): Buffer {
  const proc = Bun.spawnSync(["git", ...args], { cwd, stdin, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe", windowsHide: true });
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString().trim()}`);
  return proc.stdout;
}

export const repoRoot = (cwd: string) => git(cwd, ["rev-parse", "--show-toplevel"]).toString().trim();
export const commitOf = (root: string, ref: string) => git(root, ["rev-parse", "--verify", `${ref}^{commit}`]).toString().trim();
export const mergeBase = (root: string, a: string, b: string) => git(root, ["merge-base", a, b]).toString().trim();

const trees = new Map<string, Tree>();

// A git tree's files in SCOPE; text files are read in one batch.
export function gitTree(root: string, treeish: string): Tree {
  const id = git(root, ["rev-parse", "--verify", `${treeish}^{tree}`]).toString().trim();
  const known = trees.get(id);
  if (known) return known;
  const blobs = new Map<string, string>();
  for (const entry of git(root, ["ls-tree", "-r", "-z", id, "--", ...SCOPE]).toString().split("\0")) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry);
    if (m) blobs.set(m[2]!, m[1]!);
  }
  const textual = [...blobs].filter(([p]) => /\.(tsx?|css)$/.test(p));
  const texts = new Map<string, string>();
  const out = git(root, ["cat-file", "--batch"], undefined, new TextEncoder().encode(textual.map(([, sha]) => sha).join("\n") + "\n"));
  let at = 0;
  for (const [path] of textual) {
    const eol = out.indexOf(10, at);
    const size = Number(out.subarray(at, eol).toString().split(" ")[2]);
    texts.set(path, out.subarray(eol + 1, eol + 1 + size).toString("utf8"));
    at = eol + 1 + size + 1;
  }
  const tree: Tree = { id, blobs, read: (p) => texts.get(p) };
  trees.set(id, tree);
  return tree;
}

// The working tree as it is now (edits and new files not yet committed included), written as a git tree.
export function workingTree(root: string): Tree {
  const index = posix.join(tmpdir().replaceAll("\\", "/"), `shots-index-${process.pid}-${Date.now()}`);
  try {
    const env = { GIT_INDEX_FILE: index };
    git(root, ["read-tree", "HEAD"], env);
    git(root, ["add", "-A", "--", ...SCOPE], env);
    return gitTree(root, git(root, ["write-tree"], env).toString().trim());
  } finally {
    rmSync(index, { force: true });
  }
}

// ---------------------------------------------------------------- units

type Unit = {
  key: string;
  // Its tokens, comments and layout left out: two versions of a unit differ when this does.
  text: string;
  declares: string[];
  exported: string[];
  refs: Set<string>;
  // What its strings say, as whole words (class names, message keys) and as the start of a word built at run time.
  words: Set<string>;
  prefixes: string[];
  // Files it runs or shows whole: a worker, a font.
  loads: string[];
  typeOnly: boolean;
  // A statement that runs when its file loads, or a CSS statement that is not a rule.
  effect: boolean;
  out?: Out;
  // A statement that holds record entries (the states of shots.ts, say), though not the entries themselves.
  holds?: boolean;
};
type Import = { from: string; unit: string; locals: Map<string, string> };
type Module = { path: string; units: Map<string, Unit>; imports: Import[] };

const resolve = (from: string, spec: string, blobs: Map<string, string>) => {
  if (!spec.startsWith(".")) return undefined;
  const path = posix.normalize(posix.join(posix.dirname(from), spec.split("?")[0]!));
  return [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`].find((p) => blobs.has(p));
};

const unwrap = (e: ts.Expression): ts.Expression =>
  ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isParenthesizedExpression(e) ? unwrap(e.expression) : e;

const propName = (p: ts.ObjectLiteralElementLike) => {
  if (!(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isMethodDeclaration(p))) return undefined;
  return ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name) ? p.name.text : undefined;
};

// The record object literals inside one statement.
function recordLiterals(st: ts.Statement, rule: Records, sf: ts.SourceFile): ts.ObjectLiteralExpression[] {
  const found: ts.ObjectLiteralExpression[] = [];
  if (rule.exported) {
    const exported = ts.canHaveModifiers(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (exported && ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) if (d.initializer && ts.isObjectLiteralExpression(unwrap(d.initializer))) found.push(unwrap(d.initializer) as ts.ObjectLiteralExpression);
    }
    return found;
  }
  const visit = (n: ts.Node, returns: boolean) => {
    if (ts.isVariableDeclaration(n) && n.type && n.initializer && rule.holds(n.type.getText(sf)) && ts.isObjectLiteralExpression(unwrap(n.initializer))) {
      found.push(unwrap(n.initializer) as ts.ObjectLiteralExpression);
    }
    if (ts.isFunctionLike(n)) returns = !!n.type && rule.holds(n.type.getText(sf));
    if (returns && ts.isReturnStatement(n) && n.expression && ts.isObjectLiteralExpression(unwrap(n.expression))) found.push(unwrap(n.expression) as ts.ObjectLiteralExpression);
    n.forEachChild((c) => visit(c, returns));
  };
  visit(st, false);
  return found;
}

// An identifier that names something, not one that reads it.
function naming(id: ts.Identifier) {
  const p = id.parent;
  return (
    ((ts.isPropertyAccessExpression(p) || ts.isQualifiedName(p)) && (ts.isPropertyAccessExpression(p) ? p.name : p.right) === id)
    || ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertySignature(p) || ts.isPropertyDeclaration(p) || ts.isEnumMember(p)
      || ts.isGetAccessor(p) || ts.isSetAccessor(p) || ts.isJsxAttribute(p)) && p.name === id)
    || ((ts.isBindingElement(p) || ts.isImportSpecifier(p)) && p.propertyName === id)
  );
}

function addString(u: Pick<Unit, "words" | "prefixes">, s: string, openStart: boolean, openEnd: boolean) {
  const pieces = s.split(/\s+/);
  pieces.forEach((piece, i) => {
    if (!piece || (i === 0 && openStart)) return;
    const subs = piece.split(/[^\w-]+/);
    const last = i === pieces.length - 1 && openEnd;
    if (last && piece.length >= 3 && /[a-z]/i.test(piece)) u.prefixes.push(piece);
    else if (!last) u.words.add(piece);
    subs.forEach((sub, j) => {
      if (!sub) return;
      if (last && j === subs.length - 1) {
        if (sub.length >= 3) u.prefixes.push(sub);
      } else u.words.add(sub);
    });
  });
}

// What a node reads, says and loads, and its tokens, leaving out the ranges in `skip` (the record entries in it).
function facts(node: ts.Node, sf: ts.SourceFile, path: string, blobs: Map<string, string>, skip: ts.Node[] = []) {
  const f = { refs: new Set<string>(), words: new Set<string>(), prefixes: [] as string[], loads: [] as string[], tokens: [] as string[] };
  const walk = (n: ts.Node) => {
    if (skip.includes(n)) return;
    if ((ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "URL") || (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword)) {
      const arg = n.arguments?.[0];
      const target = arg && ts.isStringLiteral(arg) ? resolve(path, arg.text, blobs) : undefined;
      if (target) f.loads.push(target);
    }
    const children = n.getChildren(sf);
    if (children.length) {
      // The commas between a record's entries go with them: an entry added or dropped leaves the record itself as it was.
      const entries = n.kind === ts.SyntaxKind.SyntaxList && skip.some((s) => s.parent === n.parent);
      children.forEach((c) => (entries && c.kind === ts.SyntaxKind.CommaToken ? undefined : walk(c)));
      return;
    }
    f.tokens.push(ts.isJsxText(n) ? n.text.replace(/\s+/g, " ").trim() : n.getText(sf));
    if (ts.isIdentifier(n) && !naming(n)) f.refs.add(n.text);
    else if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) addString(f, n.text, false, false);
    else if (ts.isTemplateHead(n)) addString(f, n.text, false, true);
    else if (ts.isTemplateMiddle(n)) addString(f, n.text, true, true);
    else if (ts.isTemplateTail(n)) addString(f, n.text, true, false);
  };
  walk(node);
  return f;
}

function parseTs(path: string, text: string, blobs: Map<string, string>): Module {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const rule = recordsIn(path);
  const units = new Map<string, Unit>();
  const imports: Import[] = [];
  const add = (u: Unit) => {
    let key = u.key;
    for (let n = 2; units.has(key); n++) key = `${u.key} #${n}`;
    units.set(key, { ...u, key });
    return key;
  };
  let effects = 0;
  for (const st of sf.statements) {
    const literals = rule ? recordLiterals(st, rule, sf) : [];
    const entries = literals.flatMap((o) => o.properties.filter((p) => propName(p) !== undefined));
    const { tokens, ...rest } = facts(st, sf, path, blobs, entries);
    const exportedMod = ts.canHaveModifiers(st) && !!ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const declared = ts.canHaveModifiers(st) && !!ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword);
    const base = { ...rest, text: tokens.join("\u0001"), declares: [] as string[], exported: [] as string[], typeOnly: declared, effect: false };
    if (ts.isImportDeclaration(st)) {
      // One unit per name bound, keyed by where it comes from: a name added or dropped changes only the code that uses it
      // (which changes itself), and a name now taken from elsewhere changes every use of it. An import for its effect
      // alone loads that file.
      const spec = (st.moduleSpecifier as ts.StringLiteral).text;
      const from = resolve(path, spec, blobs);
      const clause = st.importClause;
      if (!clause) {
        const key = add({ ...base, key: `import ${spec}`, effect: true });
        if (from) imports.push({ from, unit: key, locals: new Map() });
        continue;
      }
      const bound: [string, string][] = [];
      if (!clause.isTypeOnly) {
        if (clause.name) bound.push([clause.name.text, "default"]);
        const b = clause.namedBindings;
        if (b && ts.isNamespaceImport(b)) bound.push([b.name.text, "*"]);
        if (b && ts.isNamedImports(b)) for (const e of b.elements) if (!e.isTypeOnly) bound.push([e.name.text, (e.propertyName ?? e.name).text]);
      }
      for (const [local, name] of bound) {
        const key = add({ ...base, key: `import ${name} as ${local} from ${spec}`, text: `${spec} ${name} ${local}`, declares: [local] });
        if (from) imports.push({ from, unit: key, locals: new Map([[local, name]]) });
      }
      continue;
    }
    if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) {
      add({ ...base, key: `type ${st.name.text}`, declares: [st.name.text], typeOnly: true });
      continue;
    }
    let names: string[] = [];
    let key: string;
    if (ts.isVariableStatement(st)) {
      const collect = (n: ts.BindingName): string[] => (ts.isIdentifier(n) ? [n.text] : n.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : collect(e.name))));
      names = st.declarationList.declarations.flatMap((d) => collect(d.name));
      key = `const ${names.join(",")}`;
    } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st) || ts.isModuleDeclaration(st)) && st.name) {
      names = [st.name.text];
      key = `${ts.SyntaxKind[st.kind]} ${st.name.text}`;
    } else if (ts.isExportAssignment(st)) {
      key = "export default";
      base.exported = ["default"];
    } else if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
      key = "export {}";
      base.typeOnly = st.isTypeOnly;
      base.exported = st.exportClause.elements.map((e) => e.name.text);
    } else {
      key = `statement ${++effects}`;
      base.effect = true;
    }
    add({ ...base, key, declares: names, exported: exportedMod ? names : base.exported, holds: literals.length > 0 });
    for (const entry of entries) {
      const name = propName(entry)!;
      const { tokens: t, ...r } = facts(entry, sf, path, blobs);
      add({ ...r, key: `${rule!.out} ${name}`, text: t.join("\u0001"), declares: [], exported: [], typeOnly: false, effect: false, out: { [rule!.out]: name } as Out });
    }
  }
  return { path, units, imports };
}

// ---------------------------------------------------------------- CSS

// A selector's alternatives, each the class names (or, with none, the attribute values) an element must carry to match
// it. An alternative with none matches by element or :root alone, so it reaches every page.
export function alternatives(selector: string): string[][] {
  const splitTop = (s: string) => {
    const parts: string[] = [];
    let depth = 0, start = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "(" || s[i] === "[") depth++;
      else if (s[i] === ")" || s[i] === "]") depth--;
      else if (s[i] === "," && depth === 0) {
        parts.push(s.slice(start, i));
        start = i + 1;
      }
    }
    return [...parts, s.slice(start)];
  };
  const close = (s: string, open: number) => {
    let depth = 0;
    for (let i = open; i < s.length; i++) {
      if (s[i] === "(") depth++;
      else if (s[i] === ")" && --depth === 0) return i;
    }
    return s.length - 1;
  };
  const expand = (s: string): string[][] => {
    const not = s.indexOf(":not(");
    if (not >= 0) return expand(s.slice(0, not) + s.slice(close(s, not + 4) + 1));
    const m = /:(is|where)\(/.exec(s);
    if (m) {
      const open = m.index + m[0].length - 1;
      const end = close(s, open);
      return splitTop(s.slice(open + 1, end)).flatMap((alt) => expand(s.slice(0, m.index) + alt + s.slice(end + 1)));
    }
    const values = [...s.matchAll(/\[\s*[\w-]+\s*[~|^$*]?=\s*["']?([^"'\]]+)["']?\s*\]/g)].map((v) => v[1]!.trim());
    const classes = [...s.replace(/\[[^\]]*\]/g, "").matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((c) => c[1]!);
    return [classes.length ? classes : values];
  };
  return splitTop(selector).flatMap(expand);
}

function parseCss(path: string, text: string, blobs: Map<string, string>): Module {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const units = new Map<string, Unit>();
  const add = (key: string, body: string, out: Out, effect = false) => {
    let k = key;
    for (let n = 2; units.has(k); n++) k = `${key} #${n}`;
    const loads = [...body.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].flatMap((m) => resolve(path, m[1]!, blobs) ?? []);
    units.set(k, { key: k, text: body.replace(/\s+/g, " ").trim(), declares: [], exported: [], refs: new Set(), words: new Set(), prefixes: [], loads, typeOnly: false, effect, out });
  };
  const closeOf = (open: number) => {
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      const c = src[i];
      if (c === '"' || c === "'") i = src.indexOf(c, i + 1);
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) return i;
    }
    return src.length;
  };
  // The rules and statements between `from` and `to`, inside the at-rules in `context` and the rule `outer`.
  const block = (from: number, to: number, context: string, outer: string[][] | null): string => {
    let start = from, own = "";
    for (let i = from; i < to; i++) {
      const c = src[i];
      if (c === '"' || c === "'") i = src.indexOf(c, i + 1);
      else if (c === ";" || c === "}") {
        const statement = src.slice(start, i).trim();
        if (statement && outer) own += `${statement};`;
        else if (statement) add(`${context}${statement}`, statement, { rule: [[]] }, true);
        start = i + 1;
      } else if (c === "{") {
        const prelude = src.slice(start, i).trim().replace(/\s+/g, " ");
        const end = closeOf(i);
        const at = /^@([\w-]+)/.exec(prelude)?.[1];
        if (at === "media" || at === "supports" || at === "layer" || at === "container") block(i + 1, end, `${context}${prelude} > `, outer);
        else if (at === "keyframes") add(`${context}${prelude}`, src.slice(i + 1, end), { frames: prelude.split(" ")[1] ?? "" });
        else if (at) add(`${context}${prelude}`, src.slice(i + 1, end), { rule: [[]] });
        else {
          const mine = alternatives(prelude);
          const alts = outer ? outer.flatMap((o) => mine.map((m) => [...o, ...m])) : mine;
          add(`${context}${prelude}`, block(i + 1, end, `${context}${prelude} > `, alts), { rule: alts });
        }
        i = end;
        start = end + 1;
      }
    }
    return own;
  };
  block(0, src.length, "", null);
  return { path, units, imports: [] };
}

// ---------------------------------------------------------------- graph

type Site = { module: string; unit: string };
type Graph = {
  modules: Map<string, Module>;
  importers: Map<string, (Site & { locals: Map<string, string> })[]>;
  loaders: Map<string, Site[]>;
  words: Map<string, Site[]>;
  prefixes: (Site & { prefix: string })[];
  css: Module[];
};

const parsed = new Map<string, Module>();
const graphs = new Map<string, Graph>();

export function graphOf(tree: Tree): Graph {
  const known = graphs.get(tree.id);
  if (known) return known;
  const parse = (path: string) => {
    const id = `${path}@${tree.blobs.get(path)}`;
    let m = parsed.get(id);
    if (!m) {
      const text = tree.read(path) ?? "";
      m = path.endsWith(".css") ? parseCss(path, text, tree.blobs) : parseTs(path, text, tree.blobs);
      parsed.set(id, m);
    }
    return m;
  };
  const modules = new Map<string, Module>();
  // Every file of the app, then the shots script and the scripts it imports (not the server, not the planner).
  for (const path of tree.blobs.keys()) if (path.startsWith("ui/src/") && /\.(tsx?|css)$/.test(path) && !path.endsWith(".d.ts")) modules.set(path, parse(path));
  const queue = tree.blobs.has(SHOTS_ROOT) ? [SHOTS_ROOT] : [];
  for (let path = queue.shift(); path; path = queue.shift()) {
    if (modules.has(path)) continue;
    const m = parse(path);
    modules.set(path, m);
    for (const i of m.imports) if (i.from.startsWith("ui/scripts/") && !PLANNER.has(i.from)) queue.push(i.from);
  }
  const g: Graph = { modules, importers: new Map(), loaders: new Map(), words: new Map(), prefixes: [], css: [] };
  const push = <T>(map: Map<string, T[]>, key: string, value: T) => map.set(key, [...(map.get(key) ?? []), value]);
  for (const m of modules.values()) {
    if (m.path.endsWith(".css")) g.css.push(m);
    for (const i of m.imports) push(g.importers, i.from, { module: m.path, unit: i.unit, locals: i.locals });
    for (const u of m.units.values()) {
      for (const target of u.loads) push(g.loaders, target, { module: m.path, unit: u.key });
      if (!m.path.startsWith("ui/src/") || m.path.endsWith(".css") || u.out) continue;
      for (const w of u.words) push(g.words, w, { module: m.path, unit: u.key });
      for (const prefix of u.prefixes) g.prefixes.push({ module: m.path, unit: u.key, prefix });
    }
  }
  graphs.set(tree.id, g);
  return g;
}

// ---------------------------------------------------------------- reach

export type StateInfo = { name: string; kind: string; screens: string[] };
// `exempt`: the changed units that reached nothing because they are the screenshot tool's machinery.
export type Reached = { all?: string; states: Map<string, string>; exempt?: string[] };
type Seed = { path: string; units: string[]; why: string };

function reach(g: Graph, states: StateInfo[], seeds: Seed[]): Reached {
  const result: Reached = { states: new Map() };
  const tokens = new Map<string, Reached>();
  const mentions = (token: string): Site[] => [...(g.words.get(token) ?? []), ...g.prefixes.filter((p) => token.startsWith(p.prefix))];
  const entryScreen = new Map(Object.entries(SCREEN_ENTRY).map(([screen, path]) => [path, screen]));

  // The states a class name or message key reaches, through the code that names it.
  const ofToken = (token: string, why: string): Reached => {
    let r = tokens.get(token);
    if (!r) {
      const sites = mentions(token);
      r = sites.length ? run(sites.map((s) => ({ path: s.module, units: [s.unit], why })), true) : { all: `${why}: no code names "${token}"`, states: new Map() };
      tokens.set(token, r);
    }
    return r;
  };

  function run(from: Seed[], inner = false): Reached {
    const r: Reached = { states: new Map() };
    const seen = new Set<string>();
    const add = (name: string, why: string) => r.states.has(name) || r.states.set(name, why);
    const all = (why: string) => (r.all ??= why);
    const merge = (o: Reached) => {
      if (o.all) all(o.all);
      for (const [s, w] of o.states) add(s, w);
    };
    const effect = (path: string, why: string) => {
      if (seen.has(`effect ${path}`) || r.all) return;
      seen.add(`effect ${path}`);
      const screen = entryScreen.get(path);
      if (screen) for (const s of states) if (s.screens.includes(screen)) add(s.name, why);
      if (path === APP_ROOT || path === SHOTS_ROOT) all(why);
      for (const i of g.importers.get(path) ?? []) effect(i.module, why);
      for (const l of g.loaders.get(path) ?? []) touch(l.module, l.unit, why);
    };
    const touch = (path: string, key: string, why: string) => {
      if (seen.has(`${path} ${key}`) || r.all) return;
      seen.add(`${path} ${key}`);
      const m = g.modules.get(path);
      const u = m?.units.get(key);
      if (!m || !u || u.typeOnly) return;
      const screen = entryScreen.get(path);
      if (screen) {
        for (const s of states) if (s.screens.includes(screen)) add(s.name, why);
        return;
      }
      if (path === APP_ROOT) return void all(why);
      const out = u.out;
      if (out && "state" in out) {
        if (states.some((s) => s.name === out.state)) add(out.state, why);
      } else if (out && "kind" in out) {
        for (const s of states) if (s.kind === out.kind) add(s.name, why);
      } else if (out && "key" in out) {
        merge(ofToken(out.key, why));
      } else if (out && "rule" in out) {
        for (const alt of out.rule) {
          if (!alt.length) return void all(`${why} (${key})`);
          const each = alt.map((t) => ofToken(t, `${why} (.${t})`));
          const bound = each.filter((e) => !e.all);
          if (!bound.length) return void all(each[0]!.all!);
          for (const [s, w] of bound[0]!.states) if (bound.every((b) => b.states.has(s))) add(s, w);
        }
      } else if (out && "frames" in out) {
        for (const css of g.css) {
          for (const v of css.units.values()) if (v.out && "rule" in v.out && new RegExp(`(^|[^\\w-])${out.frames}([^\\w-]|$)`).test(v.text)) touch(css.path, v.key, why);
        }
      }
      if (u.effect) effect(path, why);
      for (const l of g.loaders.get(path) ?? []) touch(l.module, l.unit, why);
      if (u.declares.length) for (const v of m.units.values()) if (v !== u && u.declares.some((d) => v.refs.has(d))) touch(path, v.key, why);
      if (u.exported.length) {
        for (const i of g.importers.get(path) ?? []) {
          const locals = [...i.locals].filter(([, name]) => name === "*" || u.exported.includes(name)).map(([local]) => local);
          if (locals.length) for (const v of g.modules.get(i.module)!.units.values()) if (v.key !== i.unit && locals.some((l) => v.refs.has(l))) touch(i.module, v.key, why);
        }
      }
    };
    for (const seed of from) {
      if (r.all && !inner) break;
      for (const key of seed.units) touch(seed.path, key, seed.why);
    }
    return r;
  }

  const r = run(seeds);
  if (r.all) result.all = r.all;
  for (const [s, w] of r.states) result.states.set(s, w);
  return result;
}

const label = (path: string, key?: string) => (key ? `${path} (${key})` : path);

// The screenshot tool's machinery changes no screen, so a change to it reaches no state: its own tests prove it, not a
// reshoot. In shots.ts that is every unit no state's entry reads, directly or through the helpers its steps call: the
// runner, its flags, its build, its browser and its plan. A state's entry, the records that hold the entries and every
// helper an entry reads stay what a state shows, and reach as they always did; so does a statement that runs on load
// and names any of those, since it may change them. A name imported from a machinery file is machinery: the code that
// uses it changes too when its use does. scenarios.ts and fixture_workspace.ts have no machinery: the code that serves
// a made-up user cannot be told from what the user's states show.
const machineries = new Map<Graph, Set<string>>();
function machineryOf(g: Graph): Set<string> {
  let found = machineries.get(g);
  if (found) return found;
  found = new Set();
  const m = g.modules.get(SHOTS_ROOT);
  if (m) {
    const tooling = new Set(m.imports.filter((i) => MACHINERY_FILES.has(i.from)).map((i) => i.unit));
    const shown = [...m.units.values()].filter((u) => u.out || u.holds);
    const keys = new Set(shown.map((u) => u.key));
    for (let i = 0; i < shown.length; i++) {
      for (const v of m.units.values()) {
        const u = shown[i]!;
        if (!keys.has(v.key) && !tooling.has(v.key) && (v.declares.some((d) => u.refs.has(d)) || (v.effect && u.declares.some((d) => v.refs.has(d))))) {
          keys.add(v.key);
          shown.push(v);
        }
      }
    }
    for (const key of m.units.keys()) if (!keys.has(key)) found.add(key);
  }
  machineries.set(g, found);
  return found;
}
const machinery = (g: Graph, path: string, key: string) => MACHINERY_FILES.has(path) || (path === SHOTS_ROOT && machineryOf(g).has(key));

// The states a change from `base` to `head` needs shot, and why: the first changed file (and unit) that reached each.
export function needed(base: Tree, head: Tree, states: StateInfo[]): Reached {
  const gb = graphOf(base), gh = graphOf(head);
  const paths = new Set([...base.blobs.keys(), ...head.blobs.keys()]);
  const seedsB: Seed[] = [], seedsH: Seed[] = [];
  const exempt = new Set<string>(), kept = new Set<string>();
  let all: string | undefined;
  for (const path of [...paths].sort()) {
    if (base.blobs.get(path) === head.blobs.get(path)) continue;
    if (EVERY_PAGE(path)) {
      all ??= `${path} (every page loads it)`;
      continue;
    }
    const mb = gb.modules.get(path), mh = gh.modules.get(path);
    if (!mb && !mh) {
      if (MACHINERY_FILES.has(path)) exempt.add(label(path));
      // A file the code loads whole, such as a font.
      for (const [g, seeds] of [[gb, seedsB], [gh, seedsH]] as const) for (const l of g.loaders.get(path) ?? []) seeds.push({ path: l.module, units: [l.unit], why: path });
      continue;
    }
    const differ = (a: Module | undefined, b: Module | undefined) => [...(a?.units.values() ?? [])].filter((u) => b?.units.get(u.key)?.text !== u.text);
    for (const [g, seeds, units] of [[gh, seedsH, differ(mh, mb)], [gb, seedsB, differ(mb, mh)]] as const) {
      for (const u of units) {
        const why = label(path, u.key);
        if (!machinery(g, path, u.key)) {
          kept.add(why);
          seeds.push({ path, units: [u.key], why });
        } else if (!u.typeOnly) exempt.add(why); // a type reaches nothing anyway
      }
    }
  }
  const result: Reached = { states: new Map(), exempt: [...exempt].filter((e) => !kept.has(e)) };
  for (const r of [reach(gh, states, seedsH), reach(gb, states, seedsB)]) {
    all ??= r.all;
    for (const [s, w] of r.states) if (!result.states.has(s)) result.states.set(s, w);
  }
  if (all) {
    result.all = all;
    for (const s of states) if (!result.states.has(s.name)) result.states.set(s.name, all);
  }
  return result;
}

// The states a change to every unit of `paths` would need (whole files, for tests and for "does this file reach
// anything").
export function neededByFiles(tree: Tree, states: StateInfo[], paths: string[]): Reached {
  const g = graphOf(tree);
  const seeds: Seed[] = [];
  let all: string | undefined;
  for (const path of paths) {
    if (EVERY_PAGE(path)) all ??= path;
    const m = g.modules.get(path);
    if (m) seeds.push({ path, units: [...m.units.keys()].filter((key) => !machinery(g, path, key)), why: path });
    for (const l of g.loaders.get(path) ?? []) seeds.push({ path: l.module, units: [l.unit], why: path });
  }
  const r = reach(g, states, seeds);
  if (all) r.all ??= all;
  if (r.all) for (const s of states) if (!r.states.has(s.name)) r.states.set(s.name, r.all);
  return r;
}

// An in-memory tree, for tests: `tree` with some files' text replaced (undefined removes the file).
export function editedTree(tree: Tree, edits: Record<string, string | undefined>): Tree {
  const blobs = new Map(tree.blobs);
  const texts = new Map<string, string>();
  for (const [path, text] of Object.entries(edits)) {
    if (text === undefined) blobs.delete(path);
    else {
      blobs.set(path, `edit-${Bun.hash(text).toString(16)}`);
      texts.set(path, text);
    }
  }
  return { id: `${tree.id}+${Bun.hash(JSON.stringify(edits)).toString(16)}`, blobs, read: (p) => (texts.has(p) ? texts.get(p) : tree.read(p)) };
}
