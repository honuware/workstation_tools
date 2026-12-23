---
fields:
  - name: project
    type: File
    options:
      dvQueryString: dv.pages('"Projects"').where(p => p.fileClass == "Project")
      customRendering: page.file.name
    path: ""
    id: rpPrj1
  - name: short_name
    type: Input
    options: {}
    path: ""
    id: rpShr1
  - name: folder
    type: Input
    options: {}
    path: ""
    id: rpFol1
  - name: remote
    type: Input
    options: {}
    path: ""
    id: rpRem1
  - name: host
    type: Select
    options:
      sourceType: ValuesList
      valuesList:
        "1": GitHub
        "2": GitLab
    path: ""
    id: rpHos1
  - name: main_branch
    type: Input
    options: {}
    path: ""
    id: rpBra1
  - name: git_access
    type: Select
    options:
      sourceType: ValuesList
      valuesList:
        "1": commit
        "2": commit-and-push
    path: ""
    id: rpGit1
  - name: ci
    type: Input
    options: {}
    path: ""
    id: rpCi01
  - name: gates
    type: Input
    options: {}
    path: ""
    id: rpGat1
  - name: slots
    type: Number
    options: {}
    path: ""
    id: rpSlo1
  - name: server_port
    type: Number
    options: {}
    path: ""
    id: rpSrv1
  - name: ng_serve_port
    type: Number
    options: {}
    path: ""
    id: rpNgs1
  - name: walkthrough_port
    type: Number
    options: {}
    path: ""
    id: rpWal1
  - name: database
    type: Input
    options: {}
    path: ""
    id: rpDb01
  - name: database_prefix
    type: Input
    options: {}
    path: ""
    id: rpDbp1
  - name: linux_volumes
    type: Multi
    options:
      sourceType: ValuesList
      valuesList:
        "1": knottyyoga-pinned
        "2": knottyyoga-codev
        "3": communityfinder-pinned
        "4": communityfinder-codev
        "5": honuware
        "6": obs_probe
        "7": creator-server-pinned
        "8": creator-server-codev
        "9": creator_app
    path: ""
    id: rpVol1
  - name: ui_folder
    type: Input
    options: {}
    path: ""
    id: rpUi01
  - name: migrations
    type: Input
    options: {}
    path: ""
    id: rpMig1
  - name: server_program
    type: Input
    options: {}
    path: ""
    id: rpSpr1
  - name: database_helper
    type: Input
    options: {}
    path: ""
    id: rpDbh1
  - name: scheduler_program
    type: Input
    options: {}
    path: ""
    id: rpSch1
  - name: claude_md
    type: Input
    options: {}
    path: ""
    id: rpCmd1
version: "2.8"
mapWithTag: false
limit: 20
icon: git-branch
tagNames:
filesPaths:
bookmarksGroups:
excludes:
extends:
savedViews: []
favoriteView:
fieldsOrder:
  - rpPrj1
  - rpShr1
  - rpFol1
  - rpRem1
  - rpHos1
  - rpBra1
  - rpGit1
  - rpCi01
  - rpGat1
  - rpSlo1
  - rpSrv1
  - rpNgs1
  - rpWal1
  - rpDb01
  - rpDbp1
  - rpVol1
  - rpUi01
  - rpMig1
  - rpSpr1
  - rpDbh1
  - rpSch1
  - rpCmd1
---
The class of repo notes (plan D16). A slot's ports are these plus 100 per slot for the server and 10 per slot for `ng serve` and the walkthrough; its database is `<database_prefix>_<slot>`; its Linux volumes are the gates' volume names ending `-<slot>` (D1). `wst check repos` checks every repo note against its repo, and that no two slots of any repos share a port, database or volume. Paths in `migrations`, `server_program` and `database_helper` are relative to the repo's folder.
