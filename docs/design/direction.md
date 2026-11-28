---
version: 1
slug: "river-dc-html"
primary_target: "River.dc.html"
related_targets: []
---

Scope: Orca right-sidebar agents panel (380 px), Operate mode. Ambient strip plus expanded panel. First-second priority: flow of work.

## Direction contract

seed: 94065fcf (assigned candidate 3 of: metro line diagram, orchestral score, Minard flow map / token river, git lane graph, split-flap board, orca pod sonar, PCB traces)

THESIS: Tokens are a river. The coordinator is the source; every dispatch is a band that branches off it, band width is tokens spent, and the current inside each band moves at the agent's live token rate. Refuses the category default of a status list with dots and a progress bar.

OWN-WORLD: Deep slate ground #0F1216 with a cooler rail #151A20. Model inks as river colours: Opus ochre #E39257, Sonnet glacier #63B6CC, Haiku sage #A3CB8F. Saffron #F2C14E is held only for waiting-on-you, vermilion #E5534B only for failure. Geist for UI, Geist Mono tabular for every number. Minard-style annotations: small mono numbers set directly on the bands.

AS BUILT: the panel sits inside Orca, so ground, rails, borders, text, radius and fonts follow Orca's theme variables (`--orca-card` as ground, Orca's sans and mono stacks, light and dark). The slate palette and Geist fonts above remain only as the fallback when Orca provides no variables. Bands and status are coloured by status, not by model; the status colours stay the plugin's own, with light-mode variants at 4.5:1 or more. Tokens: `plugin/panel/style.css`.

STORY: In one glance: what flows (moving current), what pooled (saffron, waiting for you), what dried up (done, desaturated) and what broke (frayed vermilion end).

FIRST VIEWPORT: header with run name, live token total and burn rate; the river (source left, bands right, labels at band mouths); a pinned waiting card; then live rows.

SIGNATURE: band current speed equals live token rate; new dispatches draw in from the source; a waiting band stops and pools saffron until acknowledged (raise from gate board: change stays lit until noticed); bands bend in disciplined curves with fixed-size labels (raise from transit diagram).

RISK: river geometry gets busy past ~12 bands; collapse finished bands into one "done" stream.
