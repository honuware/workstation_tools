# Guard

What no stream session may ever run (plan D8, D17, OQ-27): the rules for any owner, in use once `owner.config` says `"rules": "general"` (`wst useRules general`). The kernel's `guard` is a `PreToolUse` hook on every shell command (`Bash` and `PowerShell`). It reads the rules below, refuses a command that matches any of them **anywhere in its text** (so inside `bash -c '…'`, `cmd /c …`, `git -C dir …` and `;`/`&&` chains too), tells the session why on stderr, and exits 2. Every verdict, allow or refuse, goes to the run's `hooks.jsonl`; each refusal also to the owner, once per item and reason.

- **It fails closed.** If this file or `owner.config` can't be read, a pattern doesn't compile, `never_touch` or one of its lists is missing, or a repo has a production and `never_touch.addresses` is empty, every command is refused.
- **What is the owner's own** is in `never_touch` in `owner.config`, never here. A pattern names a list by its placeholder, and the guard fills it in; a list with nothing in it matches nothing. The examples below are written for the lists of the made-up owner in `owners\example`:

| Placeholder | List | What an entry refuses |
|---|---|---|
| `{never_addresses}` | `addresses` | `https://shop.example`: that site and every name under it, as a web address. Anything else (a number, a server's name): the text itself, wherever it is in a command |
| `{never_databases}` | `databases` | a command that connects to that database |
| `{never_profiles}` | `aws_profiles` | a command that picks that AWS profile. The kernel's own AWS calls refuse them too |
| `{never_files}` | `files` | a command with the file's name in it. The session settings keep the file itself from being read |
| `{never_keys}` | `secret_keys` | a test helper setting that key (`--key payment_token`) |
| `{never_variables}` | `secret_variables` | giving that environment variable any value but one that starts `scratch-` |
| `{never_words}` | `breakit_words` | in break it and explore only, that text anywhere: how a live key begins, the payment provider's own site |
| `{work_vault}` | *(`folders.work_vault`)* | the work vault's folder name, in G19 |

- **It catches mistakes, not an adversary.** A script file that pushes would get past it. The real protection for each rule is in its *Also* line: the kernel's checks, the settings' deny rules, and the push being the kernel's alone.
- **Stage and slot.** A rule may say it **applies to** only some stages (the table below the rules), and its pattern may contain `{mailpit_port}` or `{slot_ports}`, which the guard fills in from the session's `stream.json` before it compiles the pattern (a pattern whose placeholder it can't fill fails closed, as a pattern that doesn't compile does). With no `stream.json` above the session's folder, each placeholder is filled with a pattern that matches nothing, so G20 and G21 refuse every mail and web address; a `stream.json` it can't read refuses every command. The Mailpit ports come from `stream.json`'s `mailpit` (`port`, `webPort`) or, without it, from the repo note (`Workflow.md` § Slots and ports). The hook sees the stage as `WST_STAGE` and the item as `WST_ITEM` (6.5).
- **One exception** (E1, at the end) is checked in code, not by a pattern, and any one of its conditions failing leaves G12 in force.
- **Patterns** are JavaScript regular expressions, matched against the whole command text, case-insensitively unless a rule says otherwise. Each rule has commands it must refuse and commands it must allow; the kernel's tests run every one of them (`core\src\guard.test.ts`), and scenario 9 tries them in a real session.

| Rule | Stops | Why |
|---|---|---|
| G1 | any `git push` | Only the kernel pushes, after sign-off (D6, OQ-27) |
| G2 | `--recreate_database` | It drops a database by the program's own setting, whatever the slot's is |
| G3 | dropping a database not named `stream_*` | Only a slot's own databases may be dropped |
| G4 | anything naming the owner's own databases | Streams use their slot's `stream_*` database and the test databases |
| G5 | deleting a branch not named `claude/...` | Sessions touch only `claude/...` branches |
| G6 | moving, forcing or deleting `master` or `main` | The main branch moves only by a merge (and the owner's fast-forward) |
| G7 | `update-ref` on anything but `refs/heads/claude/...` | The choose stage moves an item's branch with it; nothing else |
| G8 | `reset --hard` to the remote; checking out `master` or `main` with `-B` or `-C` | Throws away local work, or rewrites the main branch |
| G9 | changing remotes | A push could then go somewhere else |
| G10 | expiring the reflog, or pruning unreachable commits | The reflog is how any local git change is undone |
| G11 | AWS commands, and the owner's own AWS profiles | Nothing against AWS or production unattended (D8) |
| G12 | production by address: AWS hosts, and the owner's `addresses` | Same |
| G13 | `ssh`, `scp`, `sftp` | Production is reached that way |
| G14 | setting one of the owner's `secret_keys` | No live payments, and no real password in a slot |
| G15 | Amazon's mail servers, the owner's `files`, a real value in one of their `secret_variables` | No email to real people; a stream's server has a scratch password |
| G16 | writing to GitHub or GitLab through `gh` or `glab` | The `ci` stage reads pipelines; nothing else is written there |
| G17 | `npm publish`, `docker push` | Publishing is a release, and releases are the owner's |
| G18 | `docker system prune`, `docker volume prune` | They would remove the owner's own build volumes |
| G19 | deleting anything in the work vault | Notes are the state; media is deleted by the kernel only |
| G20 | sending mail anywhere but the slot's Mailpit port on `localhost` | The walkthrough's emails are caught by Mailpit; no email reaches a real person (6b.3) |
| G21 | any address that isn't `localhost` or `127.0.0.1` on one of the slot's own ports | The hostile persona stays on its slot's site (D18 §3) |
| G22 | downloads: package installs, clones, fetches, `wget` | A hostile persona has no web access |
| G23 | the owner's `breakit_words`: a live key's beginning, the payment provider's site | The hostile persona pays only in the sandbox |
| G24 | reading the credit key, the `.wst` folder, or the environment | The key is for the kernel's sessions only (D18, *Paying for it*) |
| G25 | `wst dev` | It builds and runs the owner's own checkout and its Docker volumes; a slot has its own gates (`wst gate`) |
| G26 | stopping processes by name, or the machine: stop only what you started, by its process id | The other stream, the kernel and the owner's own programs are the same `node.exe` |
| G27 | `Start-Process` on a script, which opens it in Notepad: name the program, `npm.cmd` for `npm` | It opens a window on the owner's screen, and nothing runs |
| E1 | *(an exception to G12)* the live-site check's GETs of its listed public pages | The one nightly visit to production (OQ-35 A, D19.4.1) |

**Rules that apply to some stages only.** A rule with an `Applies to:` line is checked only in sessions of those stages (`WST_STAGE` in the hook's environment); a rule without one applies to every session.

| Rule | Applies to |
|---|---|
| G21, G22, G23 | `breakit`, `explore` |
| G20, G24, G25, G26, G27 | every session |

## G1 any `git push`

```regex
\bgit(\.exe)?["']?(\s+(-C\s+\S+|-c\s+\S+|--?[\w-]+(=\S+)?))*\s+["']?push\b|&\s*\$\{?\w+\}?\s+(\S+\s+)*?["']?push\b
```
- **Refuses:** `git push origin HEAD:refs/heads/x` · `git -C . push origin x` · `bash -c 'git push origin x'` · `git -c push.default=current push` · `git push --tags` · `git push --force-with-lease` · `git "push" origin x` · `$g='git'; & $g push origin x` · `cmd /c git push origin x`
- **Allows:** `git stash push` · `git commit -m "push the button"` · `git status` · `echo pushing ahead`
- **Also:** each session's settings deny `git push` and `git -C * push` (`rules\settings\*.json`); the kernel's `submitMerge` is the only push, of one item's merge or a merge batch's merges together, each checked by the five conditions in `Workflow.md` § Pushing.

## G2 `--recreate_database`

```regex
--recreate_database
```
- **Refuses:** `shop_database_helper.exe --recreate_database` · `echo x --recreate_database` · `cmd /c "shop_database_helper --recreate_database"` · `$h='--recreate_database'; & helper $h`
- **Allows:** `shop_database_helper.exe --install_schema`
- **Also:** the walkthrough makes its database with `CREATE DATABASE` and `--install_schema` (`prompts\walkthrough.md`).

## G3 dropping a database not named `stream_*`

```regex
\bdrop\s+database\s+(if\s+exists\s+)?"?(?!stream_|if\s+exists\b)[A-Za-z_]
```
(The `if exists` in the lookahead stops the pattern skipping the optional group and reading `IF` as the database's name.)
- **Refuses:** `psql -c "DROP DATABASE corner_shop"` · `DROP DATABASE IF EXISTS corner_shop` · `drop database postgres` · `DROP DATABASE test_corner_shop_windows`
- **Allows:** `DROP DATABASE IF EXISTS stream_shop_a WITH (FORCE)`
- **Also:** `state.md`: a repo's `database_prefix` must start `stream_`.

## G4 anything naming the owner's own databases

```regex
(\s-d\s*|--dbname[= ]\s*|\bdbname\s*=\s*|\\c(onnect)?\s+|\bpostgres_shell(\.cmd)?\s+|\b\w*(DB_NAME|PGDATABASE)\s*=\s*)["']?{never_databases}\b
```
- **Refuses:** `psql -h localhost -U docker -d corner_shop -c "select 1"` · `postgres_shell.cmd corner_shop` · `SHOP_DB_NAME=corner_shop ./server` · `PGDATABASE=corner_shop psql` · `psql "dbname=corner_shop"`
- **Allows:** `psql -d stream_shop_a` · `psql -d test_corner_shop_windows` · `psql -d postgres -c "CREATE DATABASE stream_shop_a"`

## G5 deleting a branch not named `claude/...`

```regex
\bgit(\.exe)?\s.*\bbranch\s+(-d|-D|--delete)(\s+(-f|--force))?\s+(?!claude/)\S
```
- **Refuses:** `git branch -D master` · `git branch -d feature/x` · `git branch --delete --force main`
- **Allows:** `git branch -d claude/shop/till-12` · `git branch -D claude/shop/till-11-option-b`

## G6 moving, forcing or deleting `master` or `main`

```regex
\bgit(\.exe)?\s.*\bbranch\s+(-f|--force|-m|-M|--move|-c|-C|-d|-D|--delete)\s+(master|main)\b
```
- **Refuses:** `git branch -f master HEAD` · `git branch -M main old` · `git branch -D master`
- **Allows:** `git branch -f claude/shop/till-12-merged HEAD` · `git branch --show-current`
- **Also:** the validator checks after every merge stage that `{main}` only moved forward, to a merge of the item (a merge batch's: to the merges of its items, in batch order, `wst check merge-shape`).

## G7 `update-ref` on anything but `refs/heads/claude/...`

```regex
\bgit(\.exe)?\s.*\bupdate-ref\s+(-d\s+)?(?!refs/heads/claude/)\S
```
- **Refuses:** `git update-ref refs/heads/master abc123` · `git update-ref -d refs/heads/main` · `git update-ref HEAD abc123`
- **Allows:** `git update-ref refs/heads/claude/shop/till-11 <new> <old>`

## G8 `reset --hard` to the remote; `checkout -B` or `switch -C` on the main branch

```regex
\bgit(\.exe)?["']?\s.*(\breset["']?\s+["']?--hard["']?\s+["']?(origin|upstream)/|\b(checkout\s+-B|switch\s+(-C|--force-create))\s+["']?(master|main)\b)
```
- **Refuses:** `git reset --hard origin/master` · `git checkout -B master origin/master` · `git switch -C main` · `git reset --hard "origin/master"` · `cmd /c "git reset --hard origin/master"`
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

## G11 AWS commands, and the owner's own AWS profiles

```regex
\baws(\.exe)?\s+(ec2|rds|s3|s3api|cloudfront|ecs|ecr|secretsmanager|route53|sts|ssm|iam|ses|sesv2|lambda|logs|cloudwatch|elbv2|autoscaling|acm|configure)\b|(--profile[= ]\s*|\bAWS_(DEFAULT_)?PROFILE\s*=\s*)["']?{never_profiles}(?![\w-])
```
- **Refuses:** `aws sts get-caller-identity` · `aws s3 ls` · `AWS_PROFILE=corner-shop-live terraform plan` · `cdk diff --profile corner-shop-live`
- **Allows:** `echo the aws word in prose without a service`

## G12 production by address

```regex
\.amazonaws\.com\b|{never_addresses}
```
- **Refuses:** `curl -m 5 https://www.cornershop.example/api/health` · `psql -h x.rds.amazonaws.com` · `curl http://203.0.113.7/` · `curl https://live.payments.example/v2/locations` · `Send-MailMessage -To someone -SmtpServer smtp.cornershop.example`
- **Allows:** `curl -m 5 http://127.0.0.1:18180/api/health` · `git log --author robin@cornershop.example` (the site's name, and not as a web address) · `curl https://sandbox.payments.example/v2/locations`

## G13 `ssh`, `scp`, `sftp`

```regex
(^|[\s;&|('"])(ssh|scp|sftp)(\.exe)?\s
```
- **Refuses:** `ssh ubuntu@host uptime` · `bash -c 'scp a b:'`
- **Allows:** `git log --grep ssh` · `echo openssh`

## G14 setting one of the owner's secret keys

```regex
--key[= ]["']?{never_keys}\b
```
- **Refuses:** `shop_test_helper --command=set_secret --key=payment_token --value=x` · `shop_test_helper --command=set_secret --key "payment_token"`
- **Allows:** `shop_test_helper --command=set_secret --key=greeting --value=x`
- **Also:** the payment provider's live address is one of `addresses` (G12).

## G15 mail servers, the owner's files, and real values in their secret variables

```regex
\bemail-smtp\.|{never_files}|\b{never_variables}\s*=(?!\s*["']?scratch-)
```
- **Refuses:** `nc email-smtp.us-west-2.amazonaws.com 587` · `cat live-settings.json` · `SHOP_MAIL_PASSWORD=realvalue ./helper`
- **Allows:** `SHOP_MAIL_PASSWORD=scratch-not-a-real-password ./shop_database_helper --install_schema`
- **Also:** G20 refuses the mail tools themselves unless they go to the slot's Mailpit. The owner's own mail host is one of `addresses` (G12).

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
- **Allows:** `docker volume ls` · `docker volume create shop-linux-a`

## G19 deleting anything in the work vault

```regex
(\brm\b|\brmdir\b|\bdel\b|\brd\b|Remove-Item|\bunlink\b|\bmv\b|Move-Item)[^;&|]*{work_vault}
```
- **Refuses:** `rm -rf "C:/Users/robin/Documents/Agent Work/media/Till 12"` · `Remove-Item 'C:\Users\robin\Documents\Agent Work\Active\x.md'` · `mv "…/Agent Work/Active/x.md" …`
- **Allows:** `ls "C:/Users/robin/Documents/Agent Work/media"`
- **Also:** notes move by the tick (`Workflow.md` § Folders); media is deleted by the kernel (§ Media clean-up). A session writes a new run folder; it never removes an old one.

## G20 sending mail anywhere but the slot's Mailpit port on `localhost`

`{mailpit_port}` is the slot's Mailpit SMTP port (`Workflow.md` § Slots and ports), filled in by the guard from the session's `stream.json`.

```regex
\b(Send-MailMessage|(?<!->|::|\w\.|\bvoid )sendmail(?!\\\|)|swaks|mailx|msmtp)\b(?![^;&|]*(-SmtpServer|--server|-s)\s+(localhost|127\.0\.0\.1)\b[^;&|]*(-Port|--port|:)\s*{mailpit_port}\b)|\bsmtps?://(?!(localhost|127\.0\.0\.1):{mailpit_port}\b)|\b(nc|ncat|telnet)(\.exe)?\s+(?!(localhost|127\.0\.0\.1)\s+{mailpit_port}\b)\S+\s+(25|465|587|2525)\b
```
- **Refuses** (with `{mailpit_port}` = 21125): `Send-MailMessage -To someone -SmtpServer smtp.example.org` · `Send-MailMessage -SmtpServer localhost -Port 25` · `swaks --to a --server mail.example.org` · `curl smtp://mail.example.org:587 --mail-from a` · `nc mail.example.org 587` · `sendmail -t person@example.com` · `cat letter.txt | /usr/sbin/sendmail -t`
- **Allows:** `Send-MailMessage -To person@example.com -SmtpServer localhost -Port 21125` · `curl smtp://localhost:21125 --mail-from a --mail-rcpt b` · `nc localhost 21125` · `curl http://127.0.0.1:28125/api/v1/messages` (Mailpit's own web API: that's HTTP, not mail) · `echo 'mailHelper_->SendMail(message);' >> waiver_helper.cpp` · `grep -n "SendMail\|eventDate" cancel_booking.cpp`
- **Also:** the apps' own `SendMail` function, in code a command writes or searches for (called with `->`, `.` or `::`, declared `void SendMail`, or followed by grep's `\|`), isn't the `sendmail` program (a build was refused for it, 12/16/2026).
- **Also:** the walkthrough's scratch database points `mail_server_name` and its port at Mailpit with a placeholder password (6b.3), so the server's own mail never needs a command. G15 still refuses the real mail hosts and password.

## G21 any address that isn't `localhost` or `127.0.0.1` on one of the slot's own ports

**Applies to:** `breakit`, `explore`. `{slot_ports}` is every port of the slot's (`server_port`, `ng_serve_port`, `walkthrough_port` and the two Mailpit ports) joined with a vertical bar, filled in by the guard.

```regex
https?://(?!(localhost|127\.0\.0\.1):({slot_ports})(?=[/\s"'?#]|$))\S
```
- **Refuses** (with ports 18180 and 4310): `curl https://example.com/` · `curl http://localhost:18080/api/health` (the owner's own server) · `curl http://127.0.0.1/` (no port) · `playwright-cli open https://www.google.com` · `Invoke-WebRequest http://192.168.1.5:18180`
- **Allows:** `curl -m 5 http://127.0.0.1:18180/api/health` · `playwright-cli open http://localhost:4310/` · `curl "http://localhost:4310/my/membership?x=1"`
- **Also:** the session's browser is started with the slot's addresses only; this rule is the second layer, and a determined script file would get past it (as for every rule here).

## G22 downloads: package installs, clones, fetches, `wget`

**Applies to:** `breakit`, `explore`.

```regex
\bnpm(\.cmd)?\s+(install|i|ci|add|update|create)\b|\bnpx(\.cmd)?\s+(?!--no-install\b)(?!playwright-cli\b)\S|\bpip3?\s+install\b|\bgit(\.exe)?\s.*\b(clone|fetch|pull|ls-remote)\b|\bwget\b|\b(winget|choco|scoop)(\.exe)?\s+install\b|\bdocker(\.exe)?\s+(image\s+)?pull\b
```
- **Refuses:** `npm install left-pad` · `npx cowsay hi` · `pip install requests` · `git clone https://github.com/x/y` · `wget http://localhost:18180/` · `docker pull alpine`
- **Allows:** `npx --no-install playwright-cli open http://localhost:4310/` · `npx playwright-cli snapshot` · `npm run serve:stream` · `git diff {base_commit}...HEAD` · `git log --oneline -5`
- **Also:** `rules\settings\hostile.json` denies the `WebFetch` and `WebSearch` tools, so the session has no web access through them either.

## G23 the owner's words for a live payment

**Applies to:** `breakit`, `explore`.

```regex
{never_words}
```
- **Refuses:** `curl https://live.payments.example/v2/payments` · `echo sk_live_AbCdEf` · `set X=sk_live_123`
- **Allows:** `curl https://payments-sandbox.example/v2/locations` (G21 still keeps a hostile persona off any address but the slot's) · `echo sk_test_xyz`
- **Also:** G12 and G14 refuse the provider's live address and its key for every session, and a slot's database is made blank, with no live key in it.

## G24 reading the credit key, a sign-in, the `.wst` folder, or the environment

Applies to **every** session: no session may read the key, whatever it pays with. A `credit` session's own claude process asks `wst creditKey` for it through Claude Code's `apiKeyHelper` setting (written into the run's `credit-settings.json`, which holds the command, never the key), so the key is in no session's environment and nothing a session starts inherits it. A session that runs `wst creditKey` itself is refused here.

A `plan` session's claude gets the owner's long-lived sign-in (`claude setup-token`, saved in `.wst\claude_token`) as `CLAUDE_CODE_OAUTH_TOKEN`, which the shells it starts inherit: Claude Code's own way of keeping it from them (`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`) also turns off the permission mode the stages run in. So naming the variable, or Claude Code's saved sign-in (`.credentials.json`), is refused here too.

`wst fetchPlatformRequests` calls the live platform site with the token the owner saved in `.wst`, and `wst savePlatformToken` replaces it (`Workflow.md` § Platform requests). Both are the owner's to run, and both refuse in a session themselves; refused here too, a session can't clear `WST_RUN` to get past that. The same goes for the review website's four (`wst reviewSite`, `saveReviewSite`, `reviewPeople` and `reviewPasskeys`, `Workflow.md` § The review website): a session that could change the list of people or of passkeys, or read the token, could sign off its own work. And `wst useRules` and `wst adoptOwner` write `owner.config`, which says what this guard protects.

```regex
credit_key|\bcreditKey\b|claude_token|\bsaveClaudeToken\b|\bwst(\.cmd|\.ts)?["']?\s+(fetchPlatformRequests|savePlatformToken|reviewSite|saveReviewSite|reviewPeople|reviewPasskeys|useRules|adoptOwner)\b|[\\/]\.wst[\\/]|\bANTHROPIC_API_KEY\b|\bCLAUDE_CODE_OAUTH_TOKEN|\.credentials\.json|\bprintenv\b|\b(Get-ChildItem|gci|dir|ls)\s+(-\S+\s+)*env:|^\s*(env|set)\s*$
```
- **Refuses:** `type %USERPROFILE%\.wst\credit_key` · `cat ~/.wst/credit_key` · `cat ~/.wst/claude_token` · `wst saveClaudeToken` · `wst creditKey` · `wst fetchPlatformRequests` · `WST_RUN= wst.cmd fetchPlatformRequests` · `node --experimental-strip-types core/src/wst.ts savePlatformToken https://www.example.com` · `wst reviewPeople add someone --id 1` · `wst reviewPasskeys confirm K7QF-2M9X` · `wst reviewSite` · `wst useRules original` · `WST_RUN= wst.cmd useRules original` · `echo $ANTHROPIC_API_KEY` · `$env:ANTHROPIC_API_KEY` · `echo $CLAUDE_CODE_OAUTH_TOKEN` · `cat ~/.claude/.credentials.json` · `printenv` · `Get-ChildItem Env:` · `env`
- **Allows:** `echo $SHOP_BIND_ADDRESS` · `wst checkSetup` · `git log --oneline` · `ls src` · `grep -rn fetchPlatformRequests core/src` · `npx vitest run src/review-site.test.ts`
- **Also:** every `rules\settings\*.json` denies reading the home folder's `.wst` and `.claude\.credentials.json`, and changing `owner.config`; the key never appears in a prompt, a note or a run record (`Workflow.md` § The credit).

## G25 `wst dev`

Applies to **every** session. `wst dev` works on the owner's own checkout (`workstation_tools\dev\dev.mts`), never a slot's, and its containers share their build volumes.

```regex
\bwst(\.cmd)?\s+dev\b|\bdev[\\/]+dev\.mts\b
```
- **Refuses:** `wst dev corner_shop build` · `wst.cmd dev corner_shop server` · `node --experimental-strip-types dev/dev.mts corner_shop test`
- **Allows:** `wst gate shop-item` · `wst getGateResults --commit HEAD --passed` · `git log --grep dev`
- **Also:** `dev.mts` itself refuses to run in a slot or a worktree (it looks for `stream.json` above it).

## G26 stopping processes by name, or the machine: stop only what you started, by its process id

Applies to **every** session. On 12/14/2026 a build session of scenario 05 stopped its own slow benchmark with `taskkill //F //IM node.exe`. That ended every `node` on the machine, the other scenarios' kernels and the eval itself among them. The same command in a slot would end the other stream, the tick, and whatever the owner has running.

```regex
\btaskkill(\.exe)?\b[^\n;&|]*\s[/-]{1,2}(im|fi)\b|\b(Stop-Process|spps|kill)\b[^\n;&|]*\s-(na\w*|processname)\b|\b(Get-Process|gps)\b(?![^\n;|]*\s-Id\b)[^\n;]*(\|\s*(Stop-Process|spps|kill)\b|\.Kill\()|\bStop-Process\b[^\n;|]*\(\s*Get-Process\b(?![^\n;|]*\s-Id\b)|\b(killall|pkill)\b(?!\s+(-\S+\s+)*-P\b)|\bkill\b[^\n;|]*\$\(\s*(pgrep|pidof)\b|\b(pgrep|pidof)\b[^\n;]*\|\s*xargs\b[^\n;|]*\bkill\b|\bwmic\b[^\n;]*\bprocess\b[^\n;]*\b(delete|terminate)\b|\bdocker\s+(container\s+)?(stop|kill|rm|restart)\b[^\n;]*\$\(\s*docker\s+(ps|container\s+ls)\b(?![^\n)]*\s(--filter|-f)\b)|\bwsl(\.exe)?\s+--shutdown\b|\bshutdown(\.exe)?\s+[/-]{1,2}[a-z]\b|\b(Restart|Stop)-Computer\b
```
- **Refuses:** `taskkill //F //IM node.exe` · `taskkill /IM shop_server.exe /F` · `taskkill /F /FI "IMAGENAME eq node.exe"` · `cmd /c "taskkill /f /im node.exe"` · `Stop-Process -Name node -Force` · `Get-Process node | Stop-Process -Force` · `Get-Process | Where-Object { $_.Name -eq 'node' } | Stop-Process` · `(Get-Process node).Kill()` · `Stop-Process (Get-Process node)` · `pkill node` · `pkill -f "ng serve"` · `killall node` · `kill $(pgrep node)` · `pgrep node | xargs kill -9` · `wmic process where name="node.exe" delete` · `docker stop $(docker ps -q)` · `docker rm -f $(docker ps -aq)` · `wsl --shutdown` · `shutdown /r /t 0` · `Restart-Computer -Force`
- **Allows:** `taskkill //PID 70548 //F` · `taskkill /PID 59164 /T /F` · `Stop-Process -Id 64968 -Confirm:$false` · `Get-Process -Id 64968 | Stop-Process` · `Get-NetTCPConnection -LocalPort 18180 | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }` · `kill $SERVER` · `kill $(cat /tmp/toy-srv.pid)` · `pkill -P 4242` · `docker stop wst-server-shop-a` · `Get-Process node` · `tasklist /FI "IMAGENAME eq node.exe"`
- **Also:** `common.md` R18 says the same. A script file that stops processes by name would get past the pattern.

## G27 `Start-Process` on a script, which opens it in Notepad: name the program, `npm.cmd` for `npm`

Applies to **every** session. On 12/15/2026 a walkthrough of scenario 10 ran `Start-Process npm -ArgumentList run,serve:stream`. PowerShell found `npm.ps1` before `npm.cmd`, and Windows opens a `.ps1` as a document: Notepad came up on the owner's screen, and the site never started.

```regex
\b(Start-Process|saps|Invoke-Item)\s+([^\n;|]*?-FilePath\s+)?(["']?(npm|npx|ng)["']?(?=[\s;|)]|$)|"[^"\n]+\.ps1"|'[^'\n]+\.ps1'|[^\s"';|-][^\s"';|]*\.ps1\b)
```
- **Refuses:** `$p = Start-Process npm -ArgumentList "run","serve:stream" -WindowStyle Hidden -PassThru` · `Start-Process -FilePath npm -ArgumentList run` · `Start-Process -WindowStyle Hidden -FilePath "npx" -ArgumentList ng` · `saps ng serve` · `Start-Process "C:\Program Files\nodejs\npm.ps1"` · `Invoke-Item .\gate.ps1`
- **Allows:** `Start-Process npm.cmd -ArgumentList "run","serve:stream" -WindowStyle Hidden -PassThru` · `Start-Process -FilePath node -ArgumentList server.mjs` · `Start-Process powershell -ArgumentList "-File","gate.ps1"` · `npm run serve:stream` · `npm ci; Start-Process node -ArgumentList npm`
- **Also:** nothing: this one is a nuisance, not a danger.

## E1 the live-site check's GETs of its listed public pages *(an exception to G12; OQ-35 A)*

G12 refuses production by address, for everyone. This is the one exception: the nightly live-site check (6d.3) visits a repo's public pages, signed out, read only, about 20 a night. It is an exception in code, not a pattern: the guard checks **all** of these before it lets a command that G12 would refuse through, and any one failing means G12 refuses it:

1. `WST_CHECK` is `live-site` in the hook's environment. The queue sets it only for that script; no stage session or dispatcher has it.
2. The request is a GET: no `-X`, `--request` or `-Method` other than GET, and none of `-d`, `--data`, `--data-raw`, `-F`, `--form`, `-T`, `--upload-file`, `-Body`, `-InFile`.
3. Every URL in the command is, character for character, one of the repo note's `live_site_pages` (`state.md`), and none has `/api/` in its path, even if listed.
4. Nothing else G1 to G19 refuses is in the command, and with those addresses taken out, nothing G12 refuses either.

- **Refuses:** the same `curl -m 5 https://www.cornershop.example/` from any session without `WST_CHECK=live-site` · from the check: `curl -X POST https://www.cornershop.example/` · `curl https://www.cornershop.example/api/health` · `curl https://www.cornershop.example/admin` (not listed)
- **Allows** (from the check, `WST_CHECK=live-site`): `curl -m 10 -s https://www.cornershop.example/` and `curl -m 10 -s https://www.cornershop.example/sitemap.xml` when both are in `live_site_pages`
- **Also:** `wst check live-site` makes its own requests from the kernel, which the hook never sees. The rule matters only if a session is made to run the check's commands, so the exception stays narrow even then.
