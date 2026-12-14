# Design: "Campus after dark, weather aware"

One page, simple English. The look lives in one file: [`host/src/styles/design.css`](../host/src/styles/design.css),
on top of the shared tokens ([`ui/src/styles/tokens.css`](../ui/src/styles/tokens.css)). No behaviour changed.

## The idea

Weather is the heart of CampusPulse, so the interface shows it. A soft animated **sky** sits behind the login pages
and the landing hero and cross-fades between clear (amber and teal), cloudy (slate and blue) and rain (deep indigo with
slow rain streaks). Event cards carry a **weather chip** (rain %) and a thin colored edge that matches the weather.
Mood: calm, confident, a little playful. Dark is the default look; a full light theme exists.

## Tokens (CSS variables)

| Group | Names | Notes |
|---|---|---|
| Accent | `--accent`, `--accent-solid`, `--accent-soft` | electric violet; the admin console swaps to cyan |
| Warm accent | `--amber`, `--amber-text`, `--amber-soft` | weather and highlights |
| Weather | `--w-clear`, `--w-cloud`, `--w-rain` | card edges and chips |
| Surface | `--bg`, `--surface`, `--glass-card`, `--glass-line`, `--blur` | layered glass: blur, 1px inner border, soft shadow |
| Type | `--font-ui` Inter, `--font-display` Space Grotesk, `--font-code` JetBrains Mono | all self-hosted (no CDN); numbers use tabular figures |
| Space and radius | `--sp-1..16` (4/8/12/16/20/24/32/40/48/64), `--r-8/12/16/24`, `--r-card` (18px) | one scale |
| Motion | `--dur-fast` 150ms, `--dur-med` 220ms, `--dur-layout` 320ms, `--ease`, `--spring` | |

Colors are `light-dark()` pairs, so each theme has its own steps (not an automatic flip). Text uses the `*-text` steps.

## Components

All are plain CSS classes, used by the real pages; `/dev/styleguide` shows every one (switch the theme with the button).

Button (`.btn` primary, secondary, ghost, danger; `aria-busy` shows a spinner) · Input / Select / Checkbox · Badge ·
Chip (`.chip`, `aria-pressed`) · Card (`.card`, `.event-card`, `.kpi`) · Tabs · Table (sticky header, hover) · Modal
(`.dialog`) · Toast · Skeleton (shimmer) · EmptyState (`.empty`) · Avatar · Weather chip · Seat bar · Sky.

## Motion rules

1. Short and purposeful: 150 to 250 ms. Lists fade up with a small stagger; buttons lift on hover and squash a little
   on press (spring); skeletons shimmer while loading; success checks draw themselves.
2. The sky drifts slowly and changes condition every 7 seconds (decoration only, `aria-hidden`).
3. `prefers-reduced-motion: reduce` turns all animation and transitions off (one rule at the top of `design.css`).
4. Nothing moves layout after load; the page never shifts.

## Pages

- **Account pages:** centered card (grid, `min-height: 100dvh`, scrolls when taller than the screen); on wide screens
  the left half is the sky with the logo, a line and three facts; on phones a small sky header. Floating labels, show or
  hide password, strength meter, inline validation after you leave a field, a spinner on the button, a drawn check on
  success. A six-digit code is **one real input drawn as six cells** (so paste, autofill and screen readers just work).
- **Landing:** sky hero with a framed chat preview, "how it works" in three steps, a "built on MCP" diagram with
  animated links, role cards, and a footer. Sections fade up as they scroll in.
- **Portal:** event cards with category color, weather chip and edge, seats-left bar (it updates live), registered or
  waitlist badges. **Admin:** the cyan accent, dark sidebar and ADMIN badge, KPI tiles, plain-SVG charts.

## What is not done yet

Honest list (see the final report): the command palette and notifications bell already existed and were restyled only;
the event **side drawer**, the **grid/list toggle**, the **My events tabs**, ticket-shaped cards, **chat result cards**,
KPI sparklines and animated counters, the registrations area chart's tooltips, the fill-rate heat strip, the live
activity feed, sortable tables with bulk select and a density toggle, expandable audit rows, Lucide icon refresh
everywhere, and a Lighthouse run on the new pages. Existing screens keep working with the new look.
