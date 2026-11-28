# Catalog entry for Agent River 1.1.0

The listing release is commit `a2d00ab` (`a2d00ab230d62371ba3ba294072f1b118dd131e8`), manifest version `1.1.0`, content hash `886a096de9ee02040e142ba5fa233a1e3ac62b4930d1a17adce38319452e7f73`. This file was committed after that commit, so it is not part of the release it describes.

The version is the author's call: a listed version is permanent in the community catalog and the directory, and a moved tag never replaces it. Change `version` in `orca-plugin.json` and regenerate before publishing if 1.1.0 is not the number you want.

## Before either route

1. Push the release commit `a2d00ab` to GitHub as it is. Both routes pin that exact commit and its file hash: merge `vyacheslav-voloshyn/agent-river-v1` into `main` with a merge commit or a fast-forward, never a squash or a rebase, then `git push origin main`.
2. Tag the same commit and push the tag:

   ```sh
   git tag -a v1.1.0 -m v1.1.0 a2d00ab230d62371ba3ba294072f1b118dd131e8
   git push origin v1.1.0
   ```

If anything else changes the release commit, regenerate the entry from a checkout at the new commit:

```sh
~/.config/orca/linux-orca-cli-shim/orca plugin release-entry . --json
```

`release-entry` hashes the committed `HEAD`, not the working tree, so run it with the release commit checked out (`git checkout v1.1.0`), then paste its `entry` into `releases[0]` below.

## Route 1: the Orca plugin directory (topic and tag)

From `https://orca.dev/plugins/add` and section 4 of Orca's `docs/reference/plugin-authoring.md`. There is no form or pull request: the directory picks up public repositories with the `orca-plugin` topic and lists the newest `vX.Y.Z` tag, pinned to its commit and file hash, usually within an hour.

1. Push and tag as above.
2. Add the topic: `gh repo edit vyacheslav-voloshyn/orca-agent-river --add-topic orca-plugin`.
3. Check the status page: `https://orca.dev/plugins/vyacheslav-voloshyn/orca-agent-river`.

The orca.dev page still says to set `publisher`; the manifest reference says the field is deprecated and Orca derives the publisher from the repository owner (`vyacheslav-voloshyn`), so the manifest leaves it out.

## Route 2: a pull request to the community catalog

From section 5 of `docs/reference/plugin-authoring.md`. Orca's community catalog is `https://github.com/stablyai/orca-community-plugins` (ref `main`, the source behind `?catalog=community`). Add the entry below to its `orca-catalog.json`, run that repository's validation, and open a pull request with the text further down. Install link once listed: `https://orca.dev/plugins/vyacheslav-voloshyn.agent-river?catalog=community`.

