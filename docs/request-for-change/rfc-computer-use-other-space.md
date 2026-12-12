---
title: Computer Use drives a macOS app on another Space
status: draft
author: unstablebrainiac
created: 2026-12-10
last-audited: 2026-12-12
audited-at: cce2f5f390
doc-pr:
implementation-prs: []
tracking-issues: []
supersedes: []
superseded-by: []
---

# RFC: Computer Use drives a macOS app on another Space

- Status: draft. It builds on
  [rfc-computer-use-background-operation.md](rfc-computer-use-background-operation.md)
  ([#49357](https://github.com/kirodotdev/KiroCrew/pull/49357), accepted 2026-12-08), which
  keeps Computer Use behind the user's app on the current Space and defers "a separate
  screen (a virtual display, `CreateDesktop` or a virtual desktop)" to its own RFC
  (its Alternatives considered, "A separate screen"). This is that
  RFC, for macOS Spaces only. Every claim about today's code was checked at `cce2f5f390`
  (main, 2026-12-12).
- [#51685](https://github.com/kirodotdev/KiroCrew/pull/51685) (open) implements the
  background-operation RFC and already touches the files this one changes (`apps_macos.py`,
  `macos_ffi_window.py`, `launch_macos.py`). This RFC's implementation stacks on it.
- The behaviour below was measured on a real Mac (macOS 26.7.3), see [Proof](#7-proof).

## 1. Summary

Let Computer Use find, see and drive a window that sits on another macOS Space, so the agent
can work in an app the user parked on a second desktop or in its own full-screen Space while
the user keeps working on theirs. No Space switch, no activation, no pointer move, no second
display. The `computer_*` tools keep their names and arguments.

## 2. Problem

On a single-display Mac, the only place a user can put the agent's app out of their way is
another Space. Today that hides the app from Computer Use, although most of the driver
already reaches it.

Does main already do this? No. Checked at `cce2f5f390`:

- **Finding the app.** `macos_ffi_window.window_list()` is the only pid and window resolver
  (its docstring in `src/kiro_crew/computer_use/macos_ffi_window.py`). It asks CoreGraphics
  for `kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements`, and a
  window on an inactive Space is not on screen. `apps_macos.list_apps()` reads only that list
  (`apps_macos.list_apps`), so does `resolve_app`, and the spec states the rule
  (`docs/system-specs/modules/computer-use.md`, "`pgrep` is the wrong way to resolve an app to
  a pid"). Measured: with TextEdit's only
  window on another Space, the on-screen list returned 0 entries and `list_apps()` did not
  list TextEdit.
- **`sky_click`.** Before clicking, `_window_is_current` re-checks that the window is in
  `window_list()` and owned by the pid (`macos_skylight._window_is_current`), and `sky_click`
  refuses otherwise with `_REFUSAL_STALE_WINDOW`. `apps_macos.window_bounds`, which the driver uses to convert the point, reads the
  same list. Measured: an off-Space window is refused with "the
  sky_click target window is no longer on screen or no longer belongs to that application".
- **Launching.** `launch_macos.spawn_detached` runs `/usr/bin/open -a`, which
  activates the app. #51685 changes it to `open -g -a`. `backend.await_launched_window` then
  polls the on-screen list (`computer-use.md`, "A launch is confirmed by finding the WINDOW"). Measured on TextEdit: `open -g` started
  the app and its CG windows existed, off screen, but `AXWindows` stayed empty for 18 s over
  two opens; one activated open exposed the window in 0.5 s. So a background launch can end
  with no window the agent can address.

Search on 2026-12-12 of open and merged PRs, issues and RFCs found no work on macOS Spaces.
[#44239](https://github.com/kirodotdev/KiroCrew/issues/44239) is the Windows counterpart for
the launch check (a cloaked window on another virtual desktop).

## 3. Decision

### 3.1 Listing and window lookup

- `window_list()` stays exactly as it is: on-screen windows only. A new
  `macos_ffi_window.window_list_all_spaces()` returns those windows plus the ones a second read
  with `kCGWindowListOptionAll | kCGWindowListExcludeDesktopElements`, layer 0, adds, and each
  of its `WindowInfo` entries carries `on_current_space: bool`. Only the readers named below
  call it.
- The real-pointer and point checks keep `window_list()`: `apps_macos.pid_owns_point`, the
  confinement check for `click_method: global` clicks and drags, and
  `apps_macos.topmost_window_label`. Fed an off-Space window, `pid_owns_point` would accept a
  point over the user's own screen wherever an off-Space window of the target app sits at the
  same coordinates, and a `global` click would land on whatever the user has there. Keeping
  them on the on-screen list keeps that check exactly as strict as today.
- An added window counts as on another Space only when SkyLight
  `SLSCopySpacesForWindows(connection, mask 7, [window_id])` returns Space ids that do not
  include `SLSGetActiveSpace(connection)`. The all-windows list also holds windows that are
  on no Space the user can reach (measured: TextEdit's off-screen windows after `open -g`),
  and those are not added. If the SkyLight call is unavailable, no window is added and today's
  behaviour holds. Both are in the private SkyLight framework the driver already loads for
  `sky_click`; measured, the call returned the right id ([3446]) for a full-screen Space.
- The window must also be in the app's `AXWindows`, read by pid. A window the app does not
  expose to accessibility cannot be driven, so it is not listed.
- `list_apps` prints `(on another Space)` after such a window's title, and the snapshot
  header says the same, so the model knows the user cannot see it.
- `list_apps` picks an app's window from its current-Space windows first, and from its
  off-Space windows only when it has none: the sort keys on `on_current_space` before the
  title. Otherwise an app whose only current-Space window is untitled (the Notes dialog case in
  the `list_apps` docstring) would be represented by a titled window the user cannot see. The
  denylist step (`floors.representative_window`) reads every window, off-Space ones included,
  so a denied title on another Space now refuses the whole process. Today that window is not
  listed, so this is a new refusal: input is delivered per pid, and a denied window on another
  Space is reachable by the same input.
- Pid resolution stays window-list based; the `pgrep` ban
  (`computer-use.md`) holds.
- `_window_is_current` and `window_bounds` use the widened lookup, with the same pid check, so
  `sky_click` is no longer refused for an off-Space window. Whether the click then lands is
  not yet measured (§7); until a run shows it does, `sky_click` on an off-Space window is
  refused with text naming `app_post` and the element route, and only the refusal text
  changes.

### 3.2 Capture

- Keep `CGWindowListCreateImage` (`macos_ffi_window.capture_window_jpeg`). Measured on an off-Space
  window: 1600x1003 images, and the byte count changed after the text edits (30876, then
  31312), which points to a live image. The pixels were not inspected; the PR's proof must
  read the image.
- `/usr/sbin/screencapture -l` failed on the same window (rc 1, "could not create image from
  window"), so it is not a fallback.
- A capture that comes back blank is refused with "this window is on another Space and macOS
  returned no live image", and the element tree is still returned.

### 3.3 Actions

Measured on an off-Space window, with no Space switch, no focus change and no pointer move:

- Element routes (`AXSetValue`) work unchanged.
- Text posted to the pid (`post_text`) works unchanged.
- An `app_post` click reaches the app but did not move the text caret, the same as on the
  current Space. That is today's behaviour, not something this RFC changes.
- A Cmd shortcut (Cmd+A) did not act, the same as on the current Space. The existing caveat
  (`computer-use.md`, "A Cmd shortcut to a background app is sent with a caveat on macOS") applies, and its text gains "the app is on another Space".
- `click_method: global` is refused for an off-Space window: the real pointer can reach only
  the current Space, so the click would land on whatever the user has there.
- Nothing here switches Spaces or activates an app. If the target takes the foreground
  (which switches the user to its Space), #49357's take report says so.

### 3.4 Creating a window in the background

A background launch must not end with an app that has no window to address.

1. Launch with `open -g -a` (#51685) and wait on the widened lookup (§3.1) plus `AXWindows`,
   not on the on-screen list.
2. If no window appears within 10 s, press the app's own File > New through its menu bar by
   `AXPress`. Whether this makes a window for a background app, and whether it leaves the app
   in the background, is not yet measured (§7).
3. If there is still none, report "the app made no window while in the background" and do not
   activate it. The result tells the model to ask the user to bring the app forward once.

Step 3 is a deliberate refusal. Activating, as the probe had to, switches the user to the
app's Space when it opens full screen (measured: Space 3446 became active for a moment).

## 4. Non-goals

- Creating, moving or removing Spaces, or moving windows between them. The user places the
  app; no private Space-management call (`SLSSpaceCreate`, `SLSMoveWindowsToManagedSpace`) is
  added.
- A virtual display or a headless screen for the agent.
- Windows virtual desktops and Linux workspaces (#44239 covers Windows launch).
- Any new `computer_*` tool, scope or setting.

## 5. Backward compatibility

- Today's on-screen windows keep their indexes, order and text. An app with any window on the
  current Space is represented by the same window as today (§3.1), so a model that picks an app
  by name gets the window it gets now. One exception tightens: a process with a denied title
  on another Space (for example a browser window showing the dashboard) now refuses (§3.1),
  where today it can be driven.
- An app that was "not found" can now be found. A model that read that refusal as "not
  visible" now reads `(on another Space)`.
- No config key, no stored data.

Readers of the new lookup: `apps_macos.list_apps`, `apps_macos.resolve_app`,
`apps_macos.window_bounds`, `macos_skylight._window_is_current`,
`backend.await_launched_window`, and the `snapshot_macos` header (new, for the
`(on another Space)` note; it reads bounds from accessibility today). Readers that stay on the
on-screen `window_list()`: `apps_macos.pid_owns_point` and `apps_macos.topmost_window_label`.

## 6. Risks

- `SLSCopySpacesForWindows` and `sky_click` are private SkyLight calls and may change between
  macOS releases. Both degrade to today's behaviour when unavailable.
- A full-screen Space was measured; a Mission Control desktop Space was not. The PR's proof
  must add a desktop-Space run.
- Only TextEdit was measured. Electron and Catalyst apps may expose a partial tree, or none,
  for a window on an inactive Space.
- The point checks must stay on the on-screen list. If `pid_owns_point` ever read the new
  lookup, the `global` confinement check would fail open (§3.1); the implementation PR adds a
  test that an off-Space window does not satisfy it.
- An app that activates itself on input switches the user to the agent's Space. #49357's take
  report covers reporting it; this RFC does not prevent it.

## 7. Proof

A probe run on a real Mac (macOS 26.7.3, 2026-12-12) with the installed Kiro Crew
interpreter and the driver's own FFI. It opened a scratch TextEdit document, put its window on
a full-screen Space, returned to the user's app, and recorded the active Space, the window's
Space ids, the frontmost app, the pointer and the document text before and after each step.
The user's Space was 3239, the window's 3446, and every step ran with the user's Space
active, the user's app in front and the pointer unmoved.

| Step | Path | Off-Space result | Same-Space result (earlier run) |
|---|---|---|---|
| list | on-screen list / `list_apps` | not found | found |
| list | `kCGWindowListOptionAll` + `SLSCopySpacesForWindows` | found, Space [3446] | found |
| capture | `CGWindowListCreateImage` | 1600x1003 image | 1600x655 image |
| capture | `screencapture -l` | fails (rc 1) | 3440x1410 image |
| set value | `AXSetValue` | works | works |
| type | `post_text` to the pid | works | works |
| click + type | `app_post` | text lands, caret not moved | text lands, caret not moved |
| click + type | `sky_click` | refused: "no longer on screen" | works, caret moved |
| shortcut | Cmd+A posted to the pid | no select-all | no select-all |
| press | `AXPress` on a window button | not measured (none found) | not measured |

Setup caveat: `open -g` gave TextEdit no accessible window in 18 s. Only an activated open
did, and that window opened already full screen. So the setup took focus once, and the
off-Space steps above ran after focus was given back.

Still to measure, in the PR: `sky_click` landing on an off-Space window once the lookup is
widened, menu-bar `AXPress` File > New on a background app (§3.4), a Mission Control desktop
Space, and one Electron app.

## 8. Alternatives considered

- **Switch to the target Space for each action and back.** Works with today's code, but every
  action flashes the user's screen and takes their keyboard focus. Rejected: it is the
  interference this RFC removes.
- **Keep the app on the current Space behind the user's app.** That is #49357. It needs room on
  one screen, and a full-screen user app leaves none.
- **A virtual display.** No public API on macOS, only private `CGVirtualDisplay` classes.
  Deferred, as #49357 deferred it.
- **Activate once after a background launch and give focus back.** This is what the probe did.
  It switches the user's Space when the app opens full screen. Rejected as a default (§3.4).
- **ScreenCaptureKit for capture.** Not needed while `CGWindowListCreateImage` returns an image
  for off-Space windows. It would need a helper binary, since main binds frameworks through
  ctypes.
