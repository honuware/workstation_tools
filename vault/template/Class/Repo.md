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
  - name: production
    type: Boolean
    options: {}
    path: ""
    id: rpPrd1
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
      valuesList: {}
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
  - name: setup
    type: Input
    options: {}
    path: ""
    id: rpSet1
  - name: make_database
    type: Input
    options: {}
    path: ""
    id: rpMkd1
  - name: start
    type: Input
    options: {}
    path: ""
    id: rpSta1
  - name: stop
    type: Input
    options: {}
    path: ""
    id: rpSto1
  - name: server_log
    type: Input
    options: {}
    path: ""
    id: rpSlg1
  - name: test_helper
    type: Input
    options: {}
    path: ""
    id: rpThe1
  - name: build_app
    type: Input
    options: {}
    path: ""
    id: rpBap1
  - name: database_host_variable
    type: Input
    options: {}
    path: ""
    id: rpDhv1
  - name: volume_names
    type: Multi
    options:
      sourceType: ValuesList
      valuesList: {}
    path: ""
    id: rpVna1
  - name: gates_read_beside
    type: Multi
    options:
      sourceType: ValuesList
      valuesList: {}
    path: ""
    id: rpGrb1
  - name: library
    type: Boolean
    options: {}
    path: ""
    id: rpLib1
  - name: used_by
    type: Multi
    options:
      sourceType: ValuesList
      valuesList: {}
    path: ""
    id: rpUse1
  - name: library_label
    type: Input
    options: {}
    path: ""
    id: rpLla1
  - name: unmerged_define
    type: Input
    options: {}
    path: ""
    id: rpUde1
  - name: unmerged_mount
    type: Input
    options: {}
    path: ""
    id: rpUmo1
  - name: unmerged_variable
    type: Input
    options: {}
    path: ""
    id: rpUva1
  - name: pin_pattern
    type: Input
    options: {}
    path: ""
    id: rpPpa1
  - name: pin_files
    type: Input
    options: {}
    path: ""
    id: rpPfi1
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
  - rpSet1
  - rpMkd1
  - rpSta1
  - rpSto1
  - rpSlg1
  - rpThe1
  - rpBap1
  - rpDhv1
  - rpVna1
  - rpGrb1
  - rpLib1
  - rpUse1
  - rpLla1
  - rpUde1
  - rpUmo1
  - rpUva1
  - rpPpa1
  - rpPfi1
---
The class of repo notes (plan D16). A slot's ports are these plus 100 per slot for the server and 10 per slot for `ng serve` and the walkthrough; its database is `<database_prefix>_<slot>`; its Linux volumes are the gates' volume names ending `-<slot>` (D1). `wst check repos` checks every repo note against its repo, and that no two slots of any repos share a port, database or volume. Paths in `migrations`, `server_program` and `database_helper` are relative to the repo's folder.

`setup`, `make_database`, `start`, `stop`, `server_log`, `test_helper` and `build_app` are the repo's own commands, run in a slot with `{folder}` and `{tools}` filled in. `library: true` says the repo's work is seen through the apps in `used_by`; with the six from `library_label` to `pin_files`, those apps can also build on a branch of it that isn't merged yet. `volume_names` gives each `linux_volumes` key its Docker volume (`key=volume`; the key itself without it). `wst config` prints them all.
