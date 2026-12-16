# Snapflare Design System — Master Specification

> Generated with `ui-ux-pro-max` design intelligence and tailored for Snapflare's commercial photography delivery workflow (Next.js 16 + React 19 + Tailwind CSS + Lucide Icons).

## 1. Visual Philosophy & Surface Hierarchy

Snapflare uses a **Dual-Context Studio Architecture**:

1. **Photographer Workbench (Light Studio Neutral)**:
   - Quiet neutral canvas (`--surface: 220 20% 98%`, `--card: 0 0% 100%`) so color-calibrated event photography and subtle skin tones remain unaffected by chromatic UI glare.
   - Crisp borders (`--border: 220 13% 91%`) and a single restrained accent (`--primary: 216 80% 52%`) reserved for primary actions and active states.
2. **Photo Viewer / Lightbox (Pure Darkroom)**:
   - Deep neutral black (`#09090B` / `bg-black/95`) with frosted translucent dark controls (`bg-zinc-900/85 backdrop-blur-md border-white/10`) for accurate exposure and highlight evaluation, split-screen before/after inspection, and 1:1 focus checks.
3. **Client Delivery Gallery (Editorial Showcase)**:
   - Content-first gallery with generous image breathing room, sticky translucent filter bar, 44×44px mobile touch targets, and unobtrusive real-time arrival notifications.

## 2. Interaction Principles (Priority 1 → 9)

1. **Zero Silent Actions & Reversible-First Undo**:
   - Routine reversible actions (publish/unpublish, move album, set cover, add favorite, clear filters) execute immediately and emit a concise bottom **Toast** with an **Undo** action whenever safely reversible.
   - Irreversible actions (delete photos, delete albums, orphan storage cleanup) require an explicit **ConfirmDialog** naming the exact target and action (never browser `window.confirm` or `window.alert`).
2. **Unified Overlay Discipline**:
   - All dialogs/drawers support `Escape` to close, backdrop dismissal (unless busy), smooth enter/exit transitions (`180ms` enter, `130ms` exit), and clear focus states (`focus-visible:ring-2`).
   - Complex configuration (`ProjectEditDialog`) uses **Left-Rail Category Navigation** (horizontal pill bar on mobile) and clearly differentiates **immediate-save assets** from **form-save settings**.
3. **Photographer Muscle Memory (Keyboard & Compare)**:
   - Preview modal supports:
     - `←` / `→` navigate frames
     - Hold `\` (backslash) to momentarily reveal original `v1` (Lightroom parity)
     - `S` toggle draggable **Split Curtain Compare** (`Original | Retouched`)
     - `Z` or double-click/tap toggle **1:1 Focus Inspection Zoom** (2.2× with pan)
     - `P` toggle Publish/Unpublish
     - `I` toggle EXIF / Photo Info panel
     - `0–5` star ratings, `6–9` color labels
     - `?` open Keyboard Shortcuts cheat-sheet
     - `Esc` dismiss active sub-overlay or close preview
4. **Progressive Disclosure & Zero Clutter**:
   - Consolidate overlapping AI workflows under a single primary **Retouch & cull** entry; keep legacy blink scan secondary/non-competing.
   - Active filters remain visible as dismissible **Filter Chips** even when the filter drawer is collapsed.
   - Floating batch bar surfaces the highest-frequency actions (Publish, Move, AI Retouch Selection) and neatly folds secondary utilities (Download, Export XMP, Delete) into a responsive overflow menu on narrow screens.
5. **Motion & Performance Guardrails**:
   - All micro-interactions use GPU-composited `transform` and `opacity` only (`120–200ms`, `cubic-bezier(0.22, 1, 0.36, 1)`).
   - Strictly honor `@media (prefers-reduced-motion: reduce)`.
   - Replace plain loading text with aspect-matched shimmer skeletons to eliminate Cumulative Layout Shift (CLS).
   - Maintain **0 background Supabase queries** when idle (zero new polling).
