---
fields:
  - name: short_name
    type: Input
    options: {}
    path: ""
    id: prShr1
  - name: description
    type: Input
    options: {}
    path: ""
    id: prDes1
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
    id: prPri1
  - name: rank
    type: Number
    options: {}
    path: ""
    id: prRnk1
  - name: state
    type: Select
    options:
      sourceType: ValuesList
      valuesList:
        "1": active
        "2": paused
    path: ""
    id: prSta1
  - name: vault_folder
    type: Input
    options: {}
    path: ""
    id: prVfo1
  - name: vault_name
    type: Input
    options: {}
    path: ""
    id: prVna1
  - name: vault_remote
    type: Input
    options: {}
    path: ""
    id: prVre1
  - name: plan_folder
    type: Input
    options: {}
    path: ""
    id: prPla1
  - name: uses
    type: MultiFile
    options:
      dvQueryString: dv.pages('"Projects"').where(p => p.fileClass == "Project" && p.file.path != current.file.path)
      customRendering: page.file.name
    path: ""
    id: prUse1
  - name: model
    type: Select
    options:
      sourceType: ValuesList
      valuesList:
        "1": opus
        "2": sonnet
        "3": haiku
        "4": fable
    path: ""
    id: prMod1
  - name: effort
    type: Select
    options:
      sourceType: ValuesList
      valuesList:
        "1": low
        "2": medium
        "3": high
        "4": xhigh
        "5": max
    path: ""
    id: prEff1
version: "2.8"
mapWithTag: false
limit: 20
icon: folder-kanban
tagNames:
filesPaths:
bookmarksGroups:
excludes:
extends:
savedViews: []
favoriteView:
fieldsOrder:
  - prShr1
  - prDes1
  - prPri1
  - prRnk1
  - prSta1
  - prVfo1
  - prVna1
  - prVre1
  - prPla1
  - prUse1
  - prMod1
  - prEff1
---
The class of project notes (plan D16). A work item's priority defaults to its project's; `rank` (unique) breaks ties between projects at the same level. `paused` stops new work starting. `model` and `effort` override D12's table for this project's code stages, when set. `never_unattended` (a plain list) adds to D8's list for this project.
