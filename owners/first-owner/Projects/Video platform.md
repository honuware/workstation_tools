---
fileClass: Project
short_name: video
description: The creator video platform (Video Streaming Platform.md and its API doc).
priority: 3 Normal
rank: 2
state: active
vault_folder: C:\Users\mason\Documents\Obsidian\Knotty Yoga
vault_name: Knotty Yoga
vault_remote: https://github.com/masonbendixen/knotty_vault
plan_folder: Claude
uses:
  - "[[honuware]]"
  - "[[honuware ui]]"
never_unattended:
model:
effort:
---
Repos: `creator_studio` (the creator app, and its demo server and site) and `video_library` (the older Qt app it copies its toolchain from). The demo server uses honuware by its commit pin, and the demo site `@honuware/ui` by its npm version.