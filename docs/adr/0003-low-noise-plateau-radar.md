# Low-Noise Plateau Radar

The 3-session e1RM window from ADR 0002 flagged exercises too eagerly: normal double progression looked like a plateau, easy sessions looked like regressions, and timed exercises (e1RM 0) were always "flat". We replaced it with four states. Any one progression win restarts the count (OR), while plateaus and regressions need both persistence and high effort (AND). The definitions are in `CONTEXT.md` and the constants in `RADAR_RULES` in `src/lib/plateauDetector.ts`.

Where the rule-set left room for interpretation, we chose:

- **Counting:** the session that reaches a level is session 1 at that level, so the fourth identical session gives the warning.
- **Ranges:** "5–6 sessions" is 5 (adjustable to 8 in settings), "4–5%" is 5%, and "8–10%" is 10%.
- **Missing RPE:** effort is treated as unchanged between sessions. An exercise without RPE on at least half its sessions can reach a warning but not a plateau, and a drop only counts if the load was not reduced. Sets marked as failure are RPE 10.
- **Rebounds:** matching a result from the last three sessions at similar effort is not a win, so an off day cannot restart the count.
- **Isolated drops:** one session 5% or more below baseline never changes the plateau state, in either direction.
- **Regression baseline:** frozen while a drop is under way, so the first low session does not hide the second. After three low sessions, the lower level becomes the baseline.
- **Deloads:** skipped, not counted as a reset. Detected from the session name or notes, or the deload week in settings.
- **Exercise order:** a session is set aside when the exercise comes at least two slots later than its usual position, unless it is a win.
- **Bodyweight movements:** recognised by name. The load includes the bodyweight in settings (75 kg if empty), since Strong exports no bodyweight history. Assistance is subtracted.

Max volume and rep drop-off do not trigger a state, because the rule-set names them as signals without giving a rule.
