/// <reference types="vite/client" />
import inter from "./inter.woff2?inline";
import mono from "./jetbrains-mono.woff2?inline";
import newsreader from "./newsreader.woff2?inline";

const families = [
  { name: "Inter", data: inter, weight: "400 700" },
  { name: "JetBrains Mono", data: mono, weight: "400 600" },
  { name: "Newsreader", data: newsreader, weight: "400 500" },
];

for (const { name, data, weight } of families) {
  // The desktop CSP allows the bundled script to load embedded font bytes.
  const bytes = Uint8Array.from(atob(data.slice(data.indexOf(",") + 1)), (character) => character.charCodeAt(0));
  const face = new FontFace(name, bytes, { weight });
  document.fonts.add(face);
}
