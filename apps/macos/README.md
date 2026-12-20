# Boxes for macOS

A native SwiftUI client for the Agent Factory API. It covers the chat side of the web app: start a
chat, pick an environment or repositories, follow the work as it streams, answer questions, queue
and steer messages, and look at what changed. It talks to the same `/v1` API as the web app, so the
two can be used side by side.

## Run it

You need Xcode 16 or newer and macOS 15 or newer. There are no package dependencies.

1. Start a server. For a local one, see [docs/local.md](../../docs/local.md).
2. Open `apps/macos/Boxes.xcodeproj` in Xcode and run the `Boxes` scheme.

Or build from the repository root:

```sh
xcodebuild -project apps/macos/Boxes.xcodeproj -scheme Boxes -configuration Debug build
```

The app connects to `http://127.0.0.1:8080` by default. A local server that uses local sign-in
needs no token. For any other server, open Settings (⌘,) and enter its address and an API token or
a GitLab access token. The token is kept in the login keychain, one per server.

The project signs ad hoc with no team set. Set your own team in the target's Signing settings if
you want to archive or distribute it.

## Keyboard shortcuts

⌘/ shows this list in the app, and ⌘K searches chats and commands.

| Shortcut   | Action                             |
| ---------- | ---------------------------------- |
| ⌘N         | New chat                           |
| ⌘K         | Search chats and commands          |
| ⌘,         | Settings                           |
| ⇧⌘T        | Change theme, with a live preview  |
| ⌃⌘S        | Show or hide the sidebar           |
| ⌥⌘B        | Show or hide the side panel        |
| ⌘R         | Refresh                            |
| ⌘/         | Keyboard shortcuts                 |
| ⌥⌘↓ or ⌃⇥  | Next chat                          |
| ⌥⌘↑ or ⌃⇧⇥ | Previous chat                      |
| ⌘1 to ⌘9   | Open that chat in the sidebar      |
| ⌘L         | Focus the message box              |
| ⌘.         | Stop the running chat              |
| ⌘J         | Jump to the latest message         |
| ⇧⌘M        | Choose a model                     |
| ⇧⌘O        | Choose repositories, in a new chat |
| ⌘I         | Show or hide details               |
| ⇧⌘C        | Copy the chat as Markdown          |
| ⇧⌘A        | Archive the chat                   |
| ↵          | Send                               |
| ⇧↵         | New line                           |
| ⌘↵         | Queue a message for the next turn  |
| Esc        | Cancel editing a queued message    |

Each command is defined once, in `Boxes/Commands.swift`. The menu bar lists it and a key handler
runs it as the key goes down, so a shortcut works even in the moment before the menu bar has
caught up with a change in the app.

## What stays in the web app

Reviews, creating and managing environments, publishing a chat's changes, the task board and
container pages, and sign-in through a browser redirect. The side panel's Changes tab shows what a
chat changed, but drafts are kept, discarded and published in the web app.

## How it is put together

| Folder        | Holds                                                                    |
| ------------- | ------------------------------------------------------------------------ |
| `Boxes/API`   | The HTTP client, the event stream reader and the response types          |
| `Boxes/Logic` | Turning a chat's events into the conversation shown, and Markdown blocks |
| `Boxes/State` | `AppModel` for the app, `ChatModel` for one open chat, saved settings    |
| `Boxes/Theme` | Colours taken from the web app's themes, the Geist fonts, shared styles  |
| `Boxes/Views` | The sidebar, new chat page, chat page, search, Settings                  |

`Boxes/Logic/Timeline.swift` and `Thread.swift` follow the web app's `timeline` and thread code.
When the web app learns a new event type, they need the same change.

To keep long chats smooth, events from the stream are gathered and applied once per frame, the
conversation is rebuilt only when something in it changed, rows that did not change are not
redrawn, and parsed Markdown is cached.

The Geist fonts are bundled under the SIL Open Font License; see
`Boxes/Resources/Fonts/Geist-OFL.txt`.

## Checking a change

Debug builds can drive themselves, which is how the interface is checked from a script. Both
commands below need a server with a few chats. They use a separate settings store, so they do not
change the settings of the app you use.

```sh
# Press every shortcut and click the controls under the title bar. Prints one line per check.
Boxes.app/Contents/MacOS/Boxes -selftest YES

# Photograph the window and print the picture's path.
Boxes.app/Contents/MacOS/Boxes -snapshot new-chat -theme dark
Boxes.app/Contents/MacOS/Boxes -snapshot chat -snapshotChat <chat id> -snapshotOverlay palette
```

`-snapshotOverlay` takes `palette`, `themes`, `shortcuts`, `details`, `no-details`, `panel`,
`panel-full`, `changes` (a sample diff), `changes-empty`, `sort`, `collapsed`, `settings`,
`repositories`, `environments` or `models`. `-snapshotCollapsed YES` hides the sidebar as well.
`-snapshotClicks "530,26;r:120,310"` then clicks those points, counted from the window's top left
corner (`r:` for a right click), and `-snapshotKeys "down,right"` presses those keys, which is how
a menu is opened and moved through. `-snapshotPanelAfter 0.1` opens or closes the side panel and
takes the picture that many seconds into the slide.