```json
{
  "id": "vyacheslav-voloshyn.agent-river",
  "source": {
    "kind": "git",
    "url": "https://github.com/vyacheslav-voloshyn/orca-agent-river.git",
    "ref": "main"
  },
  "description": "Every live Orca orchestration run as a tree of coordinator, workers and subagents, with status, current step and tokens.",
  "releases": [
    {
      "version": "1.1.0",
      "commit": "a2d00ab230d62371ba3ba294072f1b118dd131e8",
      "contentHash": "886a096de9ee02040e142ba5fa233a1e3ac62b4930d1a17adce38319452e7f73",
      "execution": "trusted-worker",
      "minimumOrca": "1.4.277",
      "name": "Agent River",
      "contributes": [
        {
          "kind": "panels",
          "name": "Agent River"
        },
        {
          "kind": "commands",
          "name": "Agent River: Show panel"
        },
        {
          "kind": "events",
          "name": "agent.status.changed"
        },
        {
          "kind": "events",
          "name": "workspace.changed"
        },
        {
          "kind": "statusBarItems",
          "name": "river"
        }
      ],
      "capabilities": [
        "agent:read",
        "workspace:read",
        "workspace:write",
        "settings:own"
      ],
      "images": {
        "icon": {
          "path": "assets/icon.png",
          "alt": "Agent River",
          "sha256": "8955900c51a369e2d8a5924cf78b9f3b42b39f8898235d58520855c19767a093",
          "width": 256,
          "height": 256
        },
        "cover": {
          "path": "assets/cover.png",
          "alt": "Agent River panels on a dark background: a run tree with a decision gate card and the run dropdown, and an agent selected with its last steps in the dock.",
          "sha256": "6753e6fab80a609ff1467e3ee66985c05e03132f761e458559bf9071efca610f",
          "width": 1600,
          "height": 1000
        },
        "screenshots": [
          {
            "path": "assets/screenshots/tree-dark.png",
            "alt": "A run tree with Working, Quiet, Blocked, Done and Needs you rows, a decision gate card and the activity feed, dark theme.",
            "sha256": "7fdd3ee00e73667393247d1d47ce1c4b21efe3d49d9e25270d6db62ea1e5d3de",
            "width": 2560,
            "height": 1600
          },
          {
            "path": "assets/screenshots/tree-light.png",
            "alt": "A run tree with Working, Quiet, Blocked, Done and Needs you rows, a decision gate card and the activity feed, light theme.",
            "sha256": "a2bc60fffdfb760f69834deef1ce6fba93a575396c90f582aee9f86f01fbc93a",
            "width": 2560,
            "height": 1600
          },
          {
            "path": "assets/screenshots/dock-dark.png",
            "alt": "An agent selected in the run tree, with its last tool calls and messages listed in the dock below, dark theme.",
            "sha256": "6da2c5a90ca2d177d6045daf65472001813167e9685c114ef410f4d8292f32b9",
            "width": 2560,
            "height": 1600
          },
          {
            "path": "assets/screenshots/dock-light.png",
            "alt": "An agent selected in the run tree, with its last tool calls and messages listed in the dock below, light theme.",
            "sha256": "75385d47c87b44f70d2107d212823afd7ba543182ac8be285ef895cf0fc809a1",
            "width": 2560,
            "height": 1600
          },
          {
            "path": "assets/screenshots/timeline-dark.png",
            "alt": "The Timeline tab with each agent’s run time on a shared axis and details of the selected agent, dark theme.",
            "sha256": "ed2ebfe75f799abdc3b7ed307d83c959fffb164896fe00b1a28c5c1d58065bd4",
            "width": 2560,
            "height": 1600
          },
          {
            "path": "assets/screenshots/timeline-light.png",
            "alt": "The Timeline tab with each agent’s run time on a shared axis and details of the selected agent, light theme.",
            "sha256": "2feab97f686e4ba7375184baa472ac16b8575bd9174648ce6e02a1e77ac57092",
            "width": 2560,
            "height": 1600
          }
        ]
      }
    }
  ]
}
```

`images` are as `release-entry` printed them, with paths inside the plugin; the catalog's CI re-encodes listed images and stores them in the catalog repository.

## Pull request text

Title: `Add vyacheslav-voloshyn.agent-river 1.1.0`

```text
Adds Agent River, a right-sidebar panel that shows every live Orca orchestration run as a tree of
coordinator, workers and subagents, with each agent's status, current step, model and tokens.
It also has a dock with the selected agent's last steps, a run activity feed, a Timeline tab and
quick actions (open chat, read output, stop, retry, resolve a decision gate).

Repository: https://github.com/vyacheslav-voloshyn/orca-agent-river (MIT)
Release: 1.1.0 at commit a2d00ab230d62371ba3ba294072f1b118dd131e8, tag v1.1.0
Execution: trusted-worker. Capabilities: agent:read, workspace:read, workspace:write, settings:own.

The worker reads Orca's orchestration.db and agent-session-domain.db read-only and the Claude Code
transcripts of the agents it shows. It uses the Orca CLI for the quick actions and for worktree
lineage. It writes to no Orca database, sends nothing over the network and collects no data.
The entry was generated with `orca plugin release-entry` and `orca plugin validate` passes.
Linux and Claude Code only for now; minimum Orca 1.4.277.
```
