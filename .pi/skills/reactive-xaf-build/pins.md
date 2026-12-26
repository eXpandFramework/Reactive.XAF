---
name: reactive-xaf-build/pins
description: Use when changing the expand-only RX package pin rewrite — latest Xpand.Extensions from the matching feed, ask-first update of Xpand.Extensions* / Xpand.XAF.* in Directory.Packages.props.
---

# pins.ts — RX package pins

Companion of `.pi/extensions/reactive-xaf-build/pins.ts`.

`depPinsPhase` is a no-op when `profile.depPins` is unset (RX). Expand:
read prefixed pins, if none skip the feed query, else fetch latest
`Xpand.Extensions` from lab-server or nuget.org. Mixed pins return before any
comparison. Otherwise the feed's newest is ordered against the pinned version
with `compareVersions`: only a feed that is strictly newer asks Update | Skip |
Abort. Equal pins note `RX already at <v>`; a feed that is older (a Release run
reads nuget.org, which can trail the internal feed) notes `kept RX <pinned>
(feed's newest <v> is not newer)` and asks nothing, so the step never offers a
downgrade. The question is asked through the flow's picker port
(`seams.askPins ?? askPinsUpdate`, a lazy first-use import, never a direct
picker call in this file). Abort throws; Skip, or an answer that is nothing at
all, keeps the pins, writes no file and reports them kept. Update rewrites via
`rewritePrefixedPins` +
`__writeFileSync`.
