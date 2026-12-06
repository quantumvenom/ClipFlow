import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

function sourceFiles(directory: string, extension: RegExp) {
  return readdirSync(resolve(root, directory), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && extension.test(entry.name) &&
      !/\.(?:test|spec)\.[cm]?tsx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

// Protect the palette, typography, motion, glossary, production source hygiene, and guide links.
test("maintains the frontend visual system", () => {
  const css = read("src/index.css");
  for (const required of ["#f1f2f0", "Newsreader", "Inter", "JetBrains Mono", "prefers-reduced-motion", "underline dotted"]) {
    expect(css).toContain(required);
  }

  const banned = /#000(?:000)?(?![\da-f])|(?:linear|radial)-gradient|backdrop-(?:filter|blur)|\b(?:purple|violet|fuchsia|magenta)\b/i;
  for (const file of ["src/index.css", ...sourceFiles("src", /\.tsx?$/)]) {
    expect(read(file), file).not.toMatch(banned);
  }
});

test("keeps test-only methods out of production sources", () => {
  const files = [...sourceFiles("src", /\.tsx?$/), ...sourceFiles("src-tauri/src", /\.rs$/)];
  for (const file of files) {
    expect(read(file), file).not.toMatch(/\b\w*(?:_for_test|_test_only|reset_for_testing)\w*\s*\(/i);
  }
});

test("resolves local file links in AGENTS.md", () => {
  const links = read("AGENTS.md").matchAll(/\[[^\]\n]+\]\(<?([^)>\n]+)>?\)/g);
  for (const [, destination] of links) {
    const target = destination.trim();
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(target)) continue;
    const file = decodeURIComponent(target.split(/[?#]/, 1)[0]);
    expect(statSync(resolve(root, file), { throwIfNoEntry: false })?.isFile(), target).toBe(true);
  }
});
