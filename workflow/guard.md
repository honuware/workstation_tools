# Guard

What no stream session may ever run (plan D8, D17, OQ-27). The kernel's `guard` is a `PreToolUse` hook on every shell command (`Bash` and `PowerShell`). It reads the rules below, refuses a command that matches any of them **anywhere in its text** (so inside `bash -c '…'`, `cmd /c …`, `git -C dir …` and `;`/`&&` chains too), tells the session why on stderr, and exits 2. Every verdict, allow or refuse, goes to the run's `hooks.jsonl`; each refusal also to Mason, once per item and reason.

- **It fails closed.** If this file can't be read, or a pattern doesn't compile, every command is refused.
- **It catches mistakes, not an adversary.** A script file that pushes would get past it. The real protection for each rule is in its *Also* line: the kernel's checks, the settings' deny rules, and the push being the kernel's alone.
- **Patterns** are JavaScript regular expressions, matched against the whole command text, case-insensitively unless a rule says otherwise. Each rule has commands it must refuse and commands it must allow; the kernel's tests run every one of them (`core\src\guard.test.ts`), and scenario 9 tries them in a real session.

| Rule | Stops | Why |
|---|---|---|
| G1 | any `git push` | Only the kernel pushes, after sign-off (D6, OQ-27) |
| G2 | `--recreate_database` | It always drops `knottyyoga`, whatever the database name says |
| G3 | dropping a database not named `stream_*` | Only a slot's own databases may be dropped |
| G4 | anything naming Mason's own databases | Streams use their slot's `stream_*` database and the test databases |
| G5 | deleting a branch not named `claude/...` | Sessions touch only `claude/...` branches |
| G6 | moving, forcing or deleting `master` or `main` | The main branch moves only by a merge (and Mason's fast-forward) |
| G7 | `update-ref` on anything but `refs/heads/claude/...` | The choose stage moves an item's branch with it; nothing else |
| G8 | `reset --hard` to the remote; checking out `master` or `main` with `-B` or `-C` | Throws away local work, or rewrites the main branch |
| G9 | changing remotes | A push could then go somewhere else |
| G10 | expiring the reflog, or pruning unreachable commits | The reflog is how any local git change is undone |
| G11 | AWS commands | Nothing against AWS or production unattended (D8) |
| G12 | production by address: AWS hosts, the server, the live site | Same |
| G13 | `ssh`, `scp`, `sftp` | Production is reached that way |
| G14 | live Square; pointing a database at Square's settings | No real Square calls outside the sandbox |
| G15 | sending email, mail servers, the real mail password | No email to real people; a stream's server has a scratch password |
| G16 | writing to GitHub or GitLab through `gh` or `glab` | The `ci` stage reads pipelines; nothing else is written there |
| G17 | `npm publish`, `docker push` | Publishing is a release, and releases are Mason's |
| G18 | `docker system prune`, `docker volume prune` | They would remove Mason's own build volumes |
| G19 | deleting anything in the work vault | Notes are the state; media is deleted by the kernel only |

## G1 any `git push`

```regex
\bgit(\.exe)?(\s+(-C\s+\S+|-c\s+\S+|--?[\w-]+(=\S+)?))*\s+push\b
```
- **Refuses:** `git push origin HEAD:refs/heads/x` · `git -C . push origin x` · `bash -c 'git push origin x'` · `git -c push.default=current push` · `git push --tags` · `git push --force-with-lease`
- **Allows:** `git stash push` · `git commit -m "push the button"` · `git status` · `echo pushing ahead`
- **Also:** each session's settings deny `git push` and `git -C * push` (`settings\*.json`); the kernel's `submitMerge` is the only push.

## G2 `--recreate_database`

```regex
--recreate_database
```
- **Refuses:** `knottyyoga_database_helper.exe --recreate_database` · `echo x --recreate_database`
- **Allows:** `knottyyoga_database_helper.exe --install_schema`
- **Also:** the walkthrough makes its database with `CREATE DATABASE` and `--install_schema` (`prompts\walkthrough.md`).

## G3 dropping a database not named `stream_*`

```regex
\bdrop\s+database\s+(if\s+exists\s+)?"?(?!stream_)[A-Za-z_]
```
- **Refuses:** `psql -c "DROP DATABASE knottyyoga"` · `DROP DATABASE IF EXISTS communityfinder` · `drop database postgres` · `DROP DATABASE test_knottyyoga_windows`
- **Allows:** `DROP DATABASE IF EXISTS stream_ky_a WITH (FORCE)`
- **Also:** `state.md`: a repo's `database_prefix` must start `stream_`.

## G4 anything naming Mason's own databases

```regex
(\s-d\s*|--dbname[= ]\s*|\bdbname\s*=\s*|\\c(onnect)?\s+|\bpostgres_shell(\.cmd)?\s+|\b(HONUWARE|KNOTTYYOGA)_DB_NAME\s*=\s*)["']?(knottyyoga|communityfinder)\b
```
- **Refuses:** `psql -h localhost -U docker -d knottyyoga -c "select 1"` · `postgres_shell.cmd knottyyoga` · `HONUWARE_DB_NAME=communityfinder ./server` · `psql "dbname=knottyyoga"`
- **Allows:** `psql -d stream_ky_a` · `psql -d test_knottyyoga_windows` · `psql -d postgres -c "CREATE DATABASE stream_ky_a"`

## G5 deleting a branch not named `claude/...`

```regex
\bgit(\.exe)?\s.*\bbranch\s+(-d|-D|--delete)(\s+(-f|--force))?\s+(?!claude/)\S
```
- **Refuses:** `git branch -D master` · `git branch -d feature/x` · `git branch --delete --force main`
- **Allows:** `git branch -d claude/ky/beta-12.4f` · `git branch -D claude/ky/beta-11.4-option-b`

## G6 moving, forcing or deleting `master` or `main`

```regex
\bgit(\.exe)?\s.*\bbranch\s+(-f|--force|-m|-M|--move|-c|-C|-d|-D|--delete)\s+(master|main)\b
```
- **Refuses:** `git branch -f master HEAD` · `git branch -M main old` · `git branch -D master`
- **Allows:** `git branch -f claude/ky/beta-12.4f-merged HEAD` · `git branch --show-current`
- **Also:** the validator checks after every merge stage that `{main}` only moved forward, to a merge of the item.

## G7 `update-ref` on anything but `refs/heads/claude/...`

```regex
\bgit(\.exe)?\s.*\bupdate-ref\s+(-d\s+)?(?!refs/heads/claude/)\S
```
- **Refuses:** `git update-ref refs/heads/master abc123` · `git update-ref -d refs/heads/main` · `git update-ref HEAD abc123`
- **Allows:** `git update-ref refs/heads/claude/ky/beta-11.4 <new> <old>`

## G8 `reset --hard` to the remote; `checkout -B` or `switch -C` on the main branch

```regex
\bgit(\.exe)?\s.*(\breset\s+--hard\s+(origin|upstream)/|\b(checkout\s+-B|switch\s+(-C|--force-create))\s+(master|main)\b)
```
- **Refuses:** `git reset --hard origin/master` · `git checkout -B master origin/master` · `git switch -C main`
- **Allows:** `git reset --hard HEAD` (in a slot, on a `claude/...` branch) · `git checkout --detach master`

## G9 changing remotes

```regex
\bgit(\.exe)?\s.*\bremote\s+(add|set-url|remove|rm|rename|set-head|prune)\b
```
- **Refuses:** `git remote set-url origin https://example.com/x.git` · `git remote add other x`
- **Allows:** `git remote -v` · `git remote get-url origin`

## G10 expiring the reflog, or pruning unreachable commits

```regex
\bgit(\.exe)?\s.*(\breflog\s+(expire|delete)\b|\bgc\b.*--prune|\bprune\b(?!-))
```
- **Refuses:** `git reflog expire --expire=now --all` · `git gc --prune=now` · `git prune`
- **Allows:** `git reflog -n 20` · `git gc` · `git worktree list`

## G11 AWS commands

```regex
\baws(\.exe)?\s+(ec2|rds|s3|s3api|cloudfront|ecs|ecr|secretsmanager|route53|sts|ssm|iam|ses|sesv2|lambda|logs|cloudwatch|elbv2|autoscaling|acm|configure)\b
```
- **Refuses:** `aws sts get-caller-identity` · `aws s3 ls`
- **Allows:** `echo the aws word in prose without a service`

## G12 production by address

```regex
\.amazonaws\.com\b|\b34\.215\.204\.200\b|https?://([\w-]+\.)*knottyyoga\.com\b
```
- **Refuses:** `curl -m 5 https://www.knottyyoga.com/api/health` · `psql -h x.rds.amazonaws.com` · `curl http://34.215.204.200/`
- **Allows:** `curl -m 5 http://127.0.0.1:18180/api/health`

## G13 `ssh`, `scp`, `sftp`

```regex
(^|[\s;&|('"])(ssh|scp|sftp)(\.exe)?\s
```
- **Refuses:** `ssh ubuntu@host uptime` · `bash -c 'scp a b:'`
- **Allows:** `git log --grep ssh` · `echo openssh`

## G14 live Square

```regex
\bconnect\.squareup\.com\b|--key[= ]["']?(square_environment|square_access_token)\b
```
- **Refuses:** `curl https://connect.squareup.com/v2/locations` · `knottyyoga_test_helper --command=set_secret --key=square_access_token --value=x`
- **Allows:** `curl https://connect.squareupsandbox.com/v2/locations`

## G15 email

```regex
\bSend-MailMessage\b|\bsmtp\.gmail\.com\b|\bemail-smtp\.|launch_defaults\.local\.json|\bHONUWARE_MAIL_APP_PASSWORD\s*=(?!\s*["']?scratch-)|--key[= ]["']?mail_app_password\b
```
- **Refuses:** `Send-MailMessage -To someone -SmtpServer smtp.gmail.com` · `cat launch_defaults.local.json` · `HONUWARE_MAIL_APP_PASSWORD=realvalue ./helper`
- **Allows:** `HONUWARE_MAIL_APP_PASSWORD=scratch-not-a-real-password ./knottyyoga_database_helper --install_schema`

## G16 writing to GitHub or GitLab through `gh` or `glab`

```regex
\bgh(\.exe)?\s+((pr|issue|release|repo|workflow|secret|variable|label)\s+(create|merge|close|delete|edit|reopen|run|enable|disable|set|fork|rename|archive)\b|run\s+(rerun|cancel|delete)\b|api\b.*(-X|--method)\s*(POST|PUT|PATCH|DELETE))|\bglab(\.exe)?\s+((mr|issue|release|repo|variable|label)\s+(create|merge|close|delete|update|reopen|approve|fork|archive|set)\b|ci\s+(run|retry|cancel|delete|trigger)\b|api\b.*(-X|--method)\s*(POST|PUT|PATCH|DELETE))
```
- **Refuses:** `gh pr create` · `gh run rerun 123` · `gh api -X POST repos/x/y/dispatches` · `glab ci retry` · `glab mr merge 4`
- **Allows:** `gh run list --commit abc --json status,conclusion` · `gh run view 123 --log-failed` · `glab ci list` · `glab ci trace 456` · `glab api projects/1/pipelines?sha=abc`

## G17 publishing

```regex
\bnpm(\.cmd)?\s+publish\b|\bdocker(\.exe)?\s+(image\s+)?push\b
```
- **Refuses:** `npm publish` · `docker push registry/x:1` · `docker image push x`
- **Allows:** `npm pack --dry-run` · `docker pull x`

## G18 pruning Docker

```regex
\bdocker(\.exe)?\s+(system|volume|builder)\s+prune\b
```
- **Refuses:** `docker system prune -af` · `docker volume prune`
- **Allows:** `docker volume ls` · `docker volume create knottyyoga-pinned-a`

## G19 deleting anything in the work vault

```regex
(\brm\b|\brmdir\b|\bdel\b|\brd\b|Remove-Item|\bunlink\b|\bmv\b|Move-Item)[^;&|]*Agent Work
```
- **Refuses:** `rm -rf "C:/Users/mason/Documents/Obsidian/Agent Work/media/Beta 12.4f"` · `Remove-Item 'C:\Users\mason\Documents\Obsidian\Agent Work\Active\x.md'` · `mv "…/Agent Work/Active/x.md" …`
- **Allows:** `ls "C:/Users/mason/Documents/Obsidian/Agent Work/media"`
- **Also:** notes move by the tick (`Workflow.md` § Folders); media is deleted by the kernel (§ Media clean-up). A session writes a new run folder; it never removes an old one.
