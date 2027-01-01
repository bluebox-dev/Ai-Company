---
name: threat-model
description: >-
  Find how a system could be abused and which controls matter most. Use for security reviews of a design, feature or deployment.
metadata:
  category: Tech & Engineering
---

# Threat model

1. Draw the data flow: people, services, stores, and every boundary where trust changes.
2. List what an attacker wants here and who they could be: outsider, ordinary user, insider, compromised dependency.
3. Walk each boundary with STRIDE: spoofing, tampering, repudiation, information disclosure, denial of service, elevation of privilege.
4. For each threat write a concrete story: who does what, with which access, and what they gain. Drop stories you cannot make concrete.
5. Rate likelihood and impact, then note the control that exists today and the gap.

| Threat | Story | Today | Gap | Fix | Priority |
|---|---|---|---|---|---|

Recommend the few fixes that remove the most risk, with an owner and a way to verify each. Work only on systems you are authorised to assess. Never include working credentials or a weaponised exploit in a report.
