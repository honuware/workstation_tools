Excerpts of real gate logs, for `GateResults.Tests.ps1`. Each is the summary part of a log
from an actual run (a few separate stretches of one log, joined, in `app_linux_pass.log`;
the whole log in `karma_windows_fail.log`), copied byte for byte, colour codes included.

| File | From |
|---|---|
| `gtest_windows_pass.log` | knottyyoga Windows tests, 6,194 passed (12/5/2026) |
| `gtest_windows_fail.log` | CommunityFinder Windows tests with one failure |
| `app_linux_pass.log` | knottyyoga Linux gate, pinned honuware, 6,194 passed (12/7/2026) |
| `karma_windows_pass.log` | knottyyoga Angular on Windows, 5,352 passed (12/7/2026) |
| `karma_linux_pass.log` | knottyyoga Angular on Linux, 5,320 passed (12/5/2026) |
| `karma_windows_fail.log` | a Karma run with 9 failures (Beta feedback Phase 10, mid-work) |
| `vitest_windows_pass.log` | CommunityFinder Angular (Vitest) on Windows, 713 passed |
| `vitest_linux_pass.log` | CommunityFinder Angular (Vitest) on Linux, 733 passed |
| `pytest_pass.log`, `pytest_fail.log`, `pytest_quiet.log` | pytest 9.2 on a six-test project made for this (12/30/2026), as the five below |
| `pytest_subtests_pass.log`, `pytest_subtests_fail.log` | pytest 9.2 with `-v` on a four-test project made for this (12/30/2026), one with its `subtests` fixture and one that pytest-rerunfailures 16.7 ran again; from the line where it collects them |
| `junit_pass.log`, `junit_fail.log` | JUnit 5 through Maven Surefire 3.5 (the passing one without its first download lines) |
| `go_pass.log`, `go_fail.log`, `go_plain.log` | Go 1.23, `go test -v ./...`; the last one without `-v` |
| `dotnet_pass.log`, `dotnet_fail.log` | .NET 8, `dotnet test`, xUnit |
| `cargo_pass.log`, `cargo_fail.log` | Rust, `cargo test`; the failing one with `--no-fail-fast` |
| `playwright_pass.log`, `playwright_fail.log` | Playwright 1.49, the `list` reporter; the failing one with one retry, which one test needed |

`github-superseded-runs.json` isn't a log: it's what `gh run list` and `gh run view` gave for `server_components`' runs of
three merges pushed on 12/20/2026, each cancelled by the next but the last, and a nightly one of 12/27, with the fields
the ci stage reads (`core\src\testing\fake-gh.ts` answers from it).

`slot-server-one-site.json` isn't a log: it's what every `streams\slot-server.mts` command gives docker for a slot
with one site, recorded by running the code of `3efce36`, before a slot could have several
(`streams\tests\slot-commands.mts`). `slot-sites.test.mts` there compares today's with it,
plus the two settings `database` has given since 12/28 (the slot's own address, for the links in its emails).
