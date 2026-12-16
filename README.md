# GateVM

🇬🇧 English · 🇮🇹 [Versione italiana](README.it.md)

(Until 02/12/2026 this repo was called VMGate: GitHub still redirects the old address.)

The deploy-key gate ("cancello") of the Oracle Cloud (Always Free) VM that hosts the backends of Lorenzo's projects.
Each project deploys to the VM with its own SSH key (the `VM_SSH_KEY` secret of its repo), and that key can deploy
**only that project**: it does not open a shell, does not become an administrator, and does not touch the other projects.

This repo holds the **source**. What actually does the work is the copy installed on the VM (see "On the VM"):
changing the repo does not change the VM until the installation is run again with Lorenzo's personal key. This is
intentional: if the gate could be updated from GitHub, anyone with access to one repo could remove the limits from all keys.

Until 02/12/2026 the code lived in the `vm/` folder of BoatRadar: it was moved here because it is shared by all projects.

## Projects

| Project | File | Address |
|---|---|---|
| BoatRadar | `progetti/boatradar.conf` | `boatradar.<VM domain>` |
| FreeWay | `progetti/freeway.conf` | `freeway.<VM domain>` |
| QuantTradingSystem | `progetti/quanttradingsystem.conf` | `quant.<VM domain>` |
| DriveNow | `progetti/drivenow.conf` | `drivenow.<VM domain>` |

Each repo has its own "Deploy backend" workflow, which sends the project package to the VM through the gate.

**The VM address is not written in this repo** (it is public), so it cannot be found by searching the code. The `progetti/*.conf` files contain `HOST=<name>.@DOMINIO@`:
the installation replaces `@DOMINIO@` with the domain written on the VM in `/etc/deploy-gate/dominio`
(`cancello.py progetti`). In the project repos the IP lives only in the `VM_HOST` secret. A test makes CI fail if a file
in this repo contains a public IP address, including the dashed form used by sslip.io. This does not make it secret:
anyone who opens the sites sees it in the sslip.io address, which also ends up in the public HTTPS certificate logs. The VM
is protected by the SSH keys and the gate, not by a hidden IP.

## How it works

In `~ubuntu/.ssh/authorized_keys` every project key is prefixed with
`restrict,command="/usr/local/sbin/deploy-gate <project>"`: no shell, terminal or forwarding, only `check` and `deploy`.

- `cancello.sh` (`/usr/local/sbin/deploy-gate`): accepts only `check` ("cancello: <project>") and `deploy`.
- `deploy.sh`: receives the package (tar.gz) on stdin and publishes it using the VM's own files, never the package's
  scripts. It extracts without leaving the folder (`cancello.py estrai`: no absolute paths, `..`, links, or more than
  300 MB), puts the folder in place of `/opt/apps/<project>` (root-owned, readable only by the `cg-<project>` group), reads
  `deploy/compose.yml` with `docker compose config` **as the `cg-<project>` user** (an `env_file` or an `extends`
  pointing at another project's files cannot be read), checks the result and starts **exactly that**, with the gate's
  limits (`cancello.py prepara`). If anything goes wrong, the previous folder and configuration are put back.
- What the check rejects (closed list: a new compose key must be added to `cancello.py`): privileged containers,
  `cap_add`, devices, the VM's network/processes/users (`network_mode`, `pid`, `userns_mode`…), published ports (traffic
  goes only through Caddy), mounted VM folders (`bind`, including `docker.sock`), external volumes and networks, or ones
  named after another project, `ipam`, aliases or fixed addresses on the `web` network, services on the `web` network
  named after another project or `caddy`, a `container_name` without the project prefix, a `build` outside the folder or
  one that gives the image another project's name (`image` must start with `<project>-`, no `build.tags`), `mem_limit`
  above 3 GB, `ulimits`, `com.docker.*` labels, and secrets and configs from files.
- What it adds (`rinforza`): `cap_drop: [NET_RAW]` (no ARP spoofing on the `web` network), `pids_limit: 1024`, a 1 GB
  `mem_limit` if missing, and rotated logs (10 MB × 3).
- The HTTPS address and the rest of Caddy's configuration come from `/etc/deploy-gate/<project>.conf` (`progetti/`), never
  from the package; Caddy is reloaded only if the configuration remains valid. One deploy at a time on the whole VM; log in
  `/var/log/deploy-gate/<project>.log`; the deploy completes even if GitHub closes the connection midway.
- `bootstrap.sh`: Docker, ports 80/443 in the VM firewall, the `web` Docker network and the shared Caddy. `deploy.sh`
  runs it on every deploy (idempotent).
