---
fields:
  - name: kind
    type: Select
    options:
      sourceType: ValuesList
      valuesList:
        "1": Bug
        "2": Feature
    path: ""
    id: fiKin1
  - name: ready
    type: Boolean
    options: {}
    path: ""
    id: fiRea1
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
    id: fiPri1
  - name: repo
    type: File
    options:
      dvQueryString: dv.pages('"Repos"').where(p => p.fileClass == "Repo")
      customRendering: page.file.name
    path: ""
    id: fiRep1
---
