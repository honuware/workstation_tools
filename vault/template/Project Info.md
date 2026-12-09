# Project Info

Every project and its repos, from the notes in `Projects/` and `Repos/` (plan D16). Edit a project or repo by opening its note; `new_slot.ps1 -Check` (in `workstation_tools`) checks the repo notes against the repos.

## Projects

```dataview
TABLE short_name AS "Short", priority AS "Priority", rank AS "Rank", state AS "State", vault_name AS "Vault", description AS "Description"
FROM "Projects"
WHERE fileClass = "Project"
SORT rank ASC
```

## Repos

```dataview
TABLE project AS "Project", short_name AS "Short", folder AS "Folder", remote AS "Remote", main_branch AS "Branch", git_access AS "Git", gates AS "Gates", server_port AS "Server", ng_serve_port AS "ng serve"
FROM "Repos"
WHERE fileClass = "Repo"
SORT project ASC, file.name ASC
```