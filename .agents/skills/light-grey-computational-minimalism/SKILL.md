---
name: light-grey-computational-minimalism
description: Create calm, timeless product interfaces that sit between shadcn/ui neutrality and a refined Deepshard-style computational aesthetic.
---

# Light Grey Computational Minimalism

Build calm, architectural interfaces landing between **shadcn/ui** (neutral, composable, practical) and a **refined Deepshard-like direction** (sparse, art-directed, restrained computational details).

## Core Visual System

- **Layered warm greys:** Warm light-grey page base (`#F1F2F0`) with slightly darker grey surfaces layered above it, fine low-contrast borders (`#D5D8D4`), charcoal primary text (`#24272B`, never pure black), and medium-grey secondary text. Default to neutral; reserve semantic color strictly for genuine risk/status.
- **Typography:** Pair a refined editorial serif for selected display headings with a clean sans-serif for UI text; restrict monospace strictly to metadata, amounts, IDs, and `<kbd>` hints.
- **Layout & components:** Generous whitespace, strong alignment, quiet compact buttons, subtle radii, and fine hairlines doing more work than drop shadows. Use cards sparingly—let spacing and hierarchy carry structure.
- **Restrained computational motif:** Use at most one subtle generative/diagrammatic accent (dotted waveform, contour, or minimal signal texture) in a hero, header, or empty state.
- **Avoid:** Dark generic AI dashboards, startup purple, loud gradients, glassmorphism, aggressive shadows, oversized rounded cards, and ornamental motion. Preserve contrast, keyboard focus states, responsiveness, and `prefers-reduced-motion`.

## Operational Data Craft (Financial & Review Boards)

- **All-grey restraint first:** Avoid colored pill badges, tinted metric cards, and colored icon boxes. Use clean left-justified monochrome stroke icons (~18–22px) and quiet bold charcoal text only when urgency or financial impact truly warrants emphasis.
- **Clean titles with hyphens:** Format action titles with a standard hyphen (`Action - Description`), never em-dashes, and align primary amounts inline on the right.
- **Human-readable dates:** Display dates readably (`Dec 4, 2026`) rather than raw ISO strings; pair due dates with quiet relative countdowns (`in 2 days`, `due today`, `3d overdue`).
- **Dotted-underline technical glossary:** Keep user-facing prose in plain English while preserving exact API/schema identifiers via a subtle dark dotted underline (`text-decoration: underline dotted #4a4e54; cursor: help;`) whose hover/focus tooltip exposes the underlying technical variable (e.g., `job` -> `CustomerRef · QBO project/job reference`, readable reference -> `Internal ID: prop_...`). Ensure parent rows/headers do not clip hover popovers (`overflow: hidden`) and open top-bar tooltips downward.
