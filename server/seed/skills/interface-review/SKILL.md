---
name: interface-review
description: >-
  Review a screen, mockup or front-end code for usability, accessibility and missing states. Use when asked to critique a UI or check it before release.
metadata:
  category: Product & Design
---

# Interface review

Look at the interface as someone with a job to finish, then check it against the list. Report problems, not taste.

1. **Purpose.** Can a newcomer say what this screen is for and what to do next within five seconds?
2. **States.** Find or ask for: empty, loading, partial, error, success, very long text, very many items, no permission, offline.
3. **Words.** Labels say what happens. Errors say what went wrong and how to fix it. One name per thing, everywhere.
4. **Input.** Sensible defaults, the right keyboard, validation near the field, nothing lost on error.
5. **Accessibility (WCAG 2.2 AA).** Text contrast at least 4.5:1 (3:1 for large text and controls), everything reachable and visible with the keyboard, real labels, targets of at least 24 by 24 px, no meaning carried by colour alone, motion can be reduced.
6. **Small screens.** 360 px wide, text at 200 %, right-to-left if the product needs it.
7. **Consistency.** Same spacing, component and wording for the same thing.

Report each problem as: where, what happens, who is affected, severity (blocks the task, slows it, polish) and the smallest fix. Order by severity. Say what you could not check, such as screen reader behaviour when you only have an image.
