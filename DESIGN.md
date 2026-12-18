# Prospector Design System

Scope: Prospector desktop shell and product surfaces. Existing brand, information density, Ant Design, and Tailwind remain the base. This file defines semantic decisions for new or changed UI.

## Product Character

Prospector is a dense operational tool. Clarity comes from ordering, alignment, and state, not decoration. Preserve the monochrome shell, compact layout, and restrained use of color.

## Hierarchy

Use at most three visible text levels in one work area:

1. Page or selected object: 16px / 600.
2. Section, column, or field group: 14px / 600.
3. Body, metadata, and controls: 13px / 400–500.

One region has one primary action. Put it at the end of the action row. Secondary actions remain neutral and grouped before it. Do not give every action a colored outline or pill.

## Tokens

| Role | Light | Dark |
|---|---:|---:|
| Canvas | `#f4f5f6` | `#0b0d0f` |
| Surface | `#ffffff` | `#1a1d21` |
| Control surface | `#f1f3f5` | `#202328` |
| Line | `#e3e6e9` | `#30343a` |
| Text | `#1a1a1a` | `#e7e9ec` |
| Muted text | `#6b7280` | `#9ca3aa` |
| Primary action | `#0f766e` | `#2dd4bf` |
| Primary hover | `#0b655f` | `#5eead4` |
| Primary soft | `#e9f8f5` | `rgba(45, 212, 191, .12)` |

Spacing uses the existing 4px scale: 4, 8, 12, 16, 20, 24. Control radius is 6px; cards and panels use 8px. Avoid pill controls except tags, filters, and compact binary states where shape carries meaning.

## Buttons And Controls

- Default control height: 32px; small: 28px; compact icon target: at least 28×28px.
- Button text: 13px / 500. Compact action text: 11px / 500.
- Primary: filled semantic action color with white text in light mode and dark text in dark mode.
- Secondary: surface background, neutral border, neutral text. Hover increases contrast without adding color.
- Destructive: neutral until hover/focus or confirmed destructive context; reserve persistent red for irreversible risk.
- Icon-only controls require an accessible name and tooltip when meaning is not universal.
- Press feedback: subtle 1px depress or background step, 60–100ms. Focus uses a visible 2px ring. Disabled controls preserve their label and expose the reason elsewhere when needed.
- Segmented controls use one shared track and one raised selected segment. Do not recreate them as separate outlined buttons.

## Inbox Detail

The reply action is the single primary action. Follow-up, todo, pin, reference, folder, and classification remain neutral. Metadata stays aligned to shared start/end lines; tags do not displace the reply action from the right edge.

The inbox shell follows the same material language as Main Workspace: a local canvas/surface palette, neutral status chips with semantic dots, teal only for active navigation and the reply action, and a 2px left accent for the selected mail. Keep all three panes edge-to-edge and internally scrollable.

## Main Workspace

The main workspace is a quiet operational canvas. The dark rail and window titlebar are fixed shell chrome and are not part of page-level redesigns.

- Page header: one 16px title, one line of context, and a right-aligned tab set. Do not repeat counts already shown in the metric strip.
- Metric strip: one bordered surface with four cells and hairline dividers. Use it for actionable counts only; units must describe the underlying record (`封`, `条`, `组`), not imply a different total.
- Work queue and detail use two sibling panels on the canvas. Panels use an 8px radius, one line border, and no nested cards.
- The sales-agent workspace uses task queue, selected-task detail, and contextual assistant as three sibling panels on wide windows. At 1380px and below, the assistant becomes a right-side drawer opened from the toolbar so the queue and task detail never clip.
- Task filters stay in one shared segmented track above the three-panel workspace. Do not repeat the same filters inside the queue header.
- Queue rows: kind icon or completion control, one title, one supporting line, one kind tag, one time or status, and at most one visible action on hover.
- Filtering uses one shared segmented track; the selected segment is the only raised control.
- Detail header: kind tag, one title, one supporting line, then neutral secondary actions and one filled primary action.
- Material language follows Fluent 2 structure with Apple HIG restraint: Segoe UI Variable, tabular numbers, 4–6px control radius, 8px panel radius, 1px strokes, a single soft shadow plus a 1px top highlight. Do not use glass, colored glows, or gradients.
- Status tags are neutral surfaces with a small semantic dot. Action color is reserved for the selected row and the single primary action. Keyboard focus uses a 2px ring; motion stays between 120–160ms.

## Customer Workspace

The customer workspace uses the same material language as the main workspace while keeping all existing views and table behavior.

- Top views use one segmented track; the selected view is the only raised segment.
- The customer table and contact group panel are sibling surfaces with an 8px radius and one border. Do not wrap them in additional cards.
- Customer type tags are neutral chips with a semantic dot; the group panel uses teal for selection and never blue as a second action color.
- Table headers use the control surface; row hover is a surface step, not a shadow.

## Leads Workspace

The lead surfaces use the same material language across directory, query, pool, and candidates. Keep the working data and collection behavior unchanged.

- Directory categories use one segmented track; cards and side panels are sibling surfaces with 8px radius. Do not add decorative rings or background orbs.
- Query, pool, and candidate pages use two sibling panels: filters and results. Panel headers use a subtle control tint, not a second card.
- Table headers use the control surface; selected rows use the action tint plus a 2px left accent.
- One filled action per region; secondary filters stay neutral. Focus uses the shared 2px ring.

## Shared Page Surfaces

Team, rates, messages, account, settings, and the embedded site browser use a shared `fluent-page` surface layer. It defines the local canvas/surface/control palette, tabular numbers, table and card surfaces, focus rings, and the single teal action color. Page-specific layouts keep their own classes; the shared layer only supplies material and control defaults.

## Navigator Rate Mirror

The rate candidates inside quote tasks intentionally mirror Navigator rather than the surrounding teal Prospector surfaces. This is a domain handoff, so Navigator users recognize the same information order and scan pattern.

- Source header: pale cool gray `#f1f2f8`, 3px muted-indigo left accent, `公司运价` title, count, and `Navigator` source label.
- Source status: show `群聊台账 / 公司内询 / 船司线上 / 现舱` with explicit `已查` or `未查`; never imply a source was queried when the integration did not run it.
- Column order: carrier, origin/destination, container, ETD, validity, ocean price. Wide layouts show a table header; narrow sidebars become stacked cards without ellipsizing carrier or ports.
- Price: right aligned, tabular monospace, orange-red `#ff4800`, 15–16px / 700.
- Selection: Navigator blue, 3px left inset, pale blue surface, square checkbox/check; selected summary stays at the bottom.
- Borders and cards are square or 4px maximum, with white surfaces and cool-gray hairlines. Do not apply the teal action palette to this rate sub-surface.
- Every rate card exposes a compact `来源详情` disclosure for source group, sender, message time, lifecycle status, and remarks. The email header includes a visible `打开原邮件` action so users can inspect the complete source mail without hunting for an icon.

## Validation

For renderer changes, check the actual desktop window at the supported default and narrow widths. Verify primary/secondary action distinction, no clipping or overlap, keyboard focus visibility, and press feedback. Automated tests confirm structure and token contracts; they do not replace visual review.
