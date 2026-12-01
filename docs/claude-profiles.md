# Claude Code profiles

One deck can capture sessions from several Claude Code configuration roots. A
profile describes a local configuration and executable. Claude Code and the
wrapper remain responsible for account authentication. ccdeck stores no
provider credentials in the profile registry.

## Configure profiles in the dashboard

On the machine running ccdeck, open **Settings → General → Claude Code profiles**
and choose **Manage profiles**. The **+** in the Claude Accounts panel also opens
the form via **Add profile**. Add a profile with its ID, display name, provider,
config directory and executable. Use an absolute executable path and enter one
launch argument per line. Keep credentials in the provider or wrapper.

Use **Install hooks** and **Enable** for each profile, then restart ccdeck.
The same panel reports whether the hooks are installed and whether the
running dashboard loaded the profile. Remove the profile's hooks before
forgetting its configuration. The dashboard and CLI share the same registry.

## Configure two profiles from the CLI

Use the absolute executable paths and actual config directories on your own
machine. On macOS or Linux, a shell alias or function must have a local
executable wrapper before ccdeck can use it. The wrapper must pass through its
arguments and use the same config directory configured in the profile.

```sh
ccdeck claude-profile add teams "Claude Teams" anthropic "$HOME/.claude" /absolute/path/to/claude
ccdeck claude-profile add foundry "Azure Foundry" azure "$HOME/.claude-foundry" /absolute/path/to/claude-foundry
ccdeck claude-profile install teams
ccdeck claude-profile install foundry
ccdeck claude-profile enable teams
ccdeck claude-profile enable foundry
ccdeck claude-profile status
```

The standard instance can continue monitoring the effective Claude root without
a registry entry. Register that root to give it a name, provider and explicit
command. A registered primary root uses the same discovery location as the
legacy integration, so it does not receive duplicate hook registrations.
Legacy Claude account switching, quota and usage tools are unavailable while
the effective root is registered. Profiles outside that root coexist with the
legacy default. An unreadable or invalid registry pauses the Claude
integration until corrected.

After editing the registry, restart the deck process to apply the configuration.
Stop and start it with the same environment and deck data directory. Also
restart any Claude CLI session that keeps an old hook definition in memory.
The `status` command checks each profile's configured, hook-installed and
server-registered state without displaying tokens. A disabled or missing root
can coexist with a healthy profile.

Use `rename <id> <name>` and `command <id> <executable> [args...]` to edit
metadata. Supply each executable argument as its own shell argument to the
configuration command. Keep secrets in the provider's credential mechanisms.
The profile registry is stored beside deck data. `ccdeck claude-profile path`
prints its location. A different config root or provider should use a new
profile ID. Session IDs always bind the observed config root and provider.

## Resume and usage

Namespaced Claude sessions can be read from the dashboard's Session history and
transcript view. The session inspector offers **Copy resume command**. Run
the copied command from the original project directory.

```sh
cd /absolute/path/to/project
ccdeck claude-profile resume SESSION_KEY
```

The launcher uses the configured executable, argument vector and original
Claude UUID. The selected config root is passed as `CLAUDE_CONFIG_DIR`.
It removes common inherited provider credentials and provider switches from its
child environment. The wrapper must select any credentials it needs itself,
including operating-system sign-in, Keychain, SDK credential chain or provider
authentication. It must preserve the selected Claude config directory. On
Windows, use an executable that can be started directly. An executable shell
wrapper can be used on macOS and Linux.

The integrated terminal backend currently has no profile launch contract.
Profiled session costs and background model/token enrichment are unavailable.
Usage from the legacy default installation remains available when its root
is unregistered.

## Disable or roll back

Run `disable <id>` and restart the deck to stop capturing that profile. Run
`remove <id>` to remove ccdeck's hook entries from that root. Other settings,
hooks, credentials, transcripts and events are preserved. Remove hooks before
`forget <id>` discards the profile's metadata. Forgetting the profile that
describes the effective default root restores standard Claude integration on
the next start. Keep that entry disabled if you want the root to stay paused.

Hook install and removal are safe to repeat. They refuse invalid settings or
linked destinations. If settings change during the write, rerun the same
command after checking the file. When using the global ccdeck uninstall,
remove registered profiles' hooks first with the profile command.
