# Braskit user guide

See the [project README](../../README.md) for setup and platform coverage.

## Set up a workbench

1. Open **Projects** in the desktop toolbar and add a local Git checkout.
2. Choose **Open workbench** on its row in **Projects** in the main window, or use **Workbench project**. The current project row is marked. Arrange panels as tabs or splits. To restore that layout after restarting, select the project again. **Shared workbench** has its own layout.
3. Open **Settings** to change appearance, language, and keyboard shortcuts. To reuse an arrangement, run **Save layout as preset…** in the command palette. Manage presets under **Settings → Saved layouts**.

Choosing a different **Workbench project** asks before discarding changed local file drafts or unsent Review work. **Stay here** keeps this workbench; **Discard and switch** opens the chosen one. A request already submitted may still finish. Clean workbenches switch directly. This protection applies to both the workbench selector and **Open workbench** in Projects, not closing a panel, losing its connection, removing the project or quitting Braskit. Saved reviews and project folders are not deleted.

## Run a text review

Open **Review chat** in the toolbar. The optional provider needs [server-side configuration](../operations/server.md#optional-openai-review). The **OpenAI Review** status at the bottom opens **Settings → Connections**. It reports server configuration, not account access or billing. Only explicitly submitted text goes to the OpenAI API; files and local paths are not sent automatically. Completed replies are saved to the local transcript.

Choose **Pause new Review submissions in this window** in **Settings → Connections** to prevent this workbench window from sending, retrying, or starting a review pair. Pausing leaves your drafts editable. The pause remains in effect when you switch projects or reconnect. It does not cancel accepted requests, pause another client, or impose an account spending limit. Resume explicitly; reloading or reopening the window also resets the pause. Neither action submits an existing draft. ChatGPT subscriptions, API spending, and remaining quota are not available here.

Expand **Review activity** to filter sessions and inspect recent events. Choose a session row to open its transcript. Switching sessions keeps each session’s unsent task and any unconfirmed-send warning with that session. Opening a transcript does not send a message. Activity links stay paused while you edit a pair of reviews or wait for its submission result. A definitive refusal does not discard your drafts or send them again. If its latest turn succeeded, choose **Show measured tokens** when offered. Reported input and output counts are kept for up to five minutes, not saved with the transcript. A missing count is not zero.

In **Shared workbench**, choose **Review activity → Across projects** for a read-only summary of recorded session statuses. Choose **Inspect reviews** on a project to return to that project's Review activity in the same shared panel without switching the workbench layout. The activity stays open; choose a session or load recent pairs separately to see details. No new session or request is sent. Unsent single-review drafts are kept by project and session as usual. Wait for any submission to finish, or clear both unsent pair fields and uncheck consent before leaving a pair draft. Braskit does not start or coordinate agents here.

To review two texts in parallel, select a project and open **Review chat → Review activity → Parallel text review** in the main window. Enter one text in each field, confirm that each of the two API requests may incur a charge, then choose **Send two text reviews**. Each review has its own status and local transcript. Closing the panel does not cancel accepted requests. If the group status is unknown after reconnecting, choose **Check status**. This checks the existing pair without resending either text; Braskit does not retry the pair automatically. If either original session or first turn is missing or cannot be verified for the selected project, the group stays unknown instead of displaying unverifiable session links. Its accepted request ID remains consumed; an unknown status is not evidence that nothing was sent or billed.

In **Review activity → Recent paired reviews**, choose **Load recent pairs** to see up to eight accepted pairs for the selected project, including earlier application launches. Each entry shows the time the local server accepted the pair and the two original review outcomes, not later retries or other turns. Use **Refresh recent pairs** for a new snapshot from the local server. History does not send text, make a provider request, or start coding agents. It is unavailable while disconnected, when the server does not support history, or if a recent pair's original transcripts cannot be verified (for example, a session was removed). Braskit does not list unverified session references. Choose another project explicitly to view its history; this is not an across-project run list.

## Edit a local file draft

In the main workbench window, open **Local file**, then **Choose local text files**. Pick one or more UTF-8 files. You can add more later, up to six open files and 128 KiB in total. Each file must fit within 64 KiB, 20,000 UTF-16 code units and 400 lines. If any file in a selection cannot be read, none of that selection is added; existing drafts stay open.

Use **Open files** to switch between drafts. **Compare draft** compares the current draft with its own original; **Reset draft** restores that original. With several files open, **Close current file** drops only the current draft and **Clear all files** drops all of them.

To keep the active draft, choose **Download draft copy (.txt)**. The download contains just its current text in UTF-8 and suggests the name `braskit-draft.txt`, regardless of the source name. If a save dialog opens, choose a different file from the original. Downloading does not reset the draft or its comparison.

In a registered workbench project, keep **Local file** and **Review chat** docked in the main window (split the panels if needed). In Review choose **New session**, leave its task completely empty, and finish using **Review activity** before closing that section. Select text in the local draft with the pointer or keyboard and choose **Prepare selected text for Review**. Inspect the literal selected text in the confirmation dialog, then cancel or choose **Put in Review draft**. Only the displayed selection is copied in memory, without adding the filename, path, original text, or instructions. The local file stays unchanged. Existing Review drafts are never replaced. No session is created and nothing is sent. Return to Review chat, check the copied text for secrets, and decide whether to add instructions and use the separate **Send** action. The existing pause for new Review submissions still applies. If either panel, project, or connection changes before confirmation, select again; the request is not queued.

This is a list of files you picked, not a project directory. Braskit does not autosave or write edits back to the selected files. Closing the Local file panel, switching workbenches, reconnecting, or moving it into a separate window clears its drafts. Text already copied into Review follows the ordinary Review draft lifetime and project-switch protection.

## Draw or mark a sample area

Open **Sketch board** and choose **Freehand**, **Rectangle** or **Arrow**. Drag on the board with the pointer, or use arrow keys and Enter to start and finish a mark. Esc cancels an unfinished mark. Drawing tools do not annotate the PNG or sample selection preview. Strokes and undo history are kept in memory until the app closes.

Choose **Select a sample area**, then use the built-in sample or **Choose local PNG…**. The preview accepts still PNGs up to 8 MiB and 12 million pixels, with a maximum of 8,192 pixels per side. Mark two opposite corners with the pointer, or move with the arrow keys and press Enter at each corner. Choose **Preview selection** to see just the selected rectangle. For a PNG, the coordinates and size are measured in the original image; the thumbnail is at most 640 pixels on either side. **Back to selection** keeps the corners so you can adjust them. The image stays in the main window and is discarded when you return to drawing, change projects or connections, or detach the panel. Braskit does not capture a browser, save the crop, or attach it to a review.

## Browse public GitHub issues and pull requests

In the main window of the packaged desktop app, open **GitHub**. Enter `owner/repo`, choose **Issues** or **Pull requests**, and select a status filter. Choose **Load page**, then approve the exact repository in the native dialog. Requests send the repository name and filters to GitHub without an account. Results are limited to three pages per list and status, subject to the window's request limit. An empty page does not mean the repository has no matching items. Use **Clear** to remove the results and revoke approval.

Choose **Add** beside an item to keep it in the local **Shortlist** (up to ten issues or pull requests) while you browse other pages, lists, and filters for the same repository. Each entry shows a selectable reference and the status when you added it, not a live status. Remove entries individually or use **Clear shortlist** without spending another request. Changing repository, project, or connection, or detaching or closing the panel clears the shortlist. It also clears if a later manual page load reports that the repository could not be verified as public or that the request was not approved. A network failure or rate limit leaves the previous snapshot in place; there are no background checks. Nothing is saved to disk, copied automatically, sent to Review, or written to GitHub. This is not a GitHub project board.

## Inspect staged changes on Linux

Open **Worktrees**, attach a linked worktree to a registered Git checkout, and choose **Refresh staged diff**. This reads the index against that worktree's HEAD without editing files or staging changes. See [staged worktree requirements](../operations/server.md#staged-worktree-review) for supported Linux setups.
