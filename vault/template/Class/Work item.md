---
fields:
  - name: project
    type: File
    options:
      dvQueryString: dv.pages('"Projects"').where(p => p.fileClass == "Project")
      customRendering: page.file.name
    path: ""
    id: wiPrj1
  - name: repo
    type: File
    options:
      dvQueryString: dv.pages('"Repos"').where(p => p.fileClass == "Repo" && (!current.project || !p.project || String(p.project.path) == String(current.project.path)))
      customRendering: page.file.name
    path: ""
    id: wiRep1
  - name: doc
    type: Input
    options: {}
    path: ""
    id: wiDoc1
  - name: phase
    type: Input
    options: {}
    path: ""
    id: wiPha1
  - name: depends_on
    type: MultiFile
    options:
      dvQueryString: dv.pages('"Queued" or "Active" or "For you" or "Options" or "Completed"').where(p => p.fileClass == "Work item" && p.file.path != current.file.path)
      customRendering: page.file.name
    path: ""
    id: wiDep1
  - name: priority
    type: Select
    options:
      sourceType: ValuesList
      valuesList:
        "1": 1 Urgent
        "2": 2 High
        "3": 3 Normal
        "4": 4 Low
        "5": 5 Someday
    path: ""
    id: wiPri1
  - name: status
    type: Select
    options:
      sourceType: ValuesList
      valuesList:
        "1": queued
        "2": active
        "3": for-you
        "4": waiting-decision
        "5": waiting-options
        "6": waiting-choice
        "7": waiting-batch
        "8": option-ready
        "9": blocked
        "10": completed
        "11": rejected
        "12": dropped
        "13": chosen
        "14": not-chosen
    path: ""
    id: wiSta1
  - name: stage
    type: Select
    options:
      sourceType: ValuesList
      valuesList:
        "1": build
        "2": option
        "3": review
        "4": fix
        "5": walkthrough
        "6": breakit
        "7": breakit-fix
        "8": breakit-review
        "9": design
        "10": design-fix
        "11": tweaks
        "12": restack
        "13": merge
        "14": ci
        "15": compare
        "16": choose
        "17": explore
        "18": triage
    path: ""
    id: wiStg1
  - name: signed_off
    type: Boolean
    options: {}
    path: ""
    id: wiSig1
  - name: needs_migration
    type: Boolean
    options: {}
    path: ""
    id: wiMig1
  - name: hot_files
    type: Multi
    options:
      sourceType: ValuesList
      valuesList:
        "1": create_database.cpp
        "2": main.cpp
        "3": make_database_info.cpp
        "4": migrations
        "5": ServerAccessNetwork
        "6": app.routes.ts
        "7": seed_app_data.cpp
    path: ""
    id: wiHot1
  - name: append_only
    type: Multi
    options:
      sourceType: ValuesList
      valuesList:
        "1": create_database.cpp
        "2": main.cpp
        "3": make_database_info.cpp
        "4": migrations
        "5": ServerAccessNetwork
        "6": app.routes.ts
        "7": seed_app_data.cpp
    path: ""
    id: wiApp1
version: "2.8"
mapWithTag: false
limit: 20
icon: list-checks
tagNames:
filesPaths:
bookmarksGroups:
excludes:
extends:
savedViews: []
favoriteView:
fieldsOrder:
  - wiPrj1
  - wiRep1
  - wiDoc1
  - wiPha1
  - wiDep1
  - wiPri1
  - wiSta1
  - wiStg1
  - wiSig1
  - wiMig1
  - wiHot1
  - wiApp1
---
The class of work-item notes (plan D11). `project` and `repo` are drop-downs of the notes in `Projects\` and `Repos\` (the repo list narrowed to the chosen project's); `depends_on` picks other work items. An empty `priority` means the project's.

The kernel writes the rest itself (the properties `workflow\state.md` gives to the kernel): `stage_state`, `slot`, `holds`, `branch`, `base`, `session`, the budgets, and the others. The status and stage lists are `state.md`'s and `Workflow.md`'s.
