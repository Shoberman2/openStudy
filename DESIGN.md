# OpenStudy Design Notes

The full visual rules are in `shared/SPEC.md` (sections 7, 17 and 27). This file records the product-level choices that the house style asks each app to state.

## Gamification

OpenStudy uses gamification, chosen by Spencer on 2026-11-25 (spec 18):

- **A visible path** through each set's topics: a rail with a ring per topic that fills with its level, a check once begun, and a blue dot on the next one (spec 28).
- **A kind streak with a free repair.** A streak day is any day you finish a drill. One missed day is repaired for free, at most once a week. Missing a day never shows a warning.
- **Celebrations** at real milestones, one calm moment at a time: ideas newly remembered, a streak of 7, 30, 100 or 365 days, and a topic's new level. A ring fills once with a check (or a flame for the streak), one short line, and a light tap on phones. No confetti, no sound (spec 28).
- **XP only for correct answers typed from memory.** Choices, self-checks and finishing a lesson earn nothing.
- **No leagues and no hearts.** Nothing ranks you against others, and nothing stops you studying after mistakes.

The streak uses a yellow flame icon (lucide `Flame`), never an emoji.
