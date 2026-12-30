---
fileClass: Project
short_name: ky
description: The yoga and acrobatics studio's site, on the honuware platform. The priority (D7).
priority: 2 High
rank: 1
state: active
vault_folder: C:\Users\mason\Documents\Obsidian\Knotty Yoga
vault_name: Knotty Yoga
vault_remote: https://github.com/masonbendixen/knotty_vault
plan_folder: Claude
uses:
  - "[[honuware]]"
  - "[[honuware ui]]"
never_unattended:
  - anything against AWS or production
  - real Square calls outside the sandbox
  - email to real people
model:
effort:
---
Repos: `knottyyoga`. Uses honuware by its commit pin, and `@honuware/ui` by its npm version.