- `aggiungi-chiave.sh` (`/usr/local/sbin/deploy-gate-add-key`) authorizes a project's key. The unrestricted keys present
  at the first installation (Lorenzo's) are recorded in `/etc/deploy-gate/admin-keys`: they are never bound to a project
  and at least one always stays unrestricted, so you cannot get locked out of the VM.

Known limits: the projects share Docker, Caddy and the `web` network (a container can call another project's internal
ports, as anyone on the Internet could by going through Caddy); builds can fill the disk; the VM's host key is fetched
with `ssh-keyscan` on every deploy.

## On the VM

| What | Where |
|---|---|
| Gate | `/usr/local/sbin/deploy-gate` |
| Key authorization | `/usr/local/sbin/deploy-gate-add-key` |
| Support scripts | `/usr/local/lib/deploy-gate/` (`deploy.sh`, `bootstrap.sh`, `cancello.py`) |
| Allowed projects | `/etc/deploy-gate/<project>.conf` |
| VM domain | `/etc/deploy-gate/dominio` (e.g. `<dashed ip>.sslip.io`) |
| Administration keys | `/etc/deploy-gate/admin-keys` |
| Users without access | `cg-<project>` |
| Published projects | `/opt/apps/<project>` |
| Logs | `/var/log/deploy-gate/<project>.log` |

## Install or update

You need Lorenzo's personal key (`oracle-vm.key`, in the `.ssh` folder of his PC). From PowerShell on the PC, with the VM's IP in place of `<VM IP>`:

```powershell
ssh -i "$HOME\.ssh\oracle-vm.key" ubuntu@<VM IP> "rm -rf /tmp/cancello && git clone -q --depth 1 https://github.com/lorenzomp7/GateVM /tmp/cancello && sudo bash /tmp/cancello/installa.sh"
```

It must be run again after every change to this repo. It does not touch projects already published or keys already authorized.
It takes the VM domain from `/etc/deploy-gate/dominio` or, the first time after 02/12/2026, from the addresses already
installed, and writes it to `/etc/deploy-gate/dominio`. To change it: `sudo env DOMINIO=<new> CAMBIA_DOMINIO=1 bash …`.
Removing a file from `progetti/` does not remove it from the VM: it must be deleted by hand from `/etc/deploy-gate/`.

## Add a project

1. A `progetti/<project>.conf` file with `HOST=<name>.@DOMINIO@`, `UPSTREAM` and `PREFIX` (like the others), then the tests.
   Never the VM's IP or full domain.
2. Updated installation on the VM (command above).
3. A deploy key for that project only. From PowerShell:
   ```powershell
   ssh-keygen -t ed25519 -f "$HOME\.ssh\<project>_deploy" -C "<project>-deploy"
   Get-Content "$HOME\.ssh\<project>_deploy.pub" | ssh -i "$HOME\.ssh\oracle-vm.key" ubuntu@<VM IP> "sudo deploy-gate-add-key <project>"
   ```
   The private key (`$HOME\.ssh\<project>_deploy`) goes in the `VM_SSH_KEY` secret of the project's repo.
4. In the project's repo, the "Deploy backend" workflow that sends the package with `ssh … deploy < package.tgz`
   (example: BoatRadar's `.github/workflows/deploy-backend.yml`).

## First installation on a new VM

With the personal key, the same command as "Install or update" but with the VM's domain, which does not exist yet on the
new VM (`sudo env DOMINIO=<dashed ip>.sslip.io bash /tmp/cancello/installa.sh`). Then, for each project, step 3 of
"Add a project". (On 02/12/2026 the first installation was done by BoatRadar's "Cancello VM" workflow, using BoatRadar's
key while it was still unrestricted; it is no longer needed and has been removed.)

## Testing

`npm test` (Node ≥ 22, Python 3 and bash; `docker compose` is optional: without it, two tests are skipped). It also runs in CI:
the "Test" workflow checks the scripts' syntax (`bash -n`, `py_compile`) and runs `npm test` on every push to `main` and
`main_claude`, on every pull request and manually; the "Segreti" (secrets) workflow (below) runs on every push and pull request.
`test/fixtures/boatradar/deploy/compose.yml` is a copy of BoatRadar's: if BoatRadar changes it, it must be copied again.

### Secrets

`python3 scripts/controlla_segreti.py` (on Windows `py` or `python` instead of `python3`; Python only, no network)
checks that the tracked files contain no private keys, tokens, API keys or key files (recognized by name); the
"Segreti" workflow also runs it on every push and pull request. It prints where and what kind, never the value.
It checks the tracked files with the content they have on disk, the script included: not the git history, and not the
version staged with `git add` if the file has changed since (in CI they coincide). A key that has ended up in a commit is
exposed anyway and must be rotated.
In tests, a fake key is built from pieces. If a reported value is not a secret, add it to `ECCEZIONI` (exceptions) in the
script, with path, printed fingerprint and reason: for example Firebase web keys and Android's `google-services.json`,
which are reported even though they are meant to be in the app, a debug keystore, or an extensionless script whose name
ends in `_deploy`, reported as a key file because of its name. There are no exceptions for private keys. The script is
identical in all of Lorenzo's repos: change it in one and copy it to the others. It does not go on the VM.

## Working with Claude

`AGENTS.md` (also read by `CLAUDE.md`) holds the repo's rules: security-critical code, no secrets and no VM address, every
change to the gate's scripts comes with a test and an independent review. Work happens on `main_claude`, which is kept
aligned with `main`.

`.claude/agents/` contains four Claude Code agents, each with its own model:

| Agent | Model | What it does |
|---|---|---|
| Architect | Opus | Reads the code and proposes a step-by-step plan, without changing anything |
| Coder | Sonnet | Implements the approved plan, step by step, with tests |
| QA | Sonnet | Verifies behavior, adds missing tests, reports bugs |
| Reviewer | Opus | Reviews the finished diff before the commit and gives a verdict, without changing anything |
