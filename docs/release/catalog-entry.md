# Catalog entry for Agent River 1.1.2

The listing release is commit `cd45e7a` (`cd45e7ae37d32e95a6c33b830237c87550c16369`), manifest version `1.1.2`, content hash `b3695d109ace5f0bec1465d362783754c0822a9bd5a7c8abf0a90391e4ecd179`. This file was committed after that commit, so it is not part of the release it describes.

The plugin package is the `plugin/` folder, so the entry's `source.path` is `plugin` and an install hashes only that folder: 60 files, 943,239 bytes. The repository root keeps the docs, the preview and the test script.

The version is the author's call: a listed version is permanent in the community catalog, and a moved tag is refused. Change `version` in `plugin/orca-plugin.json` and regenerate before publishing if 1.1.2 is not the number you want.

## How the community catalog lists a plugin

`https://github.com/stablyai/orca-community-plugins` is generated: it picks up public repositories with the GitHub topic `orca-plugin` and lists their `vX.Y.Z` tags, each pinned to its commit and content hash. Pull requests are not accepted; its README says not to edit it by hand and to list a plugin by adding the topic. Community plugins are checked automatically, not reviewed. The repository already has the topic.

1. Push the release commit `cd45e7a` to GitHub as it is. The listing pins that exact commit and its file hash: merge `vyacheslav-voloshyn/ar-1.1.2-subagent-runs` into `main` with a merge commit or a fast-forward, never a squash or a rebase, then `git push origin main`.
2. Tag the same commit and push the tag:

   ```sh
   git tag -a v1.1.2 -m v1.1.2 cd45e7ae37d32e95a6c33b830237c87550c16369
   git push origin v1.1.2
   ```

3. Keep the topic. If it is missing: `gh repo edit vyacheslav-voloshyn/orca-agent-river --add-topic orca-plugin`.
4. Check the state the generator recorded:

   ```sh
   gh api repos/stablyai/orca-community-plugins/contents/status.json -H "Accept: application/vnd.github.raw" \
     | jq '.repos["vyacheslav-voloshyn/orca-agent-river"]'
   ```

   On 2026-11-28, right after `v1.1.2` was tagged, the last record was `v1.1.1`, `rejected`, category `under-review`, detail `code`. Once `v1.1.2` is listed, it installs with `orca plugin install vyacheslav-voloshyn.agent-river --catalog community`.

## Regenerate the entry

If anything changes the release commit, regenerate the entry from the repository root with the new release commit checked out:

```sh
~/.config/orca/linux-orca-cli-shim/orca plugin release-entry plugin --json
```

`release-entry` hashes the committed `HEAD`, not the working tree, so check out the release commit first (`git checkout v1.1.2`). It prints `entry`, which goes into `releases[0]` below, and `sourcePath`, which is `source.path`.

## Entry

The generator writes `source` itself, pointing at the catalog's mirror and its own ref as it does for every listed plugin. The entry below names this repository and is for checking the listing against.

```json
{
  "id": "vyacheslav-voloshyn.agent-river",
  "source": {
    "kind": "git",
    "url": "https://github.com/vyacheslav-voloshyn/orca-agent-river.git",
    "ref": "refs/tags/v1.1.2",
    "path": "plugin"
  },
  "description": "Every live Orca orchestration run as a tree of coordinator, workers and subagents, with status, current step and tokens.",
  "releases": [
    {
      "version": "1.1.2",
      "commit": "cd45e7ae37d32e95a6c33b830237c87550c16369",
      "contentHash": "b3695d109ace5f0bec1465d362783754c0822a9bd5a7c8abf0a90391e4ecd179",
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
          "path": "plugin/assets/icon.png",
          "alt": "Agent River",
          "sha256": "8955900c51a369e2d8a5924cf78b9f3b42b39f8898235d58520855c19767a093",
          "width": 256,
          "height": 256
        },
        "cover": {
          "path": "plugin/assets/cover.png",
          "alt": "Agent River panels on a dark background: a run tree with a decision gate card and the run dropdown, and an agent selected with its last steps in the dock.",
          "sha256": "a9a54973fc3b4540f884e908d524d824e80cfe8aa903ceef9d779f78a2b51bc5",
          "width": 1280,
          "height": 800
        },
        "screenshots": [
          {
            "path": "plugin/assets/screenshots/tree-dark.png",
            "alt": "A run tree with Working, Quiet, Blocked, Done and Needs you rows, a decision gate card and the activity feed, dark theme.",
            "sha256": "85cad4715dbefb3443a97b3e1fe36d73cd3ec269c3e84ad26eaa5df8d433744f",
            "width": 1280,
            "height": 800
          },
          {
            "path": "plugin/assets/screenshots/tree-light.png",
            "alt": "A run tree with Quiet, Blocked, Done and Needs you rows, a decision gate card and the activity feed, light theme.",
            "sha256": "5d098fa6bd0f024aad1d02128bbd7257f0748c57005a1c0611c747e2c5410daa",
            "width": 1280,
            "height": 800
          },
          {
            "path": "plugin/assets/screenshots/dock-dark.png",
            "alt": "An agent selected in the run tree, with its last tool calls and messages listed in the dock below, dark theme.",
            "sha256": "f4ab2ba5b8ec603ed0417fccfdf4703261a57d087f3a85f7b51f26716ccbcf7a",
            "width": 1280,
            "height": 800
          },
          {
            "path": "plugin/assets/screenshots/dock-light.png",
            "alt": "An agent selected in the run tree, with its last tool calls and messages listed in the dock below, light theme.",
            "sha256": "987fe2c89c26e278bd47e98314d5c934f5155e14e20e1fcb392f2f836228039e",
            "width": 1280,
            "height": 800
          },
          {
            "path": "plugin/assets/screenshots/timeline-dark.png",
            "alt": "The Timeline tab with each agent’s run time on a shared axis and details of the selected agent, dark theme.",
            "sha256": "8c01ee6526b965b8c886fa2008a82332b2670229072a12f58365c2a24c9e2446",
            "width": 1280,
            "height": 800
          },
          {
            "path": "plugin/assets/screenshots/timeline-light.png",
            "alt": "The Timeline tab with each agent’s run time on a shared axis and details of the selected agent, light theme.",
            "sha256": "6065ebf785104caa7c2252908e6af265913c81d4c9fb05e5c1a8aaf89a2ebce0",
            "width": 1280,
            "height": 800
          }
        ]
      }
    }
  ]
}
```

`images` are as `release-entry` printed them, with paths from the repository root; the catalog's CI re-encodes listed images and stores them in the catalog repository.
