# RAGSetu Design System

## Scene

A judge is seated at a bright conference desk with limited time. The interface must make the live voice pipeline and its evidence legible at a glance without looking like a staged dashboard.

## Direction

- Light-first evidence console with a manual, persistent dark theme.
- A wide answer canvas and a persistent pipeline trace rail on desktop.
- One structural column with a disclosure-based trace on small screens.
- Source passages are divided document rows, not nested cards.
- Motion only communicates recording, progress, completion, or error state.

## Color

- Background: pure white.
- Ink: near-black tinted toward mineral teal.
- Primary: `oklch(0.45 0.074 200)` mineral teal.
- Primary surface: pale mineral teal.
- Muted: teal-gray with WCAG AA contrast.
- Warning: amber, used only when user attention is required.
- Strategy: restrained. Accent color marks action, current selection, and live state only.

## Typography

- Geist Sans for all product text.
- Geist Mono for source IDs, scores, stage names, and timings.
- Compact fixed type scale with a 72ch maximum prose measure.

## Interaction

- Tap once to record and again to submit; cancellation remains separately available.
- Language selection is explicit and never silently auto-detected.
- All pipeline changes are announced through a polite live region.
- Focus states, keyboard activation, reduced motion, and readable failures are mandatory.

## Anti-patterns

- No purple glow, fake publishers, invented confidence, or decorative metrics.
- No marketing hero, profile controls, ornamental search, or generic chat bubbles.
- No gradients, glass panels, nested cards, or excessive rounding.

