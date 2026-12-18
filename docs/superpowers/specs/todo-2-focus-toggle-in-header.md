# todo-2 — focus-mode toggle next to "New chat"

TODO item (raw):

> chat overlay -> přepínátko focus mode bude vedle tlačítka "nový chat"

The focus / full log switch moves from the sticky `FocusBar` inside `ZibbyThread` (main thread and
subagent view) into `ZibbyOverlayHeaderActions`, right before the "New chat" button. It keeps the
shared `useLogMode` store and the `runs.live.focusMode` label; test id is now
`ZibbyOverlayHeaderTestId.FocusToggle`.
