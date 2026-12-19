/**
 * Deterministic workspace ignore matcher.
 *
 * Supported .gitignore subset:
 * - comments and blank lines;
 * - basename rules such as *.log;
 * - /anchored root rules in each .gitignore directory;
 * - directory rules ending in /;
 * - *, ** and ? globs;
 * - ordered ! negation.
 *
 * Built-in dependency/VCS directories cannot be unignored.
 */
import * as nodeFs from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";

export const BUILTIN_IGNORED_DIRS = Object.freeze([
  ".git",
  ".tmp",
  ".data-e2e",
  ".screenshots",
  "android-dist",
  "dist",
  "engine",
  "node_modules",
  "release",
]);

function normalizeRelative(value) {
  const raw = String(value || "")
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/\/+$/, "");
  if (!raw || raw === ".") return "";
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return null;
  if (raw.split("/").some((part) => !part || part === "..")) return null;
  return posix.normalize(raw);
}

function globToRegExp(pattern) {
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*" && pattern[i + 1] === "*") {
      out += ".*";
      i += 1;
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += c.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
  }
  return new RegExp(out + "$");
}

export function parseGitignore(text, base = "") {
  const rules = [];
  for (const original of String(text || "").split(/\r?\n/)) {
    let line = original.replace(/\s+$/, "");
    if (!line || line.startsWith("#")) continue;
    let negated = false;
    if (line.startsWith("!")) {
      negated = true;
      line = line.slice(1);
    }
    if (!line) continue;
    let anchored = false;
    if (line.startsWith("/")) {
      anchored = true;
      line = line.slice(1);
    }
    let directoryOnly = false;
    if (line.endsWith("/")) {
      directoryOnly = true;
      line = line.slice(0, -1);
    }
    if (!line) continue;
    rules.push({
      base: normalizeRelative(base) || "",
      pattern: line,
      regex: globToRegExp(line),
      negated,
      directoryOnly,
      anchored,
      hasSlash: line.includes("/"),
    });
  }
  return rules;
}

function pathParts(path) {
  return path ? path.split("/").filter(Boolean) : [];
}

function candidateFromRule(rule, path) {
  if (!rule.base) return path;
  if (path === rule.base) return "";
  const prefix = rule.base + "/";
  return path.startsWith(prefix) ? path.slice(prefix.length) : null;
}

function ruleMatches(rule, path, isDirectory) {
  const candidate = candidateFromRule(rule, path);
  if (candidate === null) return false;
  const parts = pathParts(candidate);
  if (!parts.length) return false;

  if (rule.directoryOnly) {
    const limit = isDirectory ? parts.length : Math.max(0, parts.length - 1);
    for (let i = 1; i <= limit; i++) {
      const segment = parts.slice(0, i).join("/");
      if (rule.hasSlash || rule.anchored) {
        if (rule.regex.test(segment)) return true;
      } else if (rule.regex.test(parts[i - 1])) {
        return true;
      }
    }
    return false;
  }
  if (rule.hasSlash || rule.anchored) return rule.regex.test(candidate);
  return parts.some((part) => rule.regex.test(part));
}

export function createWorkspaceIgnore({
  root,
  fs = nodeFs,
  builtinDirs = BUILTIN_IGNORED_DIRS,
} = {}) {
  const base = resolve(String(root || ""));
  const builtin = new Set(builtinDirs);
  const cache = new Map();

  function normalizeInput(value) {
    const rel = normalizeRelative(value);
    if (rel === null) return null;
    const abs = resolve(base, rel);
    const outside = relative(base, abs);
    if (outside === ".." || outside.startsWith(".." + sep)) return null;
    return rel;
  }

  function rulesForDirectory(dir) {
    const rel = normalizeInput(dir) ?? "";
    if (cache.has(rel)) return cache.get(rel);
    let rules = [];
    try {
      const file = join(base, rel, ".gitignore");
      if (fs.existsSync(file)) {
        const text = fs.readFileSync(file, "utf8").slice(0, 64_000);
        rules = parseGitignore(text, rel);
      }
    } catch {
      rules = [];
    }
    cache.set(rel, rules);
    return rules;
  }

  function rulesForPath(path) {
    const dirs = [""];
    let current = "";
    for (const part of pathParts(dirname(path).replace(/\\/g, "/"))) {
      current = current ? current + "/" + part : part;
      dirs.push(current);
    }
    return dirs.flatMap(rulesForDirectory);
  }

  function match(value, { isDirectory = false } = {}) {
    const rel = normalizeInput(value);
    if (rel === null) {
      return { ignored: true, reason: "ESCAPE_REJECTED", rule: null };
    }
    for (const part of pathParts(rel)) {
      if (builtin.has(part.toLowerCase())) {
        return { ignored: true, reason: "BUILTIN", rule: part };
      }
    }
    let ignored = false;
    let matched = null;
    for (const rule of rulesForPath(rel)) {
      if (!ruleMatches(rule, rel, isDirectory)) continue;
      ignored = !rule.negated;
      matched = rule;
    }
    return { ignored, reason: ignored ? "GITIGNORE" : "", rule: matched };
  }

  return {
    root: () => base,
    match,
    rulesForPath,
    refresh: () => cache.clear(),
  };
}
