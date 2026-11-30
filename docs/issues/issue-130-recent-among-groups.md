# Issue #130: Move Recent conversations among the groups

## What was built

Recent conversations used to be its own sidebar section below the officer's groups. It is now a fixed default group
that the officer can place anywhere among their groups:

- **Keyboard.** Its Options menu has only Move up and Move down. Each move is announced as "Moved Recent conversations
  to position n of m", and focus stays on Recent's Options. Recent can't be renamed, pinned or deleted: the API has no
  such group either (`/groups/recent` is 404).
- **Drag.** Recent's row can be dragged onto a group to take that group's place. A group dragged onto Recent takes
  Recent's place. Conversations can still be dropped on Recent to take them out of their group.
- **Saved in plg-api** with the group order. It follows the officer to any browser and survives a restart. An order
  that doesn't name every group and Recent exactly once is refused (409), as before.
- **Upgrades.** An existing `threads.sqlite` places Recent last. A new group goes last, but just above Recent while
  Recent is last under Groups, so Recent stays last there.
- **Pinned groups keep their slots** in the order. The web sends them where they were, and they count towards
  Recent's index.
- **Layout.** New group now sits first under the Groups heading, because Recent, which is often long, is last by
  default. Recent lives inside the Groups list, so folding Groups also folds Recent away. Recent's own fold
  (`folded_sections: "recent"`) is unchanged.

## How it contributes

The sidebar's conversation organisation (#100 groups, #101 order and drag, #102 pins, #128 folds) now treats every
conversation container alike. An officer who works mostly from groups can put Recent at the bottom (the default) or in
the middle. An officer who works mostly from Recent can put it at the top. Either way the layout follows them across
browsers, like their other sidebar settings.

## Module breakdown

| Path | New / modified | Role |
|---|---|---|
| `src/plg/threads.py` | Modified | `RECENT = "recent"`, `GroupList {groups, recent}`, `plg_recent` table (Recent's position in the groups' numbering; no row = last). `groups()` reads in one transaction. `reorder_groups()` requires `RECENT` and stores or clears its row. `create_group()` places a new group above Recent while Recent is last among the unpinned groups. |
| `src/plg/api/app.py` | Modified | `GET /groups` and `PUT /groups/order` return `GroupList`. `GroupOrderRequest.group_ids` takes `"recent"`. The 409 description mentions Recent. |
| `web/openapi.json`, `web/src/lib/api/schema.d.ts` | Regenerated | `GroupList` schema. |
| `web/src/lib/events.ts` | Modified | `GroupList` type. |
| `web/src/app/shell/GroupSection.tsx` | Modified | New `RecentSection` (fold button, Options menu with Move up / Move down, drag and drop zone, `#recent-conversations`). `MoveItems` is shared with `GroupSection`. |
| `web/src/app/shell/AppShell.tsx` | Modified | One `groupList` state. `order` (plg-api's order with `RECENT`) and `listed` (unpinned groups + Recent). `reorder(item, index)` for groups and Recent, keeping pinned slots. Drag kind `recent`. Local `created` / `deletedGroup` bookkeeping of Recent's index. `foldsOver` unfolds Groups for Recent. New group first. |
| `web/src/app/shell/shell.module.css` | Modified | `.recent` box removed (Recent is a `.group`). The empty line is indented for Recent too. New group spacing at the top. |
| `web/src/app/api/groups/route.ts`, `order/route.ts`, `web/src/lib/server/plg-api.ts` | Modified (comments) | BFF relays unchanged; their docs now name Recent and `GroupList`. |
| `tests/test_groups_api.py`, `tests/test_pins_api.py` | Modified | HTTP-seam tests: default last, ordering with Recent, restart, refused orders, deletions around Recent, a pinned group's slot, 404s for `recent`, pre-#130 upgrade. |
| `web/src/app/shell/ConversationGroups.test.tsx` (+ Folds, Pins, Search, Workspace tests, `msw.ts`, BFF route test) | Modified | MSW answers with `GroupList`. New tests: saved place, keyboard move (announced, focus), no Options without groups, pinned slots, drag both ways, new group placement. Folding Groups hides Recent. |
| `web/e2e/journeys.spec.ts`, `accessibility.spec.ts`, `settings.spec.ts`, `helpers.ts` | Modified | Journey: drag Recent above a group, seen in another browser, Move down back. Axe with Recent's menu open, also in the drawer. #128 fold tests adjusted. `listedGroups` helper. |

## How it works

- **Storage.** `plg_groups.position` orders the groups (#101). `plg_recent(staff_id, position)` holds Recent's place
  in the same numbering. With no row, Recent is after every group, which is how an older database and a new officer
  start.
- **Reading.** `GroupList.recent` = the number of the officer's groups (pinned ones included) whose position is below
  Recent's, or all of them with no row.
- **Reordering.** `PUT /groups/order {group_ids}` must name each group and `"recent"` once (a `BEGIN IMMEDIATE` check,
  else 409). Groups get their index as position. Recent's row gets its index, or is deleted when Recent is last.
- **Creating.** When Recent has a row and no unpinned group comes after it, the new group takes Recent's position and
  Recent (plus any pinned groups after it) move down one. Otherwise the new group goes after every group.
- **Web.** AppShell rebuilds the order (`groups` with `RECENT` spliced in at `recent`). Groups lists the unpinned
  items (`listed`). A move or drop rebuilds the full order, giving the unpinned slots the new sequence and leaving
  pinned groups where they were. It sends that order and takes plg-api's `GroupList` from the reply.

## Workflow map

```
Officer (keyboard: Recent's Options → Move up/down | drag Recent / a group onto another row)
   │
   ▼
AppShell.reorder(item, index) ── builds order: [...groups with "recent"], pinned slots kept
   │  PUT /api/groups/order {group_ids}
   ▼
BFF web/src/app/api/groups/order/route.ts ── relays with X-PLG-User
   │  PUT /groups/order
   ▼
plg-api app.reorder_groups ──► ThreadStore.reorder_groups (BEGIN IMMEDIATE; 409 StaleGroupOrder)
   │                               plg_groups.position + plg_recent
   ▼
GroupList {groups, recent} ──► AppShell setGroupList ──► Groups list re-rendered, move announced,
                                                          focus back on the moved item's Options

Other browser / restart: GET /api/groups → GET /groups → ThreadStore.groups (one read) → GroupList → same order
New group: POST /groups → ThreadStore.create_group (above Recent if it is last under Groups) → AppShell.created mirrors it
```
