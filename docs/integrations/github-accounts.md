# GitHub accounts

In **Settings → Integrations → GitHub**, add a connection for each account and use **Test connection** to check the signed-in login. Each connection stores its token and keeps its API reads and rate-limit cooldown independently. The GitHub panel's connection picker switches which account reads issues, pull requests and Actions.

With multiple saved accounts, choose **Browse repositories across accounts** in GitHub settings. Browse pages per account and refine loaded results by account, organization and repository. Each result opens the existing GitHub panel with that precise connection and repository. The organization filter lists organizations represented on the pages loaded so far. An unavailable account reports its own error, with a retry for that account.

## Bind a local Git remote

In the intended account's management view, expand **Local repository bindings**. Enter an absolute local Git directory, its remote name (for example, `origin`) and the GitHub `owner/name`. Saving verifies repository access using the selected account. A recognizable github.com URL must match the selected repository. SSH aliases are supported through explicit selection. The deck reads Git metadata without making an SSH connection or using your Git author to select a token.

Use **Open bound repository** with the directory and remote to resolve the verified connection. Worktrees share a binding via their common Git directory. A changed remote requires a new binding. A different account replacing a connection's token clears that connection's existing bindings. The app stores hashes of local paths and remote URLs for lookup, together with the confirmed repository and account IDs.

## Credentials and rollback

Prefer a fine-grained PAT for the repositories needed, with read access only to metadata and the surfaces you use, such as contents, issues, pull requests, Actions and checks. Some enterprise policies or GitHub operations may require a different approved token arrangement. The integration uses the github.com API only and has no GitHub mutation routes. GitHub Enterprise Cloud organization access and Enterprise Managed Users are subject to enterprise token approval and SSO policy. GitHub Enterprise Server and dedicated cloud hosts are outside this integration.

Tokens stay in the existing local permission-protected integration secret store. Confirm that this backend is permitted on managed machines. macOS Keychain and other platform vaults are outside this version. A token which expires or is revoked can fail the test with an authentication error. Replace it through **Edit**.

Use **Disable connection** to stop its reads while keeping credentials and bindings. Re-enable it to restore access. Remove a binding from its enabled account's management view using the same directory and remote, or **Disconnect** to remove the account's credential and all of its bindings. The changes are additive to the settings files. If rolling back the application binary, disconnect connections that must stay inaccessible before opening a previous version, because the previous version does not enforce the disable state.